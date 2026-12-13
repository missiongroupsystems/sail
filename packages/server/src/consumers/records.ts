import { currencyExponent, EVENT_TYPE_ALIASES, type ChannelType, type OrderType, type TaxAmount, type TaxBreakdown } from "@sail/shared";
import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { cancelTransaction, db, tx, withTransaction, type RequestTx } from "../db/client.js";
import { events, merchantSettings, orders, refundLines, refunds, refundTenders, tables } from "../db/schema/index.js";
import { loadSnapshot } from "../services/orders.js";

/**
 * Read records for event consumers (docs/extensions.md, "Reading an order"): an order as the register stores it, in a
 * shape of its own that changes only by its version, so an extension never reads Sail's tables or adds amounts up.
 *
 * Each read is a short read-only transaction of its own on the request pool, as the register (`app_authenticated`)
 * with the event's merchant and every outlet and brand set, so row-level security applies: another merchant's order
 * reads as null. It never runs inside delivery's transactions and takes no lock delivery takes.
 */

/**
 * The record's version, major.minor. A minor version only adds fields; a change to or removal of a field is a new
 * major version. `test/consumer-records.test.ts` fails when the shape changes and this does not.
 */
export const ORDER_RECORD_VERSION = "1.1";

/** One modifier option chosen on a line. `group_name` and `sku` are kept from when it was sold; null on lines sold before Sail kept them. */
export type OrderRecordModifier = {
  /** The option on this line: `<group_id>:<product_id>`. */
  modifier_id: string;
  group_id: string;
  group_name: string | null;
  product_id: string;
  name: string;
  sku: string | null;
  /** Per item of the line. */
  quantity: number;
  /** Per one of `quantity`, in minor units. */
  price: number;
};

export type OrderRecordLine = {
  id: string;
  product_id: string;
  sku: string | null;
  name: string;
  quantity: number;
  /** In minor units: the item's own price, and with its modifiers (one item with its options). */
  unit_price: number;
  unit_amount: number;
  open_price: number | null;
  status: "pending" | "held" | "fired" | "voided";
  voided: boolean;
  voided_at: string | null;
  fired_at: string | null;
  seat_no: number | null;
  category_id: string | null;
  tax_class_id: string;
  modifiers: OrderRecordModifier[];
  /** The line's money as priced: base, discount (negative), net, fee, tax and total. All 0 on a voided line. */
  amounts: { base: number; discount: number; net: number; fee: number; tax: number; total: number };
  taxes: TaxBreakdown[];
  /** Free text a person typed: treat it as personal data. */
  notes: string | null;
  /** A guest's allergies flagged on the line, as allergen codes (`peanuts`, `milk`, ...). Empty: none. Since 1.1. */
  allergy_flags: string[];
};

export type OrderRecordAdjustment = {
  id: string;
  rule_key: string;
  name: string;
  kind: string;
  level: string;
  report_class: string;
  /** Negative for a discount. */
  total: number;
  tax_total: number;
  /** How it falls on each line. */
  lines: { line_id: string; amount: number; tax_amount: number }[];
};

export type OrderRecordPayment = {
  id: string;
  check_id: string;
  tender_type_id: string;
  tender: string;
  is_cash: boolean;
  /** Applied to the bill; `rounding` and `tip` are on top of it. */
  amount: number;
  rounding: number;
  tip: number;
  /** `reversed` by a void or a reopen (`reversal`); a reversed payment no longer counts. */
  status: "recorded" | "reversed";
  reversal: "void" | "reopen" | null;
  /** Free text (a terminal or a cashier's reference): treat it as personal data. */
  reference: string | null;
  created_at: string;
  reversed_at: string | null;
};

export type OrderRecordRefund = {
  id: string;
  check_id: string;
  kind: "full" | "lines" | "amount";
  /** The business day the refund counts on (it can be later than the order's). */
  business_date: string;
  created_at: string;
  totals: { base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number };
  /** Tips given back, on top of `totals.total`. */
  tip: number;
  /** Per line refunded; `quantity` is 0 on a refund by amount. */
  lines: { line_id: string; quantity: number; base: number; discount: number; fee: number; tax: number; total: number }[];
  tenders: { payment_id: string; tender: string; is_cash: boolean; amount: number; rounding: number; tip: number }[];
};

/**
 * An order as the register stores it. Amounts are integers in the currency's minor units (`currency_exponent`), times
 * are ISO 8601 in UTC, `business_date` is the order's own business day. No customer or staff names, no contact details.
 */
export type OrderRecord = {
  version: typeof ORDER_RECORD_VERSION;
  id: string;
  merchant_id: string;
  outlet_id: string;
  brand_id: string;
  order_no: string;
  /** The order's own version: two records of one order with the same `order_version` are the same state. */
  order_version: number;
  status: "open" | "fired" | "ready" | "out_for_delivery" | "completed" | "cancelled";
  channel: ChannelType;
  channel_link_id: string;
  order_type: OrderType;
  table: { id: string; name: string } | null;
  pax: number | null;
  customer_id: string | null;
  station_id: string | null;
  /** The staff member who opened it, by id. */
  opened_by_id: string | null;
  business_date: string;
  opened_at: string;
  first_fired_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  /** Reopened after it was completed, at least once (`reopen_count` times). */
  reopened: boolean;
  reopen_count: number;
  currency: string;
  currency_exponent: number;
  totals: {
    tax_mode: string;
    subtotal: number;
    discount_total: number;
    fee_total: number;
    tax_total: number;
    taxes: TaxBreakdown[];
    total: number;
    /** Applied to the bills by recorded payments (without rounding and tips). */
    paid_total: number;
    rounding_total: number;
    tip_total: number;
    /** Given back by refunds (without tips given back). */
    refunded_total: number;
    balance: number;
  };
  lines: OrderRecordLine[];
  adjustments: OrderRecordAdjustment[];
  payments: OrderRecordPayment[];
  refunds: OrderRecordRefund[];
  /** Free text a person typed: treat it as personal data. */
  notes: string | null;
};

/** What a handler's `ctx.records` reads, as the event's merchant. */
export type ConsumerRecords = {
  /** The order, or null when the merchant has no such order. Rejects with the signal's reason once it is aborted. */
  order: (orderId: string) => Promise<OrderRecord | null>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REOPENED = ["order.reopened", ...Object.entries(EVENT_TYPE_ALIASES).filter(([, now]) => now === "order.reopened").map(([old]) => old)];

/**
 * A short read-only transaction as the register at one merchant, every outlet and brand, under row-level security.
 * It rejects with the signal's reason as soon as the signal is aborted, and the read stops then too: the statement it
 * is running is cancelled and it runs no other (`cancelTransaction`), so it rolls back and its connection goes back to
 * the pool at once rather than when the read would have finished.
 */
function asMerchant<T>(merchantId: string, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  // The transaction's own application_name, so an abort cancels this read's statement and nobody else's.
  const marker = `sail-read-${randomUUID()}`;
  let ctx: RequestTx | null = null;
  let cancelled = false;
  const onAbort = () => {
    if (!ctx || cancelled) return;
    cancelled = true;
    void cancelTransaction(ctx, marker, signal.reason as Error);
  };
  const read = withTransaction(async (t) => {
    ctx = t;
    if (signal.aborted) throw signal.reason as Error;
    await t.sql`set transaction read only`;
    await t.sql`select set_config('application_name', ${marker}, true), set_config('app.current_merchant', ${merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_brands', '*', true),
      set_config('app.current_principal', '', true), set_config('app.current_principal_type', 'consumer', true), set_config('app.current_role', '', true), set_config('app.current_order', '', true)`;
    await t.sql.unsafe("set local role app_authenticated");
    signal.throwIfAborted();
    return fn();
  });
  return new Promise<T>((ok, no) => {
    const abort = () => {
      onAbort();
      no(signal.reason as Error);
    };
    signal.addEventListener("abort", abort, { once: true });
    read.then(ok, no).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readOrder(orderId: string, signal: AbortSignal): Promise<OrderRecord | null> {
  const [row] = await db().select({ merchantId: orders.merchantId, tableId: orders.tableId, openedBy: orders.openedBy }).from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!row) return null;
  // The API's own order: lines, adjustments, totals, bills and payments, exactly as `orders.get` returns them.
  const s = await loadSnapshot(orderId);
  signal.throwIfAborted();
  const [table, refundRows, settings, reopens] = await Promise.all([
    row.tableId ? db().select({ id: tables.id, name: tables.name }).from(tables).where(eq(tables.id, row.tableId)).limit(1) : Promise.resolve([]),
    // Only what the record holds: not the receipt and credit-note documents, the reason or the staff names.
    db()
      .select({ id: refunds.id, checkId: refunds.checkId, kind: refunds.kind, businessDate: refunds.businessDate, createdAt: refunds.createdAt, base: refunds.base, discount: refunds.discount, fee: refunds.fee, tax: refunds.tax, taxes: refunds.taxes, total: refunds.total, tip: refunds.tip })
      .from(refunds)
      .where(eq(refunds.orderId, orderId))
      .orderBy(asc(refunds.createdAt), asc(refunds.id)),
    db().select({ currency: merchantSettings.currency }).from(merchantSettings).limit(1),
    tx()<{ n: number }[]>`select count(*)::int as n from events where aggregate_kind = 'order' and aggregate_id = ${orderId} and type = any(${REOPENED}::text[])`,
  ]);
  const refundIds = refundRows.map((r) => r.id);
  const [rLines, rTenders] = refundIds.length
    ? await Promise.all([
        db()
          .select({ refundId: refundLines.refundId, orderLineId: refundLines.orderLineId, quantity: refundLines.quantity, base: refundLines.base, discount: refundLines.discount, fee: refundLines.fee, tax: refundLines.tax, total: refundLines.total })
          .from(refundLines)
          .where(inArray(refundLines.refundId, refundIds)),
        db()
          .select({ refundId: refundTenders.refundId, paymentId: refundTenders.paymentId, tenderName: refundTenders.tenderName, isCash: refundTenders.isCash, amount: refundTenders.amount, roundingCents: refundTenders.roundingCents, tipCents: refundTenders.tipCents })
          .from(refundTenders)
          .where(inArray(refundTenders.refundId, refundIds)),
      ])
    : [[], []];
  const lineOrder = new Map(s.lines.map((l, i) => [l.id, i]));
  const currency = settings[0]?.currency ?? "";
  const reopenCount = reopens[0]?.n ?? 0;
  return {
    version: ORDER_RECORD_VERSION,
    id: s.id,
    merchant_id: row.merchantId,
    outlet_id: s.outlet_id,
    brand_id: s.brand_id,
    order_no: s.order_no,
    order_version: s.version,
    status: s.status as OrderRecord["status"],
    channel: s.channel,
    channel_link_id: s.channel_link_id,
    order_type: s.order_type,
    table: table[0] ? { id: table[0].id, name: table[0].name } : null,
    pax: s.pax,
    customer_id: s.customer_id,
    station_id: s.station_id,
    opened_by_id: row.openedBy,
    business_date: s.business_date,
    opened_at: s.opened_at,
    first_fired_at: s.first_fired_at,
    completed_at: s.completed_at,
    cancelled_at: s.cancelled_at,
    reopened: reopenCount > 0,
    reopen_count: reopenCount,
    currency,
    currency_exponent: currency ? currencyExponent(currency) : 2,
    totals: {
      tax_mode: s.totals.tax_mode,
      subtotal: s.totals.subtotal,
      discount_total: s.totals.discount_total,
      fee_total: s.totals.fee_total,
      tax_total: s.totals.tax_total,
      taxes: s.totals.taxes,
      total: s.totals.total,
      paid_total: s.paid_total,
      rounding_total: s.checks.reduce((n, c) => n + c.rounding_total, 0),
      tip_total: s.checks.reduce((n, c) => n + c.tip_total, 0),
      refunded_total: s.refunded_total,
      balance: s.balance,
    },
    lines: s.lines.map((l) => ({
      id: l.id,
      product_id: l.product_id,
      sku: l.sku,
      name: l.name,
      quantity: l.quantity,
      unit_price: l.unit_price,
      unit_amount: l.unit_amount,
      open_price: l.open_price,
      status: l.status as OrderRecordLine["status"],
      voided: l.status === "voided",
      voided_at: l.voided_at,
      fired_at: l.fired_at,
      seat_no: l.seat_no,
      category_id: l.category_id,
      tax_class_id: l.tax_class_id,
      modifiers: l.modifiers.map((m) => ({ modifier_id: m.modifier_id, group_id: m.group_id, group_name: m.group_name ?? null, product_id: m.product_id, name: m.name, sku: m.sku ?? null, quantity: m.quantity, price: m.price })),
      amounts: { ...l.amounts },
      taxes: l.taxes,
      notes: l.notes,
      allergy_flags: l.allergy_flags,
    })),
    adjustments: s.adjustments.map((a) => ({ id: a.id, rule_key: a.rule_key, name: a.name, kind: a.kind, level: a.level, report_class: a.report_class, total: a.total, tax_total: a.tax_total, lines: a.lines })),
    // Oldest first across the bills (they are listed bill by bill): by created_at, then id. ISO strings in UTC sort as times.
    payments: s.checks
      .flatMap((c) =>
        c.payments.map((p) => ({ id: p.id, check_id: c.id, tender_type_id: p.tender_type_id, tender: p.tender, is_cash: p.is_cash, amount: p.amount, rounding: p.rounding_cents, tip: p.tip_cents, status: p.status as OrderRecordPayment["status"], reversal: p.reversal, reference: p.reference, created_at: p.created_at, reversed_at: p.reversed_at })),
      )
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    refunds: refundRows.map((r) => ({
      id: r.id,
      check_id: r.checkId,
      kind: r.kind,
      business_date: r.businessDate,
      created_at: r.createdAt.toISOString(),
      totals: { base: r.base, discount: r.discount, fee: r.fee, tax: r.tax, taxes: r.taxes, total: r.total },
      tip: r.tip,
      lines: rLines
        .filter((x) => x.refundId === r.id)
        .sort((a, b) => (lineOrder.get(a.orderLineId) ?? 0) - (lineOrder.get(b.orderLineId) ?? 0))
        .map((x) => ({ line_id: x.orderLineId, quantity: x.quantity, base: x.base, discount: x.discount, fee: x.fee, tax: x.tax, total: x.total })),
      tenders: rTenders.filter((x) => x.refundId === r.id).map((x) => ({ payment_id: x.paymentId, tender: x.tenderName, is_cash: x.isCash, amount: x.amount, rounding: x.roundingCents, tip: x.tipCents })),
    })),
    notes: s.notes,
  };
}

/** The records a handler reads for one event's merchant, bound to the call's abort signal. */
export function consumerRecords(merchantId: string, signal: AbortSignal): ConsumerRecords {
  return {
    order: (orderId) => {
      if (signal.aborted) return Promise.reject(signal.reason as Error);
      if (typeof orderId !== "string" || !UUID.test(orderId)) return Promise.resolve(null);
      return asMerchant(merchantId, signal, () => readOrder(orderId, signal));
    },
  };
}
