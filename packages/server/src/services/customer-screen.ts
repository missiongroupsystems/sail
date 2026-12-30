import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { roundCash } from "@sail/shared";
import { db } from "../db/client.js";
import { brands, channelLinks, checkAllocations, checks, customerScreens, merchantSettings, orderAdjustments, orderLines, orders, outlets, payments, stations, tenderTypes } from "../db/schema/index.js";
import type { Principal } from "../auth/principal.js";
import { AppError } from "../lib/errors.js";
import { modifierLabel } from "../lib/modifier-label.js";
import { displayOrder } from "./courses.js";
import { compileMenu } from "./menu.js";
import { waitingLineIds } from "./open-orders.js";

/**
 * The customer display: a screen facing the customer that shows the order open on one POS station. The POS says what it
 * has open (`showOnCustomerDisplays`) and the display reads it back in the customer's terms (`customerScreen`): what was
 * keyed in, the register's own amounts, and nothing about staff, notes or other orders.
 */

/** How long after an order is paid opening it again on the POS still shows it as paid: later, it is someone looking an old order up. */
export const PAID_SHOWN_MS = 10 * 60_000;

/**
 * How long the display shows an order the POS no longer speaks for: an iPad that died or a page that was closed says
 * nothing more. An open POS repeats itself every 30 s (web, `STILL_OPEN_MS`), so a few lost calls do not clear the screen.
 */
const SPOKEN_FOR_MS = 2 * 60_000;

/** The station a customer display is paired to, or a refusal for anyone else. */
export async function customerDisplayOf(p: Principal): Promise<typeof stations.$inferSelect> {
  const [st] = p.type === "station" && p.kind === "customer" ? await db().select().from(stations).where(and(eq(stations.id, p.stationId), eq(stations.merchantId, p.merchantId))).limit(1) : [];
  if (!st) throw new AppError("permission_denied", "Only a customer display reads this", { remedy: "Pair this device to a customer display station." });
  return st;
}

/** Live customer displays that show this POS station. */
async function displaysShowing(stationId: string): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(stations).where(and(eq(stations.showsStationId, stationId), eq(stations.kind, "customer"), isNull(stations.archivedAt)));
  return r?.n ?? 0;
}

export type ShownOnPos = { orderId: string | null; checkId: string | null; tenderTypeId: string | null };

/**
 * Record what a POS station has open. Returns how many customer displays show it; with none, nothing is kept, not even
 * what was said while one did, or it would be on the screen when a display is next set to this station.
 * `still`: the POS repeats that this is open. It only counts while that is what is shown, so a tab left on an order does
 * not take the screen back from what another tab of the station opened since.
 */
export async function showOnCustomerDisplays(station: { id: string; merchantId: string; outletId: string }, shown: ShownOnPos, still: boolean): Promise<number> {
  const displays = await displaysShowing(station.id);
  if (displays === 0) {
    await db().delete(customerScreens).where(eq(customerScreens.stationId, station.id));
    return 0;
  }
  if (still) {
    const same = (column: AnyPgColumn, value: string | null) => (value === null ? isNull(column) : eq(column, value));
    await db()
      .update(customerScreens)
      .set({ updatedAt: new Date() })
      .where(and(eq(customerScreens.stationId, station.id), same(customerScreens.orderId, shown.orderId), same(customerScreens.checkId, shown.checkId), same(customerScreens.tenderTypeId, shown.tenderTypeId)));
    return displays;
  }
  if (shown.orderId) {
    const [order] = await db().select({ id: orders.id }).from(orders).where(and(eq(orders.id, shown.orderId), eq(orders.outletId, station.outletId))).limit(1);
    if (!order) throw AppError.notFound("order", shown.orderId);
  }
  if (shown.checkId) {
    const [bill] = shown.orderId ? await db().select({ id: checks.id }).from(checks).where(and(eq(checks.id, shown.checkId), eq(checks.orderId, shown.orderId))).limit(1) : [];
    if (!bill) throw AppError.notFound("check", shown.checkId);
  }
  if (shown.tenderTypeId) {
    const [tender] = await db().select({ id: tenderTypes.id }).from(tenderTypes).where(eq(tenderTypes.id, shown.tenderTypeId)).limit(1);
    if (!tender) throw AppError.notFound("tender type", shown.tenderTypeId);
  }
  const values = { ...shown, updatedAt: new Date() };
  await db()
    .insert(customerScreens)
    .values({ stationId: station.id, merchantId: station.merchantId, outletId: station.outletId, ...values })
    .onConflictDoUpdate({ target: customerScreens.stationId, set: values });
  return displays;
}

/** What the display's POS station has open, or null: nothing is, it has gone quiet, the display shows no station, or that station is out of use. */
export async function shownFor(display: typeof stations.$inferSelect): Promise<(ShownOnPos & { orderId: string }) | null> {
  if (!display.showsStationId) return null;
  const [row] = await db()
    .select({ orderId: customerScreens.orderId, checkId: customerScreens.checkId, tenderTypeId: customerScreens.tenderTypeId })
    .from(customerScreens)
    .innerJoin(stations, eq(stations.id, customerScreens.stationId))
    .where(and(eq(customerScreens.stationId, display.showsStationId), eq(customerScreens.outletId, display.outletId), gt(customerScreens.updatedAt, new Date(Date.now() - SPOKEN_FOR_MS)), isNull(stations.archivedAt), sql`${stations.tokenHash} is not null`))
    .limit(1);
  return row?.orderId ? { ...row, orderId: row.orderId } : null;
}

const WAITING = { state: "waiting" as const, order: null, payment: null, paid: null };

/** The display's screen now. Every amount is one the register stored; the display adds nothing up. */
export async function customerScreen(display: typeof stations.$inferSelect) {
  const shown = await shownFor(display);
  if (!shown) return WAITING;
  const [order] = await db().select().from(orders).where(eq(orders.id, shown.orderId)).limit(1);
  if (!order || order.status === "cancelled") return WAITING;
  const bills = await db().select().from(checks).where(eq(checks.orderId, order.id)).orderBy(asc(checks.index));
  const bill = bills.find((b) => b.id === shown.checkId) ?? null;

  // Refunded since. A POS on the order or bill screen names no bill, and the order itself does not say it was refunded.
  // One with a bill still to pay goes on showing.
  const concerned = bill ? [bill] : bills;
  if (concerned.every((b) => b.status !== "open") && concerned.some((b) => b.status !== "paid")) return WAITING;

  const settled = bill ? bill.status !== "open" : order.status === "completed";
  if (settled) {
    const paidAt = bill ? bill.paidAt : order.completedAt;
    if (!paidAt || Date.now() - paidAt.getTime() > PAID_SHOWN_MS) return WAITING;
  }
  // A split bill shows its own share of the order; otherwise the bill is the order.
  const view = await orderForCustomer(order, bill && bills.length > 1 ? bill : null);
  if (view.lines.length === 0) return WAITING;

  if (settled) {
    const taken = await db()
      .select({ tender: payments.tenderName, amount: payments.amount, rounding: payments.roundingCents, tip: payments.tipCents, change: payments.changeCents })
      .from(payments)
      .where(and(bill ? eq(payments.checkId, bill.id) : eq(payments.orderId, order.id), eq(payments.status, "recorded")))
      .orderBy(asc(payments.createdAt));
    return { state: "paid" as const, order: view, payment: null, paid: { payments: taken.map((t) => ({ tender: t.tender, amount: t.amount + t.rounding + t.tip })), change: taken.reduce((n, t) => n + t.change, 0) } };
  }

  const balance = bill ? bill.total - bill.paidTotal : order.total - bills.reduce((n, b) => n + b.paidTotal, 0);
  if (!bill) return { state: "order" as const, order: { ...view, due: balance }, payment: null, paid: null };
  const [tender] = shown.tenderTypeId ? await db().select({ id: tenderTypes.id, name: tenderTypes.name, isCash: tenderTypes.isCash }).from(tenderTypes).where(eq(tenderTypes.id, shown.tenderTypeId)).limit(1) : [];
  // Cash is rounded when it settles the bill, as the payment will be recorded, so the customer reads the amount asked for.
  const [settings] = tender?.isCash ? await db().select({ step: merchantSettings.cashRoundingIncrement }).from(merchantSettings).where(eq(merchantSettings.merchantId, order.merchantId)).limit(1) : [];
  const due = settings?.step && settings.step > 1 ? roundCash(balance, settings.step).rounded : balance;
  return { state: "pay" as const, order: { ...view, due }, payment: tender ? { tender_type_id: tender.id, tender: tender.name } : null, paid: null };
}

/** The order (or one bill of it) as the customer reads it: no staff, notes, voided items or QR rounds staff have not taken. */
async function orderForCustomer(order: typeof orders.$inferSelect, bill: typeof checks.$inferSelect | null) {
  const [rows, waiting, adjs, shares] = await Promise.all([
    db().select().from(orderLines).where(and(eq(orderLines.orderId, order.id), ne(orderLines.status, "voided"))).orderBy(asc(orderLines.sort), asc(orderLines.createdAt)),
    waitingLineIds(order.id),
    db().select({ id: orderAdjustments.id, name: orderAdjustments.name, total: orderAdjustments.total }).from(orderAdjustments).where(eq(orderAdjustments.orderId, order.id)).orderBy(asc(orderAdjustments.sort)),
    bill ? db().select().from(checkAllocations).where(eq(checkAllocations.checkId, bill.id)) : Promise.resolve(null),
  ]);
  const shareOf = shares && new Map(shares.map((s) => [s.orderLineId, s]));
  const lines = rows
    .filter((l) => !waiting.has(l.id) && (!shareOf || shareOf.has(l.id)))
    .map((l) => {
      const share = shareOf?.get(l.id);
      return {
        id: l.id,
        name: l.name,
        quantity: l.quantity,
        share: share && share.shareNum !== share.shareDen ? `${share.shareNum}/${share.shareDen}` : null,
        modifiers: l.modifiers.map((m) => ({ name: modifierLabel(m), price: m.price * m.quantity })),
        amount: share ? share.base : l.baseAmount,
      };
    });
  const adjustmentTotal = (id: string, whole: number) => (shares ? shares.reduce((n, s) => n + (s.adjustments[id]?.amount ?? 0), 0) : whole);
  const totals = bill ?? order;
  return {
    id: order.id,
    order_no: order.orderNo,
    order_type: order.orderType,
    bill_label: bill?.label ?? null,
    item_count: lines.reduce((n, l) => n + l.quantity, 0),
    lines,
    subtotal: totals.subtotal,
    adjustments: adjs.map((a) => ({ name: a.name, amount: adjustmentTotal(a.id, a.total) })).filter((a) => a.amount !== 0),
    tax_mode: order.taxMode,
    taxes: totals.taxes.map((t) => ({ name: t.name, amount: t.amount })),
    total: totals.total,
    due: 0,
  };
}

/** What the display looks like and shows between customers: it changes with the back office, not with each order. */
export async function customerScreenSettings(display: typeof stations.$inferSelect) {
  const [[row], menu, [tender]] = await Promise.all([
    db().select({ outlet: outlets.name, brand: brands }).from(outlets).innerJoin(brands, eq(brands.id, outlets.brandId)).where(eq(outlets.id, display.outletId)).limit(1),
    display.waitingChannelLinkId ? waitingMenu(display.waitingChannelLinkId) : Promise.resolve([]),
    display.paymentTenderTypeId ? db().select({ id: tenderTypes.id }).from(tenderTypes).where(and(eq(tenderTypes.id, display.paymentTenderTypeId), isNull(tenderTypes.archivedAt))).limit(1) : Promise.resolve([]),
  ]);
  if (!row) throw AppError.notFound("outlet", display.outletId);
  return {
    outlet_name: row.outlet,
    brand: { name: row.brand.name, logo_url: row.brand.logoUrl || null, accent_color: row.brand.accentColor, background_color: row.brand.backgroundColor },
    shows_station: display.showsStationId != null,
    menu,
    payment_image: tender && display.paymentImageUrl ? { tender_type_id: tender.id, image_url: display.paymentImageUrl } : null,
  };
}

/** The sections on sale now with their items and menu prices. An item sold out stays, marked; one outside its hours does not. */
async function waitingMenu(channelLinkId: string) {
  const compiled = await compileMenu(channelLinkId, new Date());
  return displayOrder(compiled.menu.sections.map((s) => ({ ...s, parentId: s.parent_id })))
    .filter((s) => s.available_now)
    .map((s) => ({
      id: s.id,
      name: s.name,
      items: s.items.flatMap(({ product_id }) => {
        const p = compiled.products[product_id];
        if (!p || (!p.available_now && !p.sold_out)) return [];
        return [{ id: p.id, name: p.name, price: p.open_price ? null : p.price, sold_out: p.sold_out }];
      }),
    }))
    .filter((s) => s.items.length > 0);
}

/** The settings of a customer display name records of its own outlet; any other station has none of them. */
export async function assertCustomerDisplay(st: typeof stations.$inferSelect) {
  const refuse = (message: string, remedy: string, field: string) => AppError.validation(message, { remedy, details: { field } });
  if (st.kind !== "customer") {
    if (st.showsStationId || st.waitingChannelLinkId || st.paymentTenderTypeId || st.paymentImageUrl) throw AppError.validation("Only a customer display shows a POS station's order, a menu or a payment image", { remedy: "Create a station of kind customer for the customer's screen." });
    return;
  }
  if (st.showsStationId) {
    const [pos] = await db().select({ id: stations.id }).from(stations).where(and(eq(stations.id, st.showsStationId), eq(stations.outletId, st.outletId), eq(stations.kind, "pos"), isNull(stations.archivedAt))).limit(1);
    if (!pos) throw refuse("shows_station_id names a POS station this outlet does not have", "Pick a live POS station of the display's own outlet.", "shows_station_id");
  }
  if (st.waitingChannelLinkId) {
    const [link] = await db().select({ id: channelLinks.id }).from(channelLinks).where(and(eq(channelLinks.id, st.waitingChannelLinkId), eq(channelLinks.outletId, st.outletId))).limit(1);
    if (!link) throw refuse("waiting_channel_link_id names a menu this outlet does not sell", "Pick a channel of the display's own outlet.", "waiting_channel_link_id");
  }
  if (st.paymentTenderTypeId) {
    const [tender] = await db().select({ id: tenderTypes.id }).from(tenderTypes).where(and(eq(tenderTypes.id, st.paymentTenderTypeId), isNull(tenderTypes.archivedAt))).limit(1);
    if (!tender) throw refuse("payment_tender_type_id names a payment method that is not in use", "Pick a payment method in use.", "payment_tender_type_id");
  }
  if (st.paymentImageUrl && !st.paymentTenderTypeId) throw refuse("A payment image needs the payment method it is for", "Pick the payment method the image shows with, or remove the image.", "payment_tender_type_id");
}
