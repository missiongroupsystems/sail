import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { AmountSchema, BACKGROUND_PROBLEM, backgroundAllowed, currencyExponent, LOGO_HINT, LOGO_MAX_BYTES, logoUrlProblem, MAX_COURSES, plural, TaxModeSchema, TaxRoundingSchema } from "@sail/shared";
import { config } from "../config.js";
import { db, tx } from "../db/client.js";
import { withEveryOutlet } from "../db/every-outlet.js";
import { brands, channelLinks, displayDestinations, merchantSettings, merchants, orders, outlets, staffSessions, stationPairingCodes, stations } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { brandScopeFor, outletScopeFor, outletVisible, type Principal } from "../auth/principal.js";
import { logoFor } from "../lib/agent-logo.js";
import { assertCustomerDisplay } from "../services/customer-screen.js";
import { assertCanShorten, validCourseNames } from "../services/courses.js";
import { addressLookup } from "../services/addresses.js";
import { isCashRoundingIncrement, isValidLocale, isValidTimeZone, validDenominations } from "../lib/locale.js";

/* ---- Schemas ----------------------------------------------------------- */

export const MerchantSettingsSchema = z.object({
  tax_mode: TaxModeSchema,
  tax_rounding: TaxRoundingSchema,
  /** Minor units; null = off. */
  cash_rounding_increment: z.number().int().nullable(),
  /** Notes and coins for the POS cash counter, largest first, in minor units. */
  cash_denominations: z.array(AmountSchema.min(1)),
  /** Closing a shift more than this many minor units out needs a variance reason. */
  cash_variance_threshold: AmountSchema,
  /** The POS pay screen offers a tip (an amount, or a percentage the register works out). */
  tips_enabled: z.boolean(),
  business_day_cutoff: z.string(),
  timezone: z.string(),
  /** ISO 4217. Fixed once the merchant exists. */
  currency: z.string(),
  /** Decimal places of the currency's minor unit (JPY 0, EUR 2, KWD 3): divide stored amounts by 10^exponent to display them. */
  currency_exponent: z.number().int(),
  /** BCP 47. */
  locale: z.string(),
  business_registration_label: z.string(),
  tax_registration_label: z.string(),
  receipt_footer: z.string().nullable(),
  receipt_show_outlet_phone: z.boolean(),
  busy_mode_threshold: z.number().int(),
  /** Kitchen display: a ticket's elapsed time turns amber after this many minutes... */
  kitchen_warn_minutes: z.number().int(),
  /** ...and red after this many. */
  kitchen_late_minutes: z.number().int(),
  /** Course names in serving order, at most 6; course 1 is the first. Empty = courses off: no order, menu or ticket shows a course. */
  course_names: z.array(z.string().max(30)).max(MAX_COURSES),
});
export const MerchantSchema = z.object({
  id: z.string(),
  name: z.string(),
  settings: MerchantSettingsSchema,
  /** The server suggests Singapore addresses (addresses.search), so an address field can offer them as someone types. */
  address_lookup: z.boolean(),
});
/** What a guest surface (the ordering app, a digital receipt) needs to format amounts, dates and times. */
export const LocaleSettingsSchema = MerchantSettingsSchema.pick({ currency: true, currency_exponent: true, locale: true, timezone: true });
export async function localeSettingsFor(merchantId: string): Promise<z.infer<typeof LocaleSettingsSchema>> {
  const [s] = await db().select({ currency: merchantSettings.currency, locale: merchantSettings.locale, timezone: merchantSettings.timezone }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  if (!s) throw AppError.notFound("merchant");
  return { currency: s.currency, currency_exponent: currencyExponent(s.currency), locale: s.locale, timezone: s.timezone };
}
/** The most characters a receipt footer is saved with; a longer one stored before the limit still reads and prints. */
const RECEIPT_FOOTER_MAX = 2000;
const SettingsPatch = MerchantSettingsSchema.omit({ currency_exponent: true }).partial().extend({
  name: z.string().trim().min(1).optional(),
  receipt_footer: z.string().nullable().optional().describe("Printed at the foot of every receipt and invoice; at most 2,000 characters. Null for none. A stored footer sent back unchanged is not checked."),
});

export const BrandSchema = z.object({
  id: z.string(),
  name: z.string(),
  accent_color: z.string().nullable(),
  background_color: z.string().nullable().describe("The guest app's page background (hex); null for the default white."),
  display_font: z.string().nullable(),
  logo_url: z.string().nullable().describe("The brand's logo: a data URL or an https address. An agent is given the https address only, never a data URL's bytes; has_logo says whether there is one."),
  has_logo: z.boolean(),
  legacy_id: z.string().nullable(),
  archived: z.boolean(),
});
const BrandInput = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), background_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional().describe("The guest app's page background (#rrggbb); null for the default white. Stored upper-cased. Refused when the guest page could not keep its text hierarchy on it (mid tones and many saturated colours); on update only when it differs from the stored one."), display_font: z.string().nullable().optional(), logo_url: z.string().nullable().optional().describe("The brand's logo: a base64 data URL of a PNG, JPEG, WebP or SVG image of at most 100 KB, or an https address of at most 2048 characters. Null removes it."), legacy_id: z.string().nullable().optional() });
const BrandPatch = BrandInput.omit({ id: true }).partial().extend({ archived: z.boolean().optional() });
/** A customer display's payment image is kept in the station's row by the same rules as a logo. */
function assertPaymentImage(url: string | null | undefined) {
  const problem = url ? logoUrlProblem(url) : null;
  if (problem) throw AppError.validation(problem, { remedy: LOGO_HINT, details: { field: "payment_image_url", max_bytes: LOGO_MAX_BYTES } });
}
/**
 * A station as an event or an audit entry records it: that an image was set or removed, never its bytes. The fingerprint
 * tells one image from another: customers pay by this code, so one swapped for another must not read as the same one saved again.
 */
function withoutImageBytes<T extends { payment_image_url?: string | null }>(s: T): Omit<T, "payment_image_url"> & { payment_image?: "set" | "removed"; payment_image_fingerprint?: string } {
  const { payment_image_url, ...rest } = s;
  if (payment_image_url === undefined) return rest;
  return payment_image_url ? { ...rest, payment_image: "set", payment_image_fingerprint: createHash("sha256").update(payment_image_url).digest("hex").slice(0, 8) } : { ...rest, payment_image: "removed" };
}

/** A logo the register can keep in the brand's row (shared/logo.ts): refused under the field otherwise. */
function assertLogo(url: string | null | undefined, was?: string | null) {
  // A stored value sent back unchanged is not a change: an old one that would no longer pass stays as it was.
  if (url === was) return;
  const problem = url ? logoUrlProblem(url) : null;
  if (problem) throw AppError.validation(problem, { remedy: LOGO_HINT, details: { field: "logo_url", max_bytes: LOGO_MAX_BYTES } });
}

/** A background the guest page cannot keep its text hierarchy on (shared/contrast.ts) is refused under the field. */
function assertBackground(hex: string | null | undefined) {
  if (hex && !backgroundAllowed(hex)) throw AppError.validation(BACKGROUND_PROBLEM, { remedy: "Choose a lighter or darker background, or clear it for the default white page.", details: { field: "background_color" } });
}

/** An empty logo is no logo: "" is taken as null everywhere, so it is never stored, marked or counted as one. */
const noEmptyLogo = <T extends string | null | undefined>(url: T): T | null => (url === "" ? null : url);

/** What an audit entry and an event say of a logo change: the fact and its size, never the image. */
function logoMarker(url: string | null): { logo: "set" | "removed"; logo_bytes?: number } {
  if (!url) return { logo: "removed" };
  const comma = url.indexOf(",");
  if (!url.startsWith("data:") || comma < 0) return { logo: "set" };
  return { logo: "set", logo_bytes: Math.floor(((url.length - comma - 1) * 3) / 4) - (url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0) };
}
/** A brand change as audit details and event payload: the logo by its marker. */
function withoutLogoBytes<T extends { logo_url?: string | null }>(b: T): Omit<T, "logo_url"> & Partial<ReturnType<typeof logoMarker>> {
  const { logo_url, ...rest } = b;
  return logo_url === undefined ? rest : { ...rest, ...logoMarker(logo_url) };
}

const HoursSchema = z.record(z.string(), z.array(z.tuple([z.string(), z.string()])));
export const OutletSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The one brand the outlet trades as. Its stations, channels and orders carry the same brand. */
  brand_id: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  /** The registered company name printed as the seller on this outlet's documents. Null: the merchant's name. */
  legal_name: z.string().nullable(),
  business_registration_no: z.string().nullable(),
  tax_registration_no: z.string().nullable(),
  business_day_cutoff: z.string().nullable(),
  hours: HoursSchema,
  service_theme_from: z.string().nullable(),
  legacy_id: z.string().nullable(),
  archived: z.boolean(),
});
const OutletInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1),
  brand_id: z.uuid().describe("The brand this outlet trades as. An outlet has exactly one; it can change only while the outlet has no orders."),
  address: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  legal_name: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .describe("The registered company name, when the outlet is a legal company of its own. Its tax invoices and credit notes are issued under it instead of the merchant's name, and its receipts, pre-bills and refund receipts print it above the registration numbers. Null or empty: invoices use the merchant's name and receipts print no name."),
  business_registration_no: z.string().nullable().optional(),
  tax_registration_no: z.string().nullable().optional(),
  business_day_cutoff: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  hours: HoursSchema.optional(),
  service_theme_from: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  legacy_id: z.string().nullable().optional(),
});
const OutletPatch = OutletInput.omit({ id: true }).partial().extend({ archived: z.boolean().optional() });

export const StationKindSchema = z.enum(["pos", "display", "customer"]);
export const StationSchema = z.object({
  id: z.string(),
  outlet_id: z.string(),
  name: z.string(),
  brand_id: z.string().nullable(),
  layout_id: z.string().nullable(),
  pay_before_firing: z.boolean(),
  seats_enabled: z.boolean(),
  home: z.enum(["floor", "takeaway"]),
  receipt_printer_id: z.string().nullable(),
  text_size: z.string(),
  /** Seconds without a touch before the POS locks; 0 locks after each order; null follows the register's idle limit. */
  auto_lock_seconds: z.number().int().nullable(),
  /** `display`: a kitchen display, which shows and bumps tickets without a PIN. `customer`: a customer display, which shows a POS station's open order. */
  kind: StationKindSchema,
  /** The kitchen display destinations a display station shows. */
  display_destination_ids: z.array(z.string()),
  /** Customer display: the POS station whose open order it shows. */
  shows_station_id: z.string().nullable(),
  /** Customer display: the channel link whose menu it shows between customers. */
  waiting_channel_link_id: z.string().nullable(),
  /** Customer display: the payment method its payment image shows with. */
  payment_tender_type_id: z.string().nullable(),
  payment_image_url: z.string().nullable().describe("The payment image (a payment QR code, say): a data URL or an https address. Only a person signed in to the back office is given it; has_payment_image says whether there is one."),
  has_payment_image: z.boolean(),
  paired: z.boolean(),
  /** When a device last paired with the station; it stays after an unpair. */
  paired_at: z.string().nullable(),
  device_label: untrusted(z.string().nullable()),
  archived: z.boolean(),
});
const StationInput = z.object({
  id: z.uuid().optional(),
  outlet_id: z.uuid(),
  name: z.string().trim().min(1),
  brand_id: z.uuid().nullable().optional(),
  layout_id: z.uuid().nullable().optional(),
  pay_before_firing: z.boolean().optional(),
  seats_enabled: z.boolean().optional(),
  home: z.enum(["floor", "takeaway"]).optional(),
  receipt_printer_id: z.uuid().nullable().optional(),
  text_size: z.enum(["standard", "large"]).optional(),
  auto_lock_seconds: z
    .number()
    .int()
    .min(0)
    .refine((v) => v === 0 || v >= 15, "0, or at least 15 seconds")
    .nullable()
    .optional()
    .describe("Seconds without a touch before the POS locks, 0 to lock after each order (after Send, a completed payment, or leaving an order with nothing unsent), null for the register's idle limit. At most the register's idle limit, which stays the ceiling."),
  kind: StationKindSchema.optional(),
  display_destination_ids: z.array(z.uuid()).max(20).optional(),
  shows_station_id: z.uuid().nullable().optional().describe("Customer display: the POS station, of the same outlet, whose open order it shows."),
  waiting_channel_link_id: z.uuid().nullable().optional().describe("Customer display: the outlet's channel link whose menu it shows while no order is open; null shows the brand alone."),
  payment_tender_type_id: z.uuid().nullable().optional().describe("Customer display: the payment method payment_image_url shows with."),
  payment_image_url: z.string().nullable().optional().describe("Customer display: an image shown while the cashier has that payment method chosen, a payment QR code say. A data URL up to 100 KB or an https address."),
});
const CUSTOMER_DISPLAY_FIELDS = ["shows_station_id", "waiting_channel_link_id", "payment_tender_type_id", "payment_image_url"] as const;
const StationPatch = StationInput.omit({ id: true, outlet_id: true, kind: true }).partial().extend({ archived: z.boolean().optional() });

/* ---- Mappers ------------------------------------------------------------ */

export const toBrand = (b: typeof brands.$inferSelect) => ({ id: b.id, name: b.name, accent_color: b.accentColor, background_color: b.backgroundColor, display_font: b.displayFont, logo_url: noEmptyLogo(b.logoUrl), has_logo: !!b.logoUrl, legacy_id: b.legacyId, archived: b.archivedAt != null });
/** A brand as the caller reads it: an agent is given a logo's https address only, never a data URL's bytes (lib/agent-logo.ts). */
const brandFor = (p: Pick<Principal, "type">) => (b: typeof brands.$inferSelect) => ({ ...toBrand(b), logo_url: logoFor(p, noEmptyLogo(b.logoUrl)) });
/** A new brand as its brand.created event: the logo's marker only when one was set, and never its bytes. */
const createdPayload = (b: typeof brands.$inferSelect) => {
  const { logo_url: _logo, ...rest } = toBrand(b);
  return b.logoUrl ? { ...rest, ...logoMarker(b.logoUrl) } : rest;
};
export const toOutlet = (o: typeof outlets.$inferSelect) => ({
  id: o.id,
  name: o.name,
  brand_id: o.brandId,
  address: o.address,
  phone: o.phone,
  legal_name: o.legalName,
  business_registration_no: o.businessRegistrationNo,
  tax_registration_no: o.taxRegistrationNo,
  business_day_cutoff: o.businessDayCutoff,
  hours: o.hours,
  service_theme_from: o.serviceThemeFrom,
  legacy_id: o.legacyId,
  archived: o.archivedAt != null,
});
/** The payment image is up to 100 KB, so only the back office, which edits it, is given it: pass who is asking. */
export const toStation = (s: typeof stations.$inferSelect, p?: Principal) => ({
  id: s.id,
  outlet_id: s.outletId,
  name: s.name,
  brand_id: s.brandId,
  layout_id: s.layoutId,
  pay_before_firing: s.payBeforeFiring,
  seats_enabled: s.seatsEnabled,
  home: s.home,
  receipt_printer_id: s.receiptPrinterId,
  text_size: s.textSize,
  auto_lock_seconds: s.autoLockSeconds,
  kind: s.kind,
  display_destination_ids: s.displayDestinationIds,
  shows_station_id: s.showsStationId,
  waiting_channel_link_id: s.waitingChannelLinkId,
  payment_tender_type_id: s.paymentTenderTypeId,
  payment_image_url: p?.type === "staff" && !p.stationId ? noEmptyLogo(s.paymentImageUrl) : null,
  has_payment_image: !!s.paymentImageUrl,
  paired: s.tokenHash != null,
  paired_at: s.pairedAt?.toISOString() ?? null,
  device_label: s.deviceLabel,
  archived: s.archivedAt != null,
});
const toSettings = (s: typeof merchantSettings.$inferSelect) => ({
  tax_mode: s.taxMode,
  tax_rounding: s.taxRounding,
  cash_rounding_increment: s.cashRoundingIncrement,
  cash_denominations: s.cashDenominations,
  cash_variance_threshold: s.cashVarianceThreshold,
  tips_enabled: s.tipsEnabled,
  business_day_cutoff: s.businessDayCutoff,
  timezone: s.timezone,
  currency: s.currency,
  currency_exponent: currencyExponent(s.currency),
  locale: s.locale,
  business_registration_label: s.businessRegistrationLabel,
  tax_registration_label: s.taxRegistrationLabel,
  receipt_footer: s.receiptFooter,
  receipt_show_outlet_phone: s.receiptShowOutletPhone,
  busy_mode_threshold: s.busyModeThreshold,
  kitchen_warn_minutes: s.kitchenWarnMinutes,
  kitchen_late_minutes: s.kitchenLateMinutes,
  course_names: s.courseNames,
});

/** Business-day inputs live in the service layer; re-exported here for the routes that import them from this module. */
import { businessDayInputs } from "../services/business-day.js";
export { businessDayInputs };

/** A display station shows destinations of its own outlet only; a POS station shows none. */
async function assertDestinations(st: typeof stations.$inferSelect) {
  const ids = [...new Set(st.displayDestinationIds)];
  if (ids.length === 0) return;
  if (st.kind !== "display") throw AppError.validation("Only a kitchen display station shows display destinations", { remedy: "Create a station of kind display for the kitchen screen." });
  const found = await db().select({ id: displayDestinations.id }).from(displayDestinations).where(and(inArray(displayDestinations.id, ids), eq(displayDestinations.outletId, st.outletId), isNull(displayDestinations.archivedAt)));
  if (found.length !== ids.length) throw AppError.validation("display_destination_ids names a destination this station's outlet does not have", { remedy: "Pick live destinations of the station's own outlet.", details: { field: "display_destination_ids" } });
}

/* ---- Routes -------------------------------------------------------------- */

function stationBrandIsOutlets() {
  return AppError.validation("A station is on its outlet's brand", { remedy: "Leave brand_id out, or send the outlet's brand. To sell another brand, add the station at one of that brand's outlets.", details: { field: "brand_id" } });
}

/** A station's auto-lock is at most the register's idle limit: a longer one would only meet the session's own expiry. */
function assertAutoLock(seconds: number | null | undefined) {
  const max = config().PIN_SESSION_IDLE_SECONDS;
  if (seconds != null && seconds > max) throw AppError.validation(`Lock after can be at most ${plural(max, "second")}`, { remedy: "Pick a shorter time, or leave it empty for the longest allowed.", details: { field: "auto_lock_seconds" } });
}

/** Locks an outlet's stations, then the outlet, and reads its brand again. */
async function lockOutletWithStations(merchantId: string, outletId: string) {
  await db().select({ id: stations.id }).from(stations).where(eq(stations.outletId, outletId)).orderBy(asc(stations.id)).for("update");
  const [locked] = await db().select({ brandId: outlets.brandId }).from(outlets).where(and(eq(outlets.id, outletId), eq(outlets.merchantId, merchantId))).limit(1).for("update");
  if (!locked) throw AppError.notFound("outlet", outletId);
  return locked;
}

/** The brand is one of this merchant's and not archived; any other id fails as an unknown one does. */
async function merchantBrand(merchantId: string, brandId: string) {
  const [brand] = await db().select({ id: brands.id }).from(brands).where(and(eq(brands.id, brandId), eq(brands.merchantId, merchantId), isNull(brands.archivedAt))).limit(1);
  if (!brand) throw AppError.notFound("brand", brandId);
}

export function orgRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "merchants.get", method: "get", path: "/v1/merchant", tags: ["organisation"], responses: { 200: jsonResponse(dataResponse(MerchantSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const [m] = await db().select().from(merchants).where(eq(merchants.id, p.merchantId)).limit(1);
    const [s] = await db().select().from(merchantSettings).where(eq(merchantSettings.merchantId, p.merchantId)).limit(1);
    if (!m || !s) throw AppError.notFound("merchant");
    return c.json({ data: { id: m.id, name: m.name, settings: toSettings(s), address_lookup: addressLookup().enabled } }, 200);
  });

  defineOp(
    app,
    { op: "merchants.update_settings", method: "patch", path: "/v1/merchant/settings", tags: ["organisation"], request: { body: jsonBody(SettingsPatch) }, responses: { 200: jsonResponse(mutationResponse(MerchantSchema)), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const patch = c.req.valid("json");
      const [current] = await db().select({ currency: merchantSettings.currency, locale: merchantSettings.locale, receiptFooter: merchantSettings.receiptFooter }).from(merchantSettings).where(eq(merchantSettings.merchantId, p.merchantId)).limit(1);
      if (!current) throw AppError.notFound("merchant");
      // The limit counts the footer without leading and trailing white space (the back office sends it trimmed). Within
      // the limit as sent, it is saved as sent; past it: the stored footer sent back (trimmed or not) is not a change and
      // stays as it was, one that fits once trimmed is saved trimmed (so the limit bounds what is stored), any other is refused.
      if (patch.receipt_footer != null && patch.receipt_footer.length > RECEIPT_FOOTER_MAX) {
        const trimmed = patch.receipt_footer.trim();
        if (trimmed === current.receiptFooter?.trim()) delete patch.receipt_footer;
        else if (trimmed.length <= RECEIPT_FOOTER_MAX) patch.receipt_footer = trimmed;
        else throw AppError.validation("The receipt footer (receipt_footer) is at most 2,000 characters", { remedy: "Shorten the footer.", details: { field: "receipt_footer", max_length: RECEIPT_FOOTER_MAX } });
      }
      if (patch.cash_rounding_increment != null && !isCashRoundingIncrement(patch.cash_rounding_increment)) throw AppError.validation("Cash rounding must be to 1, 2 or 5 of a unit or a power of ten of it, or off", { remedy: "For example 0.05 for CHF, or 1 krona for SEK.", details: { field: "cash_rounding_increment" } });
      if (patch.cash_denominations != null && !validDenominations(patch.cash_denominations)) throw AppError.validation("Cash notes and coins must be different positive amounts, largest first", { details: { field: "cash_denominations" } });
      if (patch.cash_variance_threshold != null && patch.cash_variance_threshold < 0) throw AppError.validation("The drawer difference allowed without a reason cannot be negative", { details: { field: "cash_variance_threshold" } });
      if (patch.business_day_cutoff != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.business_day_cutoff)) throw AppError.validation("business_day_cutoff must be HH:MM (24-hour)", { remedy: "For example 04:00." });
      if (patch.timezone != null && !isValidTimeZone(patch.timezone)) throw AppError.validation(`Unknown time zone ${patch.timezone}`, { remedy: "Use a time zone such as Europe/Berlin." });
      if (patch.locale != null && !isValidLocale(patch.locale)) throw AppError.validation(`Unknown locale ${patch.locale}`, { remedy: "Use a BCP 47 tag such as en-GB or de-DE." });
      if (patch.busy_mode_threshold != null && (patch.busy_mode_threshold < 1 || patch.busy_mode_threshold > 999)) throw AppError.validation("busy_mode_threshold must be between 1 and 999 open orders");
      if (patch.kitchen_warn_minutes != null || patch.kitchen_late_minutes != null) {
        const [k] = await db().select({ warn: merchantSettings.kitchenWarnMinutes, late: merchantSettings.kitchenLateMinutes }).from(merchantSettings).where(eq(merchantSettings.merchantId, p.merchantId)).limit(1);
        const warn = patch.kitchen_warn_minutes ?? k!.warn;
        const late = patch.kitchen_late_minutes ?? k!.late;
        if (warn < 1 || late <= warn || late > 240) throw AppError.validation("kitchen_warn_minutes must be at least 1 and below kitchen_late_minutes, which is at most 240", { remedy: "For example 8 and 15: a ticket turns amber after 8 minutes and red after 15." });
      }
      if (patch.currency != null && patch.currency !== current.currency) throw AppError.validation(`The currency is ${current.currency} and cannot change`, { remedy: "Every stored amount is in this currency's minor units. Create a new merchant for another currency.", details: { currency: current.currency } });
      const courseNames = patch.course_names === undefined ? undefined : validCourseNames(patch.course_names, MAX_COURSES, patch.locale ?? current.locale); // the language the names are saved under
      const { name, ...settings } = patch;
      if (name) await db().update(merchants).set({ name }).where(eq(merchants.id, p.merchantId));
      // The course list is decided on as it reads right before the write below, never on the read above: a form sent
      // with the list it was shown changes nothing when that is the list now, and leaves a list another save changed
      // since alone, so a stale form never shortens it. A change is written only over the list it was checked against.
      // Nothing is locked: the shortening check is best-effort (see assertCanShorten).
      let coursesChanged = false;
      let namesNow: string[] = [];
      if (courseNames !== undefined) {
        const [now] = await db().select({ names: merchantSettings.courseNames }).from(merchantSettings).where(eq(merchantSettings.merchantId, p.merchantId)).limit(1);
        namesNow = now?.names ?? [];
        coursesChanged = courseNames.length !== namesNow.length || courseNames.some((n, i) => n !== namesNow[i]);
        // Orders at every outlet count, whatever outlets the caller sees: the list is the whole merchant's.
        if (coursesChanged) await withEveryOutlet(async () => assertCanShorten(p.merchantId, namesNow, courseNames));
      }
      const listAsChecked = sql`${merchantSettings.courseNames} = array[${sql.join(namesNow.map((n) => sql`${n}`), sql`, `)}]::text[]`;
      const [s] = await db()
        .update(merchantSettings)
        .set({
          ...(settings.tax_mode !== undefined && { taxMode: settings.tax_mode }),
          ...(settings.tax_rounding !== undefined && { taxRounding: settings.tax_rounding }),
          ...(settings.cash_rounding_increment !== undefined && { cashRoundingIncrement: settings.cash_rounding_increment }),
          ...(settings.cash_denominations !== undefined && { cashDenominations: settings.cash_denominations }),
          ...(settings.cash_variance_threshold !== undefined && { cashVarianceThreshold: settings.cash_variance_threshold }),
          ...(settings.tips_enabled !== undefined && { tipsEnabled: settings.tips_enabled }),
          ...(settings.business_day_cutoff !== undefined && { businessDayCutoff: settings.business_day_cutoff }),
          ...(settings.timezone !== undefined && { timezone: settings.timezone }),
          ...(settings.locale !== undefined && { locale: settings.locale }),
          ...(settings.business_registration_label !== undefined && { businessRegistrationLabel: settings.business_registration_label }),
          ...(settings.tax_registration_label !== undefined && { taxRegistrationLabel: settings.tax_registration_label }),
          ...(settings.receipt_footer !== undefined && { receiptFooter: settings.receipt_footer }),
          ...(settings.receipt_show_outlet_phone !== undefined && { receiptShowOutletPhone: settings.receipt_show_outlet_phone }),
          ...(settings.busy_mode_threshold !== undefined && { busyModeThreshold: settings.busy_mode_threshold }),
          ...(settings.kitchen_warn_minutes !== undefined && { kitchenWarnMinutes: settings.kitchen_warn_minutes }),
          ...(settings.kitchen_late_minutes !== undefined && { kitchenLateMinutes: settings.kitchen_late_minutes }),
          ...(coursesChanged && { courseNames }),
          updatedAt: new Date(),
        })
        .where(coursesChanged ? and(eq(merchantSettings.merchantId, p.merchantId), listAsChecked) : eq(merchantSettings.merchantId, p.merchantId))
        .returning();
      if (!s && coursesChanged) throw AppError.state("The course names were changed at the same time", [], "Reload the settings to see the course names as they are now, and save again.");
      const [m] = await db().select().from(merchants).where(eq(merchants.id, p.merchantId)).limit(1);
      if (!s || !m) throw AppError.notFound("merchant");
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "merchant.settings_updated", aggregate: { kind: "merchant", id: p.merchantId }, operationId: "merchants.update_settings", payload: patch, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      // The compiled menu carries the course names. Its clients refetch it on a menu event on their outlet's stream, so
      // new names (not the same names saved again) send each outlet the menu.updated that menus.update sends.
      const menuEvents = coursesChanged
        ? await withEveryOutlet(async () => {
            const live = await db().select({ id: outlets.id }).from(outlets).where(and(eq(outlets.merchantId, p.merchantId), isNull(outlets.archivedAt))).orderBy(asc(outlets.id));
            const out = [];
            for (const o of live) out.push(await appendEvent({ merchantId: p.merchantId, outletId: o.id, type: "menu.updated", aggregate: { kind: "merchant", id: p.merchantId }, operationId: "merchants.update_settings", payload: { course_names: courseNames }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p));
            return out;
          })
        : [];
      // The event above is the merchant's own, on no outlet's stream. A station reads the settings (the kitchen's late
      // minutes, tips, cash) and keeps them for minutes, so each live outlet hears that they were saved: the names of
      // the fields only, never their values. Course names alone have their menu.updated above.
      const fields = Object.keys(patch).filter((k) => k !== "course_names");
      const outletEvents = fields.length
        ? await withEveryOutlet(async () => {
            const live = await db().select({ id: outlets.id }).from(outlets).where(and(eq(outlets.merchantId, p.merchantId), isNull(outlets.archivedAt))).orderBy(asc(outlets.id));
            const out = [];
            for (const o of live) out.push(await appendEvent({ merchantId: p.merchantId, outletId: o.id, type: "merchant.settings_updated", aggregate: { kind: "merchant", id: p.merchantId }, operationId: "merchants.update_settings", payload: { fields }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p));
            return out;
          })
        : [];
      await recordAudit(p, { action: "merchants.update_settings", targetKind: "merchant", targetId: p.merchantId, details: patch });
      return c.json({ data: { id: m.id, name: m.name, settings: toSettings(s), address_lookup: addressLookup().enabled }, events: [ev, ...menuEvents, ...outletEvents], warnings: [] }, 200);
    },
  );

  /* Brands */
  defineOp(app, { op: "brands.list", method: "get", path: "/v1/brands", tags: ["organisation"], request: { query: z.object({ include_archived: z.enum(["true", "false"]).optional() }) }, responses: { 200: jsonResponse(listResponse(BrandSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    // Someone limited to some brands is offered those brands only: the scope picker, the forms and the lists never
    // name a brand they cannot use.
    const scope = brandScopeFor(p);
    const where = and(eq(brands.merchantId, p.merchantId), q.include_archived === "true" ? undefined : isNull(brands.archivedAt), scope === "*" ? undefined : inArray(brands.id, scope.split(",")));
    const rows = await db().select().from(brands).where(where).orderBy(asc(brands.name));
    return c.json({ data: rows.map(brandFor(p)), next_cursor: null }, 200);
  });

  defineOp(app, { op: "brands.create", method: "post", path: "/v1/brands", tags: ["organisation"], request: { body: jsonBody(BrandInput) }, responses: { 201: jsonResponse(mutationResponse(BrandSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const body = c.req.valid("json");
    // Someone limited to some brands could not see or use a brand they add (it is outside their scope): refused.
    if (brandScopeFor(p) !== "*") throw new AppError("permission_denied", "You work for some brands only, so you cannot add one", { remedy: "Ask someone who works for every brand to add it, and to give you that brand too." });
    const logoUrl = noEmptyLogo(body.logo_url) ?? null;
    assertLogo(logoUrl);
    assertBackground(body.background_color);
    const [row] = await db().insert(brands).values({ id: body.id, merchantId: p.merchantId, name: body.name, accentColor: body.accent_color ?? null, backgroundColor: body.background_color?.toUpperCase() ?? null, displayFont: body.display_font ?? null, logoUrl, legacyId: body.legacy_id ?? null }).returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "brand.created", aggregate: { kind: "brand", id: row!.id }, operationId: "brands.create", payload: createdPayload(row!), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "brands.create", targetKind: "brand", targetId: row!.id, details: { name: row!.name, ...(row!.logoUrl && logoMarker(row!.logoUrl)) } });
    return c.json({ data: brandFor(p)(row!), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "brands.update", method: "patch", path: "/v1/brands/{id}", tags: ["organisation"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(BrandPatch) }, responses: { 200: jsonResponse(mutationResponse(BrandSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const sent = c.req.valid("json");
    if (Object.keys(sent).length === 0) throw AppError.validation("Nothing to update");
    // The background is stored upper-cased, so a stored one compares equal however it was typed.
    const body = { ...sent, ...(sent.logo_url !== undefined && { logo_url: noEmptyLogo(sent.logo_url) }), ...(sent.background_color && { background_color: sent.background_color.toUpperCase() }) };
    // A brand outside the caller's scope is not theirs to change, and is not listed to them: it answers as a missing one.
    const scope = brandScopeFor(p);
    if (scope !== "*" && !scope.split(",").includes(id)) throw AppError.notFound("brand", id);
    const [was] = body.logo_url !== undefined || body.background_color !== undefined ? await db().select({ logoUrl: brands.logoUrl, backgroundColor: brands.backgroundColor }).from(brands).where(and(eq(brands.id, id), eq(brands.merchantId, p.merchantId))).limit(1) : [];
    if (body.logo_url) assertLogo(body.logo_url, was?.logoUrl);
    // Only a changed background is checked: a form that sends back the stored one with a rename saves, even if the rule has since tightened.
    if (body.background_color !== was?.backgroundColor?.toUpperCase()) assertBackground(body.background_color);
    // The audit entry and the event mark the logo and the background only when they change: a form that sends back the stored ones with a rename did not set them.
    const { background_color: _sameBackground, ...rest } = body;
    const unchanged = body.background_color !== undefined && body.background_color === (was?.backgroundColor?.toUpperCase() ?? null) ? rest : body;
    const change = body.logo_url !== undefined && body.logo_url === (noEmptyLogo(was?.logoUrl) ?? null) ? { ...unchanged, logo_url: undefined } : unchanged;
    // An archived brand leaves the back office's scope, so its outlets would trade on with nobody able to see them.
    if (body.archived === true) {
      const live = await withEveryOutlet(() => db().select({ id: outlets.id }).from(outlets).where(and(eq(outlets.merchantId, p.merchantId), eq(outlets.brandId, id), isNull(outlets.archivedAt))).limit(1));
      if (live.length > 0) throw new AppError("state_conflict", "This brand still has outlets, so it cannot be archived", { remedy: "Archive or move its outlets first.", details: { reason: "brand_has_outlets", field: "archived" } });
    }
    const [row] = await db()
      .update(brands)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.accent_color !== undefined && { accentColor: body.accent_color }),
        ...(body.background_color !== undefined && { backgroundColor: body.background_color }),
        ...(body.display_font !== undefined && { displayFont: body.display_font }),
        ...(body.logo_url !== undefined && { logoUrl: body.logo_url }),
        ...(body.legacy_id !== undefined && { legacyId: body.legacy_id }),
        ...(body.archived !== undefined && { archivedAt: body.archived ? new Date() : null }),
      })
      .where(and(eq(brands.id, id), eq(brands.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("brand", id);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "brand.updated", aggregate: { kind: "brand", id }, operationId: "brands.update", payload: withoutLogoBytes(change), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "brands.update", targetKind: "brand", targetId: id, details: withoutLogoBytes(change) });
    return c.json({ data: brandFor(p)(row), events: [ev], warnings: [] }, 200);
  });

  /* Outlets */
  defineOp(app, { op: "outlets.list", method: "get", path: "/v1/outlets", tags: ["organisation"], request: { query: z.object({ include_archived: z.enum(["true", "false"]).optional(), brand_id: z.uuid().optional().describe("Only this brand's outlets.") }) }, responses: { 200: jsonResponse(listResponse(OutletSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const where = and(eq(outlets.merchantId, p.merchantId), q.include_archived === "true" ? undefined : isNull(outlets.archivedAt), q.brand_id ? eq(outlets.brandId, q.brand_id) : undefined);
    // RLS already limits the rows to the caller's outlet scope.
    const rows = await db().select().from(outlets).where(where).orderBy(asc(outlets.name));
    return c.json({ data: rows.map(toOutlet), next_cursor: null }, 200);
  });

  defineOp(app, { op: "outlets.create", method: "post", path: "/v1/outlets", tags: ["organisation"], request: { body: jsonBody(OutletInput) }, responses: { 201: jsonResponse(mutationResponse(OutletSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const body = c.req.valid("json");
    await merchantBrand(p.merchantId, body.brand_id);
    const id = body.id ?? randomUUID();
    // Someone limited to some brands has, as outlet scope, those brands' outlets as they were when the request began.
    // Unless they are also limited to some outlets, an outlet they add of one of their brands joins that scope, so the
    // insert can read its own row back. An outlet of another brand is refused.
    const brandScope = brandScopeFor(p);
    if (brandScope !== "*") {
      if (!brandScope.split(",").includes(body.brand_id)) throw new AppError("permission_denied", "You work for other brands than this one", { remedy: "Add the outlet under one of your brands, or ask someone who works for every brand.", details: { field: "brand_id" } });
      if (outletScopeFor(p) === "*") await tx()`select set_config('app.current_outlets', current_setting('app.current_outlets', true) || ',' || ${id}, true)`;
    }
    const [row] = await db()
      .insert(outlets)
      .values({ id, merchantId: p.merchantId, brandId: body.brand_id, name: body.name, address: body.address ?? null, phone: body.phone ?? null, legalName: body.legal_name || null, businessRegistrationNo: body.business_registration_no ?? null, taxRegistrationNo: body.tax_registration_no ?? null, businessDayCutoff: body.business_day_cutoff ?? null, hours: body.hours ?? {}, serviceThemeFrom: body.service_theme_from ?? "18:00", legacyId: body.legacy_id ?? null })
      .returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "outlet.created", aggregate: { kind: "outlet", id: row!.id }, operationId: "outlets.create", payload: toOutlet(row!), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "outlets.create", targetKind: "outlet", targetId: row!.id, details: { name: row!.name, ...(row!.legalName && { legal_name: row!.legalName }) } });
    return c.json({ data: toOutlet(row!), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "outlets.update", method: "patch", path: "/v1/outlets/{id}", tags: ["organisation"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(OutletPatch) }, responses: { 200: jsonResponse(mutationResponse(OutletSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (Object.keys(body).length === 0) throw AppError.validation("Nothing to update");
    // An empty name is no name: the outlet's documents go back to the merchant's, and the event and audit say null.
    if (body.legal_name === "") body.legal_name = null;
    if (body.archived === false) {
      // An outlet comes back on a brand that is not archived. An archived outlet may still hold an enabled channel of another brand (the upgrade to one brand per outlet left
      // those at archived outlets as they were). Trading again with it would sell that brand's menu here.
      const [stray, brandArchived] = await withEveryOutlet(async () => {
        const [o] = await db().select({ brandId: outlets.brandId, archivedAt: outlets.archivedAt }).from(outlets).where(and(eq(outlets.id, id), eq(outlets.merchantId, p.merchantId))).limit(1);
        if (!o?.archivedAt) return [undefined, false] as const;
        const brandId = body.brand_id ?? o.brandId;
        const [b] = await db().select({ archivedAt: brands.archivedAt }).from(brands).where(eq(brands.id, brandId)).limit(1);
        return [(await db().select({ id: channelLinks.id }).from(channelLinks).where(and(eq(channelLinks.outletId, id), eq(channelLinks.enabled, true), ne(channelLinks.brandId, brandId))).limit(1))[0], b?.archivedAt != null] as const;
      });
      // An outlet of an archived brand would trade on outside everyone's brand scope.
      if (brandArchived) throw new AppError("state_conflict", "This outlet's brand is archived, so the outlet cannot be restored", { remedy: "Restore the brand first in Settings › Brands, or restore the outlet onto another brand.", details: { reason: "brand_archived", field: "archived" } });
      if (stray) throw new AppError("state_conflict", "This outlet has an enabled channel of another brand, so it cannot be restored", { remedy: "Disable the other brand's channels at this outlet in Settings › Channels, then restore it.", details: { reason: "outlet_has_channels_of_another_brand", field: "archived" } });
    }
    if (body.brand_id !== undefined) {
      const [seen] = await db().select({ brandId: outlets.brandId }).from(outlets).where(and(eq(outlets.id, id), eq(outlets.merchantId, p.merchantId))).limit(1);
      if (!seen) throw AppError.notFound("outlet", id);
      // Locked only for a real change: an order, station or channel being written at this outlet commits first (and is
      // seen below) or waits and finds the new brand (the brand trigger reads the outlet with a key share lock). The
      // outlet's stations are locked before the outlet, in the order a station's own request takes them (its station,
      // then the outlet), so the two wait for each other instead of deadlocking.
      const current = seen.brandId === body.brand_id ? seen : await lockOutletWithStations(p.merchantId, id);
      if (current.brandId !== body.brand_id) {
        await merchantBrand(p.merchantId, body.brand_id);
        // Both checks see every brand's rows: an order or channel of a brand the caller cannot see holds the outlet too.
        const [traded, linked] = await withEveryOutlet(async () => [
          // Orders keep the brand they were taken under, and so do their reports: an outlet that has traded stays with its brand.
          (await db().select({ id: orders.id }).from(orders).where(eq(orders.outletId, id)).limit(1))[0],
          // A channel sells one of its brand's menus, so it cannot simply follow the outlet to another brand.
          (await db().select({ id: channelLinks.id }).from(channelLinks).where(eq(channelLinks.outletId, id)).limit(1))[0],
        ]);
        if (traded) throw new AppError("state_conflict", "This outlet has orders, so its brand cannot change", { remedy: "Add a new outlet for the other brand, and archive this one when it is no longer used.", details: { reason: "outlet_has_orders", field: "brand_id" } });
        if (linked) throw new AppError("state_conflict", "This outlet has channels set up for its brand, so its brand cannot change", { remedy: "Add a new outlet for the other brand, and archive this one.", details: { reason: "outlet_has_channels", field: "brand_id" } });
        // The outlet first, then what is under it: the database keeps a station on its outlet's brand.
        await db().update(outlets).set({ brandId: body.brand_id }).where(and(eq(outlets.id, id), eq(outlets.merchantId, p.merchantId)));
        await db().update(stations).set({ brandId: body.brand_id }).where(eq(stations.outletId, id));
      }
    }
    const [row] = await db()
      .update(outlets)
      .set({
        // Reads the row back when only an unchanged brand was sent.
        ...(body.brand_id !== undefined && { brandId: body.brand_id }),
        ...(body.name !== undefined && { name: body.name }),
        ...(body.address !== undefined && { address: body.address }),
        ...(body.phone !== undefined && { phone: body.phone }),
        ...(body.legal_name !== undefined && { legalName: body.legal_name }),
        ...(body.business_registration_no !== undefined && { businessRegistrationNo: body.business_registration_no }),
        ...(body.tax_registration_no !== undefined && { taxRegistrationNo: body.tax_registration_no }),
        ...(body.business_day_cutoff !== undefined && { businessDayCutoff: body.business_day_cutoff }),
        ...(body.hours !== undefined && { hours: body.hours }),
        ...(body.service_theme_from !== undefined && { serviceThemeFrom: body.service_theme_from }),
        ...(body.legacy_id !== undefined && { legacyId: body.legacy_id }),
        ...(body.archived !== undefined && { archivedAt: body.archived ? new Date() : null }),
      })
      .where(and(eq(outlets.id, id), eq(outlets.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("outlet", id);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "outlet.updated", aggregate: { kind: "outlet", id }, operationId: "outlets.update", payload: body, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "outlets.update", targetKind: "outlet", targetId: id, details: body });
    return c.json({ data: toOutlet(row), events: [ev], warnings: [] }, 200);
  });

  /* Stations */
  defineOp(app, { op: "stations.list", method: "get", path: "/v1/outlets/{id}/stations", tags: ["organisation"], request: { params: z.object({ id: z.uuid() }), query: z.object({ include_archived: z.enum(["true", "false"]).optional() }) }, responses: { 200: jsonResponse(listResponse(StationSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const q = c.req.valid("query");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const rows = await db().select().from(stations).where(q.include_archived === "true" ? eq(stations.outletId, id) : and(eq(stations.outletId, id), isNull(stations.archivedAt))).orderBy(asc(stations.name));
    return c.json({ data: rows.map((s) => toStation(s, p)), next_cursor: null }, 200);
  });

  defineOp(app, { op: "stations.create", method: "post", path: "/v1/stations", tags: ["organisation"], request: { body: jsonBody(StationInput) }, responses: { 201: jsonResponse(mutationResponse(StationSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const body = c.req.valid("json");
    const [outlet] = await db().select({ id: outlets.id, brandId: outlets.brandId }).from(outlets).where(eq(outlets.id, body.outlet_id)).limit(1);
    if (!outlet) throw AppError.notFound("outlet", body.outlet_id);
    // A station is on its outlet's brand, whatever its kind. brand_id may be left out; another brand is refused.
    if (body.brand_id && body.brand_id !== outlet.brandId) throw stationBrandIsOutlets();
    assertAutoLock(body.auto_lock_seconds);
    assertPaymentImage(body.payment_image_url);
    const [row] = await db()
      .insert(stations)
      .values({ id: body.id, merchantId: p.merchantId, outletId: body.outlet_id, name: body.name, brandId: outlet.brandId, layoutId: body.layout_id ?? null, payBeforeFiring: body.pay_before_firing ?? false, seatsEnabled: body.seats_enabled ?? false, home: body.home ?? "floor", receiptPrinterId: body.receipt_printer_id ?? null, textSize: body.text_size ?? "standard", autoLockSeconds: body.auto_lock_seconds ?? null, kind: body.kind ?? "pos", displayDestinationIds: body.display_destination_ids ?? [], showsStationId: body.shows_station_id ?? null, waitingChannelLinkId: body.waiting_channel_link_id ?? null, paymentTenderTypeId: body.payment_tender_type_id ?? null, paymentImageUrl: body.payment_image_url || null })
      .returning();
    await assertDestinations(row!);
    await assertCustomerDisplay(row!);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: body.outlet_id, type: "station.created", aggregate: { kind: "station", id: row!.id }, operationId: "stations.create", payload: withoutImageBytes({ ...toStation(row!), payment_image_url: row!.paymentImageUrl ?? undefined }), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: await businessDayInputs(p.merchantId, body.outlet_id) }, p);
    await recordAudit(p, { action: "stations.create", targetKind: "station", targetId: row!.id, outletId: body.outlet_id, details: withoutImageBytes({ name: row!.name, payment_image_url: row!.paymentImageUrl ?? undefined }) });
    return c.json({ data: toStation(row!, p), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "stations.update", method: "patch", path: "/v1/stations/{id}", tags: ["organisation"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(StationPatch) }, responses: { 200: jsonResponse(mutationResponse(StationSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const sent = c.req.valid("json");
    // A null brand is taken as left out: an older back office sends it for a kitchen display, whose brand is now its outlet's.
    const body: Omit<typeof sent, "brand_id"> & { brand_id?: string } = { ...sent, brand_id: sent.brand_id ?? undefined };
    if (body.brand_id === undefined) delete body.brand_id;
    if (Object.keys(body).length === 0) throw AppError.validation("Nothing to update");
    assertAutoLock(body.auto_lock_seconds);
    assertPaymentImage(body.payment_image_url);
    // A station's brand is its outlet's: it changes with the outlet (outlets.update), never on its own.
    if (body.brand_id !== undefined) {
      const [current] = await db().select({ outletBrand: outlets.brandId }).from(stations).innerJoin(outlets, eq(outlets.id, stations.outletId)).where(and(eq(stations.id, id), eq(stations.merchantId, p.merchantId))).limit(1);
      if (!current) throw AppError.notFound("station", id);
      if (body.brand_id !== current.outletBrand) throw stationBrandIsOutlets();
    }
    const [row] = await db()
      .update(stations)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.brand_id !== undefined && { brandId: body.brand_id }),
        ...(body.layout_id !== undefined && { layoutId: body.layout_id }),
        ...(body.pay_before_firing !== undefined && { payBeforeFiring: body.pay_before_firing }),
        ...(body.seats_enabled !== undefined && { seatsEnabled: body.seats_enabled }),
        ...(body.home !== undefined && { home: body.home }),
        ...(body.receipt_printer_id !== undefined && { receiptPrinterId: body.receipt_printer_id }),
        ...(body.text_size !== undefined && { textSize: body.text_size }),
        ...(body.auto_lock_seconds !== undefined && { autoLockSeconds: body.auto_lock_seconds }),
        ...(body.display_destination_ids !== undefined && { displayDestinationIds: body.display_destination_ids }),
        ...(body.shows_station_id !== undefined && { showsStationId: body.shows_station_id }),
        ...(body.waiting_channel_link_id !== undefined && { waitingChannelLinkId: body.waiting_channel_link_id }),
        ...(body.payment_tender_type_id !== undefined && { paymentTenderTypeId: body.payment_tender_type_id }),
        ...(body.payment_image_url !== undefined && { paymentImageUrl: body.payment_image_url || null }),
        ...(body.archived !== undefined && { archivedAt: body.archived ? new Date() : null }),
        ...(body.archived === true && { tokenHash: null }),
      })
      .where(and(eq(stations.id, id), eq(stations.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("station", id);
    if (body.display_destination_ids !== undefined) await assertDestinations(row);
    if (CUSTOMER_DISPLAY_FIELDS.some((f) => body[f] !== undefined)) await assertCustomerDisplay(row);
    // Archiving unpairs the device and ends its PIN sessions and unused codes; restoring it needs a new pairing.
    if (body.archived === true) {
      await db().update(staffSessions).set({ endedAt: new Date() }).where(and(eq(staffSessions.stationId, id), isNull(staffSessions.endedAt)));
      await db().update(stationPairingCodes).set({ expiresAt: sql`now()` }).where(and(eq(stationPairingCodes.stationId, id), isNull(stationPairingCodes.usedAt)));
    }
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: row.outletId, type: "station.updated", aggregate: { kind: "station", id }, operationId: "stations.update", payload: withoutImageBytes(body), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: await businessDayInputs(p.merchantId, row.outletId) }, p);
    await recordAudit(p, { action: "stations.update", targetKind: "station", targetId: id, outletId: row.outletId, details: withoutImageBytes(body) });
    return c.json({ data: toStation(row, p), events: [ev], warnings: [] }, 200);
  });
}
