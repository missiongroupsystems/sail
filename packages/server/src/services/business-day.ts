import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { businessDayCloses, merchantSettings, outlets } from "../db/schema/index.js";
import { businessDateFor, businessDayStart } from "../lib/time.js";
import { AppError } from "../lib/errors.js";

/**
 * Business-day inputs for a merchant (and outlet): the cutoff time and the time
 * zone. Every "today" in the register (event stamping, daily caps, sold-out-for-
 * today, Z-reports, reopen) derives from these, never from the calendar date.
 */
export type BusinessDayInputs = { cutoff: string; timeZone: string };

export async function businessDayInputs(merchantId: string, outletId?: string | null): Promise<BusinessDayInputs> {
  // Both at once: the outlet's cutoff does not depend on the merchant's.
  const [[s], [o]] = await Promise.all([
    db().select({ cutoff: merchantSettings.businessDayCutoff, timezone: merchantSettings.timezone }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1),
    outletId ? db().select({ cutoff: outlets.businessDayCutoff }).from(outlets).where(eq(outlets.id, outletId)).limit(1) : Promise.resolve([]),
  ]);
  if (!s) throw AppError.notFound("merchant settings", merchantId);
  return { cutoff: o?.cutoff || s.cutoff, timeZone: s.timezone };
}

/** Time zone and locale printed on the merchant's tickets. */
export async function printLocale(merchantId: string): Promise<{ time_zone: string; locale: string }> {
  const [s] = await db().select({ timezone: merchantSettings.timezone, locale: merchantSettings.locale }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  if (!s) throw AppError.notFound("merchant settings", merchantId);
  return { time_zone: s.timezone, locale: s.locale };
}

async function isClosed(outletId: string, businessDate: string): Promise<boolean> {
  const [closed] = await db().select({ id: businessDayCloses.id }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, businessDate))).limit(1);
  return closed != null;
}

/** A closed business day can no longer change (pricing-semantics §10): a correction is a refund on a later day. */
export async function assertBusinessDayOpen(outletId: string, businessDate: string) {
  if (await isClosed(outletId, businessDate)) throw AppError.invariant("business_day_closed", `Business day ${businessDate} is closed`, "Correct it with a refund instead.");
}

/** The calendar day after a YYYY-MM-DD date. */
export function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/**
 * The business day new orders, shifts, payments and refunds are dated on: the clock's, or, once the clock's day has
 * been closed early (before the cutoff), the next one, so a closed day's stored Z-report never changes (§10).
 */
export async function currentBusinessDate(merchantId: string, outletId: string, at = new Date()): Promise<string> {
  return (await businessDayState(merchantId, outletId, at)).business_date;
}

/**
 * The outlet's current business date (`currentBusinessDate`) and, when the clock's business day was closed early (before
 * its cutoff), that day and when it was closed, else null: one read of the inputs and the close, as the floor reports.
 * New orders are then dated on the next day, which cannot be closed until it has started.
 */
export async function businessDayState(merchantId: string, outletId: string, at = new Date()): Promise<{ business_date: string; day_closed: { business_date: string; closed_at: string } | null }> {
  const { today } = await businessToday(merchantId, outletId, at);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return closed ? { business_date: nextDate(today), day_closed: { business_date: today, closed_at: closed.closedAt.toISOString() } } : { business_date: today, day_closed: null };
}

/** The current business date for a merchant and outlet. */
export async function businessToday(merchantId: string, outletId?: string | null, at = new Date()): Promise<{ bd: BusinessDayInputs; today: string }> {
  const bd = await businessDayInputs(merchantId, outletId);
  return { bd, today: businessDateFor(at, bd.cutoff, bd.timeZone) };
}

/**
 * When the outlet's current business day began: the clock's day's cutoff, or, once that day was closed early, the
 * moment it was closed (what comes after belongs to the next day).
 */
export async function currentBusinessDayStart(merchantId: string, outletId: string, at = new Date()): Promise<Date> {
  const { bd, today } = await businessToday(merchantId, outletId, at);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return closed?.closedAt ?? businessDayStart(today, bd.cutoff, bd.timeZone);
}
