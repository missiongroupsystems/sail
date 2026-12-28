import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { taxInPrices } from "../lib/tax-in-prices.js";
import { drawerCap, formatMoney, type TaxAmount, type TaxBreakdown } from "@sail/shared";
import { db, tx } from "../db/client.js";
import { businessDayCloses, merchantSettings, orderAdjustments, orderLines, orders, payments, refundTenders, refunds as refundRows, shifts, staff, tenderTypes } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { businessToday } from "./business-day.js";
import { brandScopeFor, type Principal } from "../auth/principal.js";
import { taxDue } from "./tax-due.js";

/**
 * Shifts and the basic Z-report. The
 * full breakdown by rule and reporting class arrives in v0.9; this covers
 * sales, tenders, expected vs counted cash, rounding, voids and covers.
 */
export type ZReport = {
  scope: { outlet_id: string; station_id: string | null; business_date: string; shift_id: string | null };
  /**
   * `count`, `by_type` and `covers` are the completed orders that are checks (@sail/shared `countsAsCheck`: an empty order is
   * not one). `open_count` is every order still open, empty ones too: each of them holds back the day's close until it is
   * settled or cancelled.
   */
  orders: { count: number; by_type: Record<string, number>; covers: number; open_count: number };
  /**
   * `gross` and `discounts` are the items at menu prices and their discounts, as charged (tax included in inclusive mode).
   * `net` is net sales: items after discounts, without tax and fees, less `refunds` (the refunds' net).
   * `fees` excludes tax; `tax` is by component in `taxes`. `total` is the completed orders' total before refunds,
   * so `net + refunds + fees + tax = total`. The tenders add up to `total` only when every order was opened, paid and
   * completed in this scope; `reconciliation` gives the difference.
   * Before refunds, `net_before_refunds + fees + tax = total`; after them, `total_after_refunds = total - refunds.amount`
   * (the `refunds` block splits that amount into net, fees and tax).
   */
  /**
   * `tax_in_prices`: with tax included in prices, the tax inside the items (gross less discounts less net before refunds); 0 when tax is added on top.
   * `fees_charged`: the fees as they were charged, their tax included in inclusive mode (`fees` plus the fees' tax), so
   * with tax in prices `gross + discounts + fees_charged = total`; with tax added on top it equals `fees`.
   */
  sales: { gross: number; discounts: number; fees: number; fees_charged: number; tax: number; taxes: TaxBreakdown[]; refunds: number; net: number; total: number; net_before_refunds: number; total_after_refunds: number; tax_in_prices: number };
  adjustments: { rule_key: string; name: string; kind: string; report_class: string; total: number; count: number }[];
  /**
   * Per tender: `amount` applied, `rounding` and `tips` on top, `refunds` given back on it (amount, rounding and tips),
   * `reversed` taken and then reversed (counted nowhere else), and `net = amount + rounding + tips − refunds`: what the
   * card terminal's end-of-day total should show for that tender. `terminal`: the tender sends payments to a card
   * terminal (it has a payment provider), so its net is what that terminal's end-of-day total shows.
   */
  tenders: { tender_type_id: string; tender: string; is_cash: boolean; terminal: boolean; count: number; amount: number; rounding: number; tips: number; refunds: number; reversed: number; net: number }[];
  /** Register-computed totals across tenders, so clients never add rows up: `non_cash` is the figure to compare with the terminal's end-of-day total. */
  tenders_summary: { cash: number; non_cash: number; tips: number; count: number };
  /**
   * `expected = float + cash_payments + rounding + tips - refunds`: cash tips stay in the drawer until they are paid out; `refunds` is the cash given back, tips included.
   * For a day or a station-day every figure here covers the same drawers, the closed shifts, so expected, counted and variance agree;
   * drawers still open are left out and given apart in `open_shifts` (their number, floats and the cash expected in them so far).
   */
  cash: { float: number; cash_payments: number; rounding: number; tips: number; refunds: number; expected: number; counted: number | null; variance: number | null; open_shifts: { count: number; float: number; cash_payments: number; rounding: number; tips: number; refunds: number; expected: number } };
  /**
   * Lines voided after they were sent to the kitchen. Null for a shift's report: a void records who voided it and when,
   * not the station or shift it was voided at, so no shift's share can be told apart.
   */
  voids: { count: number; quantity: number; value: number } | null;
  /**
   * `amount` is the bills' share given back, `net + fees + tax = amount`; `taxes` is the tax given back, by component: a
   * period's tax due is `sales.taxes` less these, component by component. `tips` were given back on top of `amount`
   * (a whole-bill refund returns the tip); the cash ones are in `cash.refunds`.
   */
  refunds: { count: number; amount: number; net: number; fees: number; tax: number; tips: number; taxes: TaxAmount[] };
  /** The tax due by component: `sales.taxes` less `refunds.taxes`, matched on name and rate. Empty for a shift's report. */
  tax_due: TaxAmount[];
  /** Payments taken in this scope and then reversed (voided, or reversed by a reopen): they count in no tender. */
  reversals: { count: number; amount: number; cash_amount: number; items: { payment_id: string; order_no: string; tender: string; is_cash: boolean; amount: number; reversed_at: string | null; reversed_by: string | null; reason: string | null }[] };
  /**
   * How the tenders reconcile to the sales (pricing-semantics §10): `tenders = sales_total + paid_on_other_orders −
   * paid_elsewhere`. `paid_on_other_orders` is what this scope took for orders that are not its completed sales (still
   * open, part-paid, or of another day, station or shift); `paid_elsewhere` is what its completed sales were paid in another
   * day, station or shift. `paid_on_other_orders` splits into `held_on_open_orders` (money taken on orders still open:
   * part-paid tables, a QR table waiting) and `paid_for_other_orders` (completed or cancelled orders of another day,
   * station or shift), so the report reads on its face: tenders = completed sales + held on open orders + paid for other orders −
   * paid elsewhere + `beyond_order_totals` (money taken on completed orders beyond their totals: owed to the guest).
   */
  reconciliation: { tenders: number; sales_total: number; paid_on_other_orders: number; paid_elsewhere: number; held_on_open_orders: number; paid_for_other_orders: number; beyond_order_totals: number };
  generated_at: string;
};

type Scope = { outletId: string; businessDate: string; stationId?: string | null; shiftId?: string | null; cashShiftIds?: string[] | null };

/** Refund figures arrive in v0.7 through this provider. */
let refundProvider: (scope: Scope) => Promise<{ count: number; amount: number; net: number; tax: number; tips: number; cash_amount: number; taxes: TaxAmount[] }> = async () => ({ count: 0, amount: 0, net: 0, tax: 0, tips: 0, cash_amount: 0, taxes: [] });
export function registerRefundTotals(fn: typeof refundProvider) {
  refundProvider = fn;
}

export async function zReport(scope: Scope, cashCounts: { float: number; counted: number | null; openShifts?: { ids: string[]; float: number } } = { float: 0, counted: null }): Promise<ZReport> {
  // One scope for a station's report: an order belongs to the station that settled it (took its last payment), or to
  // the station that opened it while nothing is paid. The tenders are what the station took, so its sales, Collected and
  // tenders cover the same orders; an order paid at two stations shows up in `reconciliation`.
  // A shift's report, the same way: an order belongs to the shift that took its last payment (an order nothing is paid on
  // yet belongs to no shift), so a shift's sales are its own, not its day's or station's. The orders the shift took any
  // payment on come first, through payments_shift_idx, so the last-payment test runs for those orders only, not the day's.
  const orderWhere = and(eq(orders.outletId, scope.outletId), eq(orders.businessDate, scope.businessDate), scope.shiftId ? sql`${orders.id} in (select p.order_id from payments p where p.shift_id = ${scope.shiftId} and p.status = 'recorded') and (select p.shift_id from payments p where p.order_id = ${orders.id} and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1) = ${scope.shiftId}` : scope.stationId ? sql`coalesce((select p.station_id from payments p where p.order_id = ${orders.id} and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1), ${orders.stationId}) = ${scope.stationId}` : sql`true`);
  const completed = and(orderWhere, eq(orders.status, "completed"));
  // `is_check` once per order (a materialized row set), as in the sales summary: the inlined view runs its probes per mention.
  const [o] = await tx()<{ count: number; covers: number; gross: number; discounts: number; fees: number; fees_charged: number; tax: number; net: number; total: number }[]>`
    with ro as materialized (select r.is_check, r.pax, r.subtotal, r.discount_total, r.fees_net, r.fee_total, r.tax_total, r.net_sales, r.total from report_orders r
      where r.outlet_id = ${scope.outletId} and r.business_date = ${scope.businessDate} ${scope.shiftId ? tx()`and r.order_id in (select p.order_id from payments p where p.shift_id = ${scope.shiftId} and p.status = 'recorded') and (select p.shift_id from payments p where p.order_id = r.order_id and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1) = ${scope.shiftId}` : scope.stationId ? tx()`and coalesce((select p.station_id from payments p where p.order_id = r.order_id and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1), r.station_id) = ${scope.stationId}` : tx()``})
    select (count(*) filter (where is_check))::int as count, coalesce(sum(pax) filter (where is_check),0)::bigint as covers, coalesce(sum(subtotal),0)::bigint as gross, coalesce(sum(discount_total),0)::bigint as discounts,
           coalesce(sum(fees_net),0)::bigint as fees, coalesce(sum(fee_total),0)::bigint as fees_charged, coalesce(sum(tax_total),0)::bigint as tax, coalesce(sum(net_sales),0)::bigint as net, coalesce(sum(total),0)::bigint as total
    from ro`;
  // The checks only, as `count` above: an empty order is no check (`is_check`, @sail/shared `countsAsCheck`).
  const byType = await db().select({ t: orders.orderType, n: sql<number>`count(*)::int` }).from(orders).where(and(completed, sql`exists (select 1 from report_orders r where r.order_id = ${orders.id} and r.is_check)`)).groupBy(orders.orderType);
  const taxes = await tx()<TaxBreakdown[]>`
    select t->>'name' as name, (t->>'bps')::int as bps, coalesce(sum((t->>'taxable')::bigint),0)::bigint as taxable, coalesce(sum((t->>'amount')::bigint),0)::bigint as amount
    from orders o, jsonb_array_elements(o.taxes) t
    where o.outlet_id = ${scope.outletId} and o.business_date = ${scope.businessDate} and o.status = 'completed' ${scope.shiftId ? tx()`and o.id in (select p.order_id from payments p where p.shift_id = ${scope.shiftId} and p.status = 'recorded') and (select p.shift_id from payments p where p.order_id = o.id and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1) = ${scope.shiftId}` : scope.stationId ? tx()`and coalesce((select p.station_id from payments p where p.order_id = o.id and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1), o.station_id) = ${scope.stationId}` : tx()``}
    group by 1, 2 order by 2, 1`;
  const [open] = await db().select({ n: sql<number>`count(*)::int` }).from(orders).where(and(orderWhere, sql`${orders.status} in ('open','fired','ready','out_for_delivery')`));
  const adj = await db()
    .select({ rule_key: orderAdjustments.ruleKey, name: orderAdjustments.name, kind: orderAdjustments.kind, report_class: orderAdjustments.reportClass, total: sql<number>`coalesce(sum(${orderAdjustments.total}),0)::bigint`, count: sql<number>`count(*)::int` })
    .from(orderAdjustments)
    .innerJoin(orders, eq(orders.id, orderAdjustments.orderId))
    .where(completed)
    .groupBy(orderAdjustments.ruleKey, orderAdjustments.name, orderAdjustments.kind, orderAdjustments.reportClass);
  const payScope = and(eq(payments.outletId, scope.outletId), scope.shiftId ? eq(payments.shiftId, scope.shiftId) : eq(payments.businessDate, scope.businessDate), scope.stationId && !scope.shiftId ? eq(payments.stationId, scope.stationId) : sql`true`);
  const payWhere = and(payScope, eq(payments.status, "recorded"));
  const taken = await db()
    .select({ tender_type_id: payments.tenderTypeId, tender: payments.tenderName, is_cash: payments.isCash, count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(amount),0)::bigint`, rounding: sql<number>`coalesce(sum(rounding_cents),0)::bigint`, tips: sql<number>`coalesce(sum(tip_cents),0)::bigint` })
    .from(payments)
    .where(payWhere)
    .groupBy(payments.tenderTypeId, payments.tenderName, payments.isCash);
  // Refunds count where they were given (their day, station or shift), on the tender of the payment they give back.
  const refundWhere = and(eq(refundRows.outletId, scope.outletId), scope.shiftId ? eq(refundRows.shiftId, scope.shiftId) : eq(refundRows.businessDate, scope.businessDate), scope.stationId && !scope.shiftId ? eq(refundRows.stationId, scope.stationId) : sql`true`);
  const backByTender = await db()
    .select({ tender_type_id: payments.tenderTypeId, tender: payments.tenderName, is_cash: payments.isCash, amount: sql<number>`coalesce(sum(${refundTenders.amount} + ${refundTenders.roundingCents} + ${refundTenders.tipCents}),0)::bigint` })
    .from(refundTenders)
    .innerJoin(refundRows, eq(refundRows.id, refundTenders.refundId))
    .innerJoin(payments, eq(payments.id, refundTenders.paymentId))
    .where(refundWhere)
    .groupBy(payments.tenderTypeId, payments.tenderName, payments.isCash);
  const reversedByTender = await db()
    .select({ tender_type_id: payments.tenderTypeId, tender: payments.tenderName, is_cash: payments.isCash, amount: sql<number>`coalesce(sum(amount),0)::bigint` })
    .from(payments)
    .where(and(payScope, eq(payments.status, "reversed")))
    .groupBy(payments.tenderTypeId, payments.tenderName, payments.isCash);
  const tenderKeys = [...taken, ...backByTender, ...reversedByTender].filter((t, i, all) => all.findIndex((x) => x.tender_type_id === t.tender_type_id) === i);
  const terminalTenders = tenderKeys.length ? await db().select({ id: tenderTypes.id, provider: tenderTypes.provider }).from(tenderTypes).where(inArray(tenderTypes.id, tenderKeys.map((k) => k.tender_type_id))) : [];
  const tenders = tenderKeys.map((k) => {
    const t = taken.find((x) => x.tender_type_id === k.tender_type_id);
    const back = Number(backByTender.find((x) => x.tender_type_id === k.tender_type_id)?.amount ?? 0);
    const reversed = Number(reversedByTender.find((x) => x.tender_type_id === k.tender_type_id)?.amount ?? 0);
    const amount = Number(t?.amount ?? 0);
    const rounding = Number(t?.rounding ?? 0);
    const tips = Number(t?.tips ?? 0);
    const terminal = Boolean(terminalTenders.find((x) => x.id === k.tender_type_id)?.provider);
    return { tender_type_id: k.tender_type_id, tender: t?.tender ?? k.tender, is_cash: k.is_cash, terminal, count: t?.count ?? 0, amount, rounding, tips, refunds: back, reversed, net: amount + rounding + tips - back };
  });
  const voidRows = scope.shiftId
    ? []
    : await db()
    // A voided line is worth quantity × (unit price + modifiers per unit); the same formula as the report_voids view.
    // Only lines sent to the kitchen count: one removed before sending, or by cancelling an order with nothing sent, is no void (L2).
    .select({ count: sql<number>`count(*)::int`, quantity: sql<number>`coalesce(sum(${orderLines.quantity}),0)::bigint`, value: sql<number>`coalesce(sum(${orderLines.quantity} * (${orderLines.unitPrice} + coalesce((select sum((m->>'price')::bigint * (m->>'quantity')::bigint) from jsonb_array_elements(${orderLines.modifiers}) m), 0))),0)::bigint` })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    // A void counts on its order's day whatever became of the order (a QR order cancelled after it, N5). For one station: the
    // station the order belongs to, or, for an order with none (a QR order nobody paid), the station that sent the line.
    .where(and(eq(orders.outletId, scope.outletId), eq(orders.businessDate, scope.businessDate), eq(orderLines.status, "voided"), isNotNull(orderLines.firedAt), scope.stationId ? sql`coalesce((select p.station_id from payments p where p.order_id = ${orders.id} and p.status = 'recorded' order by p.created_at desc, p.id desc limit 1), ${orders.stationId}, ${orderLines.firedFromStationId}) = ${scope.stationId}` : sql`true`));
  const refunds = await refundProvider(scope);
  // The drawer figures of a day cover its closed shifts only (see `cash`), so they need their own cash totals.
  const drawerIds = scope.shiftId ? null : (scope.cashShiftIds ?? null);
  const drawer = drawerIds ? await drawerCash(scope, drawerIds) : null;
  const reversed = await db()
    .select({ payment_id: payments.id, order_no: orders.orderNo, tender: payments.tenderName, is_cash: payments.isCash, amount: payments.amount, reversed_at: payments.reversedAt, reversed_by: staff.name, reason: payments.reversedReason })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .leftJoin(staff, eq(staff.id, payments.reversedBy))
    .where(and(payScope, eq(payments.status, "reversed")))
    .orderBy(payments.reversedAt);
  const [otherOrders] = await db()
    .select({ amount: sql<number>`coalesce(sum(${payments.amount}),0)::bigint` })
    .from(payments)
    .where(and(payWhere, sql`not exists (select 1 from ${orders} where ${orders.id} = ${payments.orderId} and ${completed})`));
  const [heldOpen] = await db()
    .select({ amount: sql<number>`coalesce(sum(${payments.amount}),0)::bigint` })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(payWhere, sql`${orders.status} in ('open','fired','ready','out_for_delivery')`));
  const [elsewhere] = await db()
    .select({ amount: sql<number>`coalesce(sum(${payments.amount}),0)::bigint` })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    // A payment with no shift or no station makes the scope NULL, not false; it was still paid outside this report.
    .where(and(completed, eq(payments.status, "recorded"), sql`not coalesce(${payScope}, false)`));
  const cashPayments = tenders.filter((t) => t.is_cash).reduce((s, t) => s + t.amount, 0);
  const drawerPayments = drawer ? drawer.payments : cashPayments;
  const rounding = drawer ? drawer.rounding : tenders.filter((t) => t.is_cash).reduce((s, t) => s + t.rounding, 0);
  const cashTips = drawer ? drawer.tips : tenders.filter((t) => t.is_cash).reduce((s, t) => s + t.tips, 0);
  const drawerRefunds = drawer ? drawer.refunds : refunds.cash_amount;
  const expected = cashCounts.float + drawerPayments + rounding + cashTips - drawerRefunds;
  return {
    scope: { outlet_id: scope.outletId, station_id: scope.stationId ?? null, business_date: scope.businessDate, shift_id: scope.shiftId ?? null },
    orders: { count: o?.count ?? 0, by_type: Object.fromEntries(byType.map((b) => [b.t, b.n])), covers: o?.covers ?? 0, open_count: open?.n ?? 0 },
    sales: { gross: o?.gross ?? 0, discounts: o?.discounts ?? 0, fees: o?.fees ?? 0, fees_charged: o?.fees_charged ?? 0, tax: o?.tax ?? 0, taxes, refunds: refunds.net, net: (o?.net ?? 0) - refunds.net, total: o?.total ?? 0, net_before_refunds: o?.net ?? 0, total_after_refunds: (o?.total ?? 0) - refunds.amount, tax_in_prices: taxInPrices(o?.gross ?? 0, o?.discounts ?? 0, o?.net ?? 0) },
    adjustments: adj,
    tenders,
    tenders_summary: { cash: cashPayments, non_cash: tenders.filter((t) => !t.is_cash).reduce((s, t) => s + t.amount, 0), tips: tenders.reduce((s, t) => s + t.tips, 0), count: tenders.reduce((s, t) => s + t.count, 0) },
    cash: { float: cashCounts.float, cash_payments: drawerPayments, rounding, tips: cashTips, refunds: drawerRefunds, expected, counted: cashCounts.counted, variance: cashCounts.counted == null ? null : cashCounts.counted - expected, open_shifts: await openDrawers(scope, cashCounts.openShifts) },
    voids: scope.shiftId ? null : (voidRows[0] ?? { count: 0, quantity: 0, value: 0 }),
    refunds: { count: refunds.count, amount: refunds.amount, net: refunds.net, fees: refunds.amount - refunds.net - refunds.tax, tax: refunds.tax, tips: refunds.tips, taxes: refunds.taxes },
    // Tax due is a period's figure: it is given only for a day or a station-day, not for a shift.
    tax_due: scope.shiftId ? [] : taxDue(taxes, refunds.taxes),
    reversals: {
      count: reversed.length,
      amount: reversed.reduce((s, p) => s + p.amount, 0),
      cash_amount: reversed.filter((p) => p.is_cash).reduce((s, p) => s + p.amount, 0),
      items: reversed.map((p) => ({ ...p, reversed_at: p.reversed_at?.toISOString() ?? null })),
    },
    reconciliation: { tenders: tenders.reduce((s, t) => s + t.amount, 0), sales_total: o?.total ?? 0, paid_on_other_orders: otherOrders?.amount ?? 0, paid_elsewhere: elsewhere?.amount ?? 0, held_on_open_orders: Number(heldOpen?.amount ?? 0), paid_for_other_orders: Number(otherOrders?.amount ?? 0) - Number(heldOpen?.amount ?? 0), beyond_order_totals: tenders.reduce((s, t) => s + t.amount, 0) - (o?.total ?? 0) - Number(otherOrders?.amount ?? 0) + Number(elsewhere?.amount ?? 0) },
    generated_at: new Date().toISOString(),
  };
}

/** The cash taken into and given back out of the named shifts' drawers. */
async function drawerCash(scope: Scope, ids: string[]) {
  if (!ids.length) return { payments: 0, rounding: 0, tips: 0, refunds: 0 };
  const [p] = await db()
    .select({ amount: sql<number>`coalesce(sum(amount),0)::bigint`, rounding: sql<number>`coalesce(sum(rounding_cents),0)::bigint`, tips: sql<number>`coalesce(sum(tip_cents),0)::bigint` })
    .from(payments)
    .where(and(eq(payments.outletId, scope.outletId), eq(payments.status, "recorded"), eq(payments.isCash, true), inArray(payments.shiftId, ids)));
  const r = await refundProvider({ outletId: scope.outletId, businessDate: scope.businessDate, cashShiftIds: ids });
  return { payments: Number(p?.amount ?? 0), rounding: Number(p?.rounding ?? 0), tips: Number(p?.tips ?? 0), refunds: r.cash_amount };
}

async function openDrawers(scope: Scope, open: { ids: string[]; float: number } | undefined) {
  if (!open || !open.ids.length) return { count: 0, float: 0, cash_payments: 0, rounding: 0, tips: 0, refunds: 0, expected: 0 };
  const d = await drawerCash(scope, open.ids);
  return { count: open.ids.length, float: open.float, cash_payments: d.payments, rounding: d.rounding, tips: d.tips, refunds: d.refunds, expected: open.float + d.payments + d.rounding + d.tips - d.refunds };
}

/**
 * A denomination count (keys are the piece value in cents, values are pieces) must add up to the
 * total the client sends, so the stored count and the stored total can never disagree.
 */
export function assertCountsMatch(counts: Record<string, number> | null | undefined, totalCents: number, what: string) {
  if (!counts || Object.keys(counts).length === 0) return;
  let sum = 0;
  for (const [key, pieces] of Object.entries(counts)) {
    const cents = Number(key);
    if (!Number.isInteger(cents) || cents <= 0) throw AppError.validation(`${what}: each count must be for a note or coin value`, { details: { key } });
    if (!Number.isInteger(pieces) || pieces < 0) throw AppError.validation(`${what}: piece counts must be whole numbers`, { details: { key, pieces } });
    sum += cents * pieces;
  }
  if (sum !== totalCents) throw AppError.validation(`${what}: the notes and coins counted do not add up to the total`, { remedy: "Count again, or clear the denominations and enter the total.", details: { counted_from_denominations: sum, total: totalCents } });
}

/** A float above what a drawer can hold (the cash counter's own limit) is a typing slip; refuse it in plain words. */
async function assertDrawerAmount(merchantId: string, cents: number, what: "opening float") {
  const [m] = await db().select({ denominations: merchantSettings.cashDenominations, currency: merchantSettings.currency, locale: merchantSettings.locale }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  if (!m) return;
  const cap = drawerCap(m.denominations);
  if (cents > cap) throw AppError.validation(`The ${what} can be at most ${formatMoney(cap, m)}`, { remedy: "Check the amount: that is more than a drawer holds.", details: { max_cents: cap } });
}

export async function openShift(principal: Principal, input: { outletId: string; stationId: string | null; name: string | null; floatCents: number; floatCounts: Record<string, number> | null; businessDate: string }) {
  assertCountsMatch(input.floatCounts, input.floatCents, "float");
  await assertDrawerAmount(principal.merchantId, input.floatCents, "opening float");
  const [existing] = await db()
    .select({ id: shifts.id })
    .from(shifts)
    .where(and(eq(shifts.outletId, input.outletId), eq(shifts.status, "open"), input.stationId ? eq(shifts.stationId, input.stationId) : isNull(shifts.stationId)))
    .limit(1);
  if (existing) throw AppError.state("A shift is already open here", ["close it first"], "Close the open shift before opening a new one.");
  const [row] = await db()
    .insert(shifts)
    .values({ merchantId: principal.merchantId, outletId: input.outletId, stationId: input.stationId, name: input.name, businessDate: input.businessDate, openedBy: principal.type === "staff" ? principal.id : null, openedByName: "name" in principal ? principal.name : null, floatCents: input.floatCents, floatCounts: input.floatCounts })
    .returning();
  return row!;
}

/**
 * A drawer and a business day belong to the whole outlet. A person scoped to some brands sees only those brands' orders
 * and payments, so their close would store one brand's figures as the outlet's (a false expected cash, a Z-report short
 * of the other brands' sales) and miss the other brands' open orders. They may close only when nothing of another brand
 * is in it; otherwise it is refused, and someone who sees every brand closes it.
 */
async function assertNoOtherBrands(principal: Principal, what: "shift" | "day", scope: { outletId: string; businessDate: string; shiftId?: string }) {
  const brands = brandScopeFor(principal);
  if (brands === "*") return;
  const mine = brands.split(",");
  await tx()`select set_config('app.current_brands', '*', true)`;
  try {
    const [r] = scope.shiftId
      ? await tx()<{ other: boolean }[]>`select exists (select 1 from payments p join orders o on o.id = p.order_id where p.shift_id = ${scope.shiftId} and not (o.brand_id = any(${mine}::uuid[])))
          or exists (select 1 from refunds f join orders o on o.id = f.order_id where f.shift_id = ${scope.shiftId} and not (o.brand_id = any(${mine}::uuid[]))) as other`
      : await tx()<{ other: boolean }[]>`select exists (select 1 from orders o where o.outlet_id = ${scope.outletId} and o.business_date = ${scope.businessDate} and not (o.brand_id = any(${mine}::uuid[])))
          or exists (select 1 from payments p join orders o on o.id = p.order_id where p.outlet_id = ${scope.outletId} and p.business_date = ${scope.businessDate} and not (o.brand_id = any(${mine}::uuid[])))
          or exists (select 1 from refunds f join orders o on o.id = f.order_id where f.outlet_id = ${scope.outletId} and f.business_date = ${scope.businessDate} and not (o.brand_id = any(${mine}::uuid[]))) as other`;
    if (r!.other) throw new AppError("permission_denied", what === "shift" ? "This drawer also holds another brand's payments" : "This business day also has another brand's orders", { remedy: `Ask someone who works for every brand at this outlet to close the ${what === "shift" ? "shift" : "business day"}.` });
  } finally {
    await tx()`select set_config('app.current_brands', ${brands}, true)`;
  }
}

export async function closeShift(principal: Principal, shiftId: string, input: { countedCashCents: number; countedCounts: Record<string, number> | null; varianceReason: string | null; blind?: boolean }) {
  // Locked, so a payment void in this shift either commits first (and is counted) or waits and finds the shift closed.
  await tx()`select id from shifts where id = ${shiftId} for update`;
  const [shift] = await db().select().from(shifts).where(eq(shifts.id, shiftId)).limit(1);
  if (!shift) throw AppError.notFound("shift", shiftId);
  if (shift.status === "closed") throw AppError.state("The shift is already closed", []);
  await assertNoOtherBrands(principal, "shift", { outletId: shift.outletId, businessDate: shift.businessDate, shiftId: shift.id });
  // The count is not capped: a close records what is in the drawer, whatever it is (the float's cap catches the typing slip).
  assertCountsMatch(input.countedCounts, input.countedCashCents, "counted cash");
  // A void still waiting for the provider would change this shift's figures after they were counted.
  const [voiding] = await tx()<{ n: number }[]>`select count(*)::int as n from payment_intents i join payments p on p.id = i.payment_id where p.shift_id = ${shiftId} and i.void_requested_at is not null and i.provider_voided_at is null`;
  if ((voiding?.n ?? 0) > 0) throw AppError.state("A card void in this shift is waiting for the terminal", [], "Wait for the terminal to confirm the void, then close the shift.");
  const report = await zReport({ outletId: shift.outletId, businessDate: shift.businessDate, stationId: shift.stationId, shiftId: shift.id }, { float: shift.floatCents, counted: input.countedCashCents });
  const [settings] = await db().select({ threshold: merchantSettings.cashVarianceThreshold, currency: merchantSettings.currency, locale: merchantSettings.locale }).from(merchantSettings).where(eq(merchantSettings.merchantId, shift.merchantId)).limit(1);
  if (!settings) throw AppError.notFound("merchant");
  const variance = report.cash.variance ?? 0;
  if (Math.abs(variance) > settings.threshold && !input.varianceReason?.trim() && input.blind)
    // The person who counted may count again: the refusal gives no figure the expected cash could be worked out from.
    throw AppError.validation(`The count is further from what the register expects than the ${formatMoney(settings.threshold, settings)} allowed without a reason`, {
      remedy: "Count again, or close with a variance reason.",
      details: { counted: input.countedCashCents, variance_threshold: settings.threshold, withheld: true },
    });
  if (Math.abs(variance) > settings.threshold && !input.varianceReason?.trim())
    throw AppError.validation(`The drawer is ${formatMoney(Math.abs(variance), settings)} ${variance < 0 ? "short" : "over"}, more than the ${formatMoney(settings.threshold, settings)} allowed without a reason`, {
      remedy: "Count again, or close with a variance reason.",
      details: { expected: report.cash.expected, counted: input.countedCashCents, variance, variance_threshold: settings.threshold },
    });
  const now = new Date();
  const [row] = await db()
    .update(shifts)
    .set({ status: "closed", closedBy: principal.type === "staff" ? principal.id : null, closedByName: "name" in principal ? principal.name : null, closedAt: now, countedCashCents: input.countedCashCents, countedCounts: input.countedCounts, expectedCashCents: report.cash.expected, varianceCents: report.cash.variance, varianceReason: input.varianceReason, summary: report })
    .where(eq(shifts.id, shiftId))
    .returning();
  return { shift: row!, report };
}

export async function closeBusinessDay(principal: Principal, outletId: string, businessDate: string) {
  // Waits for a void being requested at this outlet, and refuses while a terminal void is still to be confirmed.
  await tx()`select id from outlets where id = ${outletId} for no key update`;
  const [voiding] = await tx()<{ n: number }[]>`select count(*)::int as n from payment_intents where outlet_id = ${outletId} and void_requested_at is not null and provider_voided_at is null`;
  if ((voiding?.n ?? 0) > 0) throw AppError.state("A card void at this outlet is waiting for the terminal", [], "Wait for the terminal to confirm the void, then close the business day.");
  const { today } = await businessToday(principal.merchantId, outletId);
  await assertNoOtherBrands(principal, "day", { outletId, businessDate });
  if (businessDate > today) throw AppError.state(`Business day ${businessDate} has not started yet`, [], "Close a business day once it has started.");
  // The day's own shifts: the next day's drawer, opened before anyone closed the night, counts on its own day.
  const [openShift] = await db().select({ id: shifts.id }).from(shifts).where(and(eq(shifts.outletId, outletId), eq(shifts.status, "open"), eq(shifts.businessDate, businessDate))).limit(1);
  if (openShift) throw AppError.invariant("open_shifts", `Every shift of business day ${businessDate} must be closed before the day`, "Close the open shifts first.");
  // A day closes once, with nothing left to change it: an order still open would add its sale after the report was stored.
  const [already] = await db().select({ id: businessDayCloses.id }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, businessDate))).limit(1);
  if (already) throw AppError.state(`Business day ${businessDate} is already closed`, [], "Its Z-report was stored at the close; read it from the business day.");
  const [stillOpen] = await db().select({ n: sql<number>`count(*)::int` }).from(orders).where(and(eq(orders.outletId, outletId), eq(orders.businessDate, businessDate), sql`${orders.status} not in ('completed','cancelled')`));
  if ((stillOpen?.n ?? 0) > 0) throw AppError.invariant("open_orders", `${stillOpen!.n} order${stillOpen!.n === 1 ? " is" : "s are"} still open on business day ${businessDate}`, "Settle or cancel the open orders first.");
  const closed = await db().select().from(shifts).where(and(eq(shifts.outletId, outletId), eq(shifts.businessDate, businessDate), eq(shifts.status, "closed")));
  const float = closed.reduce((s, x) => s + x.floatCents, 0);
  const counted = closed.reduce((s, x) => s + (x.countedCashCents ?? 0), 0);
  const report = await zReport({ outletId, businessDate, cashShiftIds: closed.map((x) => x.id) }, { float, counted: closed.length ? counted : null });
  const [row] = await db()
    .insert(businessDayCloses)
    .values({ merchantId: principal.merchantId, outletId, businessDate, closedBy: principal.type === "staff" ? principal.id : null, closedByName: "name" in principal ? principal.name : null, zReport: report })
    .returning();
  return { close: row!, report };
}
