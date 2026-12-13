import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { adminLockKey, createConsumerRunner, replayLockKey } from "../src/consumers/delivery.js";
import { consumerRecords } from "../src/consumers/records.js";
import { ORDER_RECORD_VERSION, registerEventConsumer, type ConsumerEvent, type OrderRecord } from "../src/public.js";
import { api, freshDb, pinBusinessDay, pinBusinessDayForSuite, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * `ctx.records.order(id)` on a real Postgres: a handler reads an order as the register stores it, and its money agrees
 * to the cent with the API's order and the receipt, through a modifier with a price, a voided line, a discount, a split
 * payment with a tip, a reopen and a partial refund; a cancelled order; nothing of another merchant; the shape is
 * pinned to its version; and the read neither waits for nor holds what delivery locks.
 */
let db: TestDb;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const ids = { burger: randomUUID(), soda: randomUUID(), fries: randomUUID(), cheese: randomUUID(), plain: randomUUID(), group: randomUUID(), menu: randomUUID(), link: randomUUID(), cash: randomUUID(), card: randomUUID(), fish: randomUUID(), area: randomUUID(), table: randomUUID(), station: randomUUID(), customer: randomUUID() };
/** A cashier signed in on a paired till, so the orders it opens carry a station. */
let tillCashier: string;
const FIXTURE = join(import.meta.dirname, "fixtures/order-record/shape.json");

type Snap = { id: string; status: string; totals: Record<string, unknown>; paid_total: number; refunded_total: number; balance: number; lines: { id: string; product_id: string }[]; checks: { id: string; balance: number }[] };
type Read = { event: ConsumerEvent; record: OrderRecord | null; other: OrderRecord | null };

async function must<T = unknown>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
  const t = A.admin.token;
  await must(t, "PATCH", "/v1/merchant/settings", { tips_enabled: true });
  await must(t, "POST", "/v1/products", { id: ids.cheese, name: "Extra cheese", price: 150, sku: "MOD-CHEESE", kind: "component" });
  await must(t, "POST", "/v1/products", { id: ids.plain, name: "No onion", price: 0, kind: "component" });
  await must(t, "POST", "/v1/modifier-groups", { id: ids.group, name: "Extras", min_select: 0, max_select: 2, options: [{ product_id: ids.cheese }, { product_id: ids.plain }] });
  await must(t, "POST", "/v1/products", { id: ids.burger, name: "Burger", price: 1650, sku: "100001", modifier_group_ids: [ids.group] });
  await must(t, "POST", "/v1/products", { id: ids.soda, name: "Soda", price: 350, sku: "100002" });
  await must(t, "POST", "/v1/products", { id: ids.fries, name: "Fries", price: 500 });
  await must(t, "POST", "/v1/products", { id: ids.fish, name: "Market fish", price: 0, open_price: true });
  // A product created without a SKU gets one; cleared, it has none, and the record carries that as null.
  for (const id of [ids.plain, ids.fries]) await must(t, "PATCH", `/v1/products/${id}`, { sku: null });
  await must(t, "POST", "/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.burger }, { product_id: ids.soda }, { product_id: ids.fries }, { product_id: ids.fish }] }] });
  await must(t, "POST", "/v1/channel-links", { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must(t, "POST", "/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  await must(t, "POST", "/v1/tender-types", { id: ids.card, name: "Card" });
  await must(t, "POST", "/v1/pricing-rules", { rule_key: "promo:ten", body: { kind: "discount", name: "Ten off", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, priority: 30, application: "auto", report_class: "promo" }, effective_from: "2020-01-01T00:00:00Z" });
  await must(t, "POST", "/v1/areas", { id: ids.area, outlet_id: A.outletId, name: "Main" });
  await must(t, "POST", "/v1/tables", { id: ids.table, outlet_id: A.outletId, area_id: ids.area, name: "T7" });
  await must(A.manager.token, "PUT", "/v1/customers", { id: ids.customer, name: "Lim", mobile: "+6500004567" });
  await must(t, "POST", "/v1/stations", { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Till" });
  const code = await must<{ data: { code: string } }>(t, "POST", `/v1/stations/${ids.station}/pairing-code`, {});
  const till = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
  tillCashier = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: till, body: { pin: "333333" } })).body.data.session_token;
});
afterAll(async () => {
  await db.drop();
});

const cleanups: (() => void)[] = [];
afterEach(async () => {
  cleanups.splice(0).forEach((f) => f());
  await db.sql`delete from event_consumer_merchants`;
});

let n = 0;
/** A consumer that reads the order of every event it gets, and `other` (another merchant's order) as well. */
async function reader(types: string[], other?: string): Promise<{ name: string; reads: Read[]; drain: () => Promise<void> }> {
  const name = `ext.records${++n}`;
  const reads: Read[] = [];
  cleanups.push(registerEventConsumer({ name, types, handle: async (event, ctx) => void reads.push({ event, record: await ctx.records.order(event.aggregate.id), other: other ? await ctx.records.order(other) : null }) }));
  await must(A.admin.token, "POST", `/v1/event-consumers/${name}/enable`, {});
  return {
    name,
    reads,
    drain: async () => {
      const r = createConsumerRunner([name]);
      await r.drain();
      await r.stop();
    },
  };
}

async function openOrder(token = A.cashier.token) {
  return (await must<{ data: Snap }>(token, "POST", "/v1/orders", { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "T", outlet_id: A.outletId, brand_id: A.brandId })).data;
}
/** Pays the order's one bill in two tenders: some cash, the rest by card with a tip. */
async function payInTwo(orderId: string, tip: number, reference: string | null = null) {
  const snap = (await must<{ data: Snap }>(A.cashier.token, "GET", `/v1/orders/${orderId}`)).data;
  const check = snap.checks[0]!;
  await must(A.manager.token, "POST", `/v1/checks/${check.id}/payments`, { payment_id: randomUUID(), tender_type_id: ids.cash, amount: 1000 });
  return (await must<{ data: Snap }>(A.manager.token, "POST", `/v1/checks/${check.id}/payments`, { payment_id: randomUUID(), tender_type_id: ids.card, amount: check.balance - 1000, tip_cents: tip, ...(reference ? { reference } : {}) })).data;
}
const apiOrder = async (id: string) => (await must<{ data: Snap }>(A.manager.token, "GET", `/v1/orders/${id}`)).data;
async function receipt(checkId: string) {
  const sent = await must<{ data: { token: string } }>(A.cashier.token, "POST", `/v1/checks/${checkId}/receipt/send`, { channel: "link" });
  return (await must<{ data: { document: { totals: { subtotal: number; discount_total: number; fee_total: number; tax_total: number; total: number }; payments: { tender: string; amount: number; tip?: number; rounding_cents?: number }[] } } }>("", "GET", `/v1/receipts/${sent.data.token}`)).data.document;
}

/** The record's shape: every path with the JSON types seen there across the records (null included). */
function shapeOf(records: unknown[]): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  const walk = (v: unknown, path: string) => {
    const t = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    (out[path] ??= new Set()).add(t);
    if (Array.isArray(v)) for (const x of v) walk(x, `${path}[]`);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  for (const r of records) walk(r, "");
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, [...out[k]!].sort()]));
}

let full: OrderRecord;
let cancelled: OrderRecord;

describe("a handler reads an order", () => {
  // The first case reopens its order (only on its own business day) and refunds it in the drawer opened here, and reads
  // the refund back on the order's day: the day must not turn at the cutoff from the drawer's opening to that read. Only
  // this block is pinned: the aborted-read and lock cases below time themselves by Date and run on the real clock.
  pinBusinessDayForSuite();
  beforeAll(async () => {
    // The outlet's drawer, which the file's cash payments go into; opened on the pinned day.
    await must(A.admin.token, "POST", "/v1/shifts", { outlet_id: A.outletId, station_id: null, float_cents: 10_000 });
  });
  it("a completed order, then reopened, completed again and partly refunded: its lines, modifiers, money, payments and refunds as stored", async () => {
    const other = await (async () => {
      const t = B.admin.token;
      const p = randomUUID();
      const menu = randomUUID();
      await must(t, "POST", "/v1/products", { id: p, name: "Tea", price: 300 });
      await must(t, "POST", "/v1/menus", { id: menu, brand_id: B.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: p }] }] });
      await must(t, "POST", "/v1/channel-links", { id: randomUUID(), channel: "pos", outlet_id: B.outletId, brand_id: B.brandId, menu_id: menu });
      const o = (await must<{ data: Snap }>(B.cashier.token, "POST", "/v1/orders", { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "B", outlet_id: B.outletId, brand_id: B.brandId })).data;
      await must(B.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: p, quantity: 1 }] });
      return o.id;
    })();
    const c = await reader(["order.completed"], other);
    // A dine-in order on a table, opened on the till for a customer, with a note, a line note and an open-price line.
    const o = (await must<{ data: Snap }>(tillCashier, "POST", "/v1/orders", { order_id: randomUUID(), order_type: "dine_in", table_id: ids.table, pax: 2, customer_id: ids.customer, notes: "Window seat", brand_id: A.brandId })).data;
    const [burger, soda, fries, fish] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, {
      lines: [
        { line_id: burger, product_id: ids.burger, quantity: 2, modifiers: [{ group_id: ids.group, product_id: ids.cheese }, { group_id: ids.group, product_id: ids.plain }], notes: "Well done" },
        { line_id: soda, product_id: ids.soda, quantity: 1 },
        { line_id: fries, product_id: ids.fries, quantity: 1 },
      ],
    });
    await must(A.manager.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: fish, product_id: ids.fish, quantity: 1, open_price: 2400 }] });
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/fire`, {});
    await must(A.manager.token, "POST", `/v1/orders/${o.id}/lines/${fries}/void`, { reason_text: "Not wanted" });
    expect((await payInTwo(o.id, 300)).status).toBe("completed");
    await c.drain();
    expect(c.reads).toHaveLength(1);
    const first = c.reads[0]!.record!;
    expect(first).toMatchObject({ version: ORDER_RECORD_VERSION, id: o.id, status: "completed", reopened: false, reopen_count: 0, refunds: [] });
    expect(c.reads[0]!.other).toBeNull(); // another merchant's order, by its id: nothing

    await must(A.manager.token, "POST", `/v1/orders/${o.id}/reopen`, { reason: "Wrong tender" });
    expect((await payInTwo(o.id, 250, "AUTH 123456")).status).toBe("completed");
    const checkId = (await apiOrder(o.id)).checks[0]!.id;
    await must(A.manager.token, "POST", `/v1/checks/${checkId}/refunds`, { refund_id: randomUUID(), request: { kind: "lines", lines: [{ line_id: soda, quantity: 1 }] }, reason: "Flat", print: false });
    await c.drain();
    expect(c.reads).toHaveLength(2);
    const r = c.reads[1]!.record!;
    full = r;
    const snap = await apiOrder(o.id);

    expect(r).toMatchObject({ version: "1.1", id: o.id, merchant_id: A.merchantId, outlet_id: A.outletId, brand_id: A.brandId, status: "completed", channel: "pos", order_type: "dine_in", table: { id: ids.table, name: "T7" }, pax: 2, customer_id: ids.customer, station_id: ids.station, notes: "Window seat", reopened: true, reopen_count: 1, currency: "SGD", currency_exponent: 2, cancelled_at: null });
    expect(r.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.completed_at).toBe(new Date(r.completed_at!).toISOString());
    expect(r.opened_at).toBe(new Date(r.opened_at).toISOString());
    // Lines: the modifier with its group and SKU as sold, the voided line flagged with no money.
    const [b, s, f, fishLine] = r.lines;
    expect(b).toMatchObject({ id: burger, product_id: ids.burger, sku: "100001", name: "Burger", quantity: 2, unit_price: 1650, unit_amount: 1800, open_price: null, voided: false, status: "fired", notes: "Well done" });
    expect(fishLine).toMatchObject({ id: fish, product_id: ids.fish, open_price: 2400, unit_price: 2400, notes: null });
    expect(b!.modifiers).toEqual([
      { modifier_id: `${ids.group}:${ids.cheese}`, group_id: ids.group, group_name: "Extras", product_id: ids.cheese, name: "Extra cheese", sku: "MOD-CHEESE", quantity: 1, price: 150 },
      { modifier_id: `${ids.group}:${ids.plain}`, group_id: ids.group, group_name: "Extras", product_id: ids.plain, name: "No onion", sku: null, quantity: 1, price: 0 },
    ]);
    expect(s).toMatchObject({ id: soda, sku: "100002", quantity: 1, voided: false });
    expect(f).toMatchObject({ id: fries, sku: null, voided: true, status: "voided" });
    expect(f!.voided_at).not.toBeNull();
    expect(f!.amounts.total).toBe(0);
    // The discount, on the order and per line.
    expect(r.adjustments).toEqual([expect.objectContaining({ rule_key: "promo:ten", kind: "discount", report_class: "promo" })]);
    expect(r.adjustments[0]!.total).toBeLessThan(0);
    expect(r.totals.discount_total).toBe(r.adjustments[0]!.total);
    // Money agrees with the API's order to the cent.
    const { tax_rounding: _rounding, ...apiTotals } = snap.totals;
    expect(r.totals).toEqual({ ...apiTotals, paid_total: snap.paid_total, rounding_total: 0, tip_total: 250, refunded_total: snap.refunded_total, balance: snap.balance });
    // Payments: the reopen's two reversed, then the two recorded, split with a tip.
    expect(r.payments.map((p) => [p.tender, p.status, p.reversal, p.tip, p.reference])).toEqual([
      ["Cash", "reversed", "reopen", 0, null],
      ["Card", "reversed", "reopen", 300, null],
      ["Cash", "recorded", null, 0, null],
      ["Card", "recorded", null, 250, "AUTH 123456"],
    ]);
    const recorded = r.payments.filter((p) => p.status === "recorded");
    expect(recorded.reduce((n, p) => n + p.amount, 0)).toBe(r.totals.total);
    // And with the receipt.
    const doc = await receipt(checkId);
    expect(doc.totals).toMatchObject({ subtotal: r.totals.subtotal, discount_total: r.totals.discount_total, fee_total: r.totals.fee_total, tax_total: r.totals.tax_total, total: r.totals.total });
    expect(doc.payments.map((p) => [p.tender, p.amount, p.tip ?? 0])).toEqual(recorded.map((p) => [p.tender, p.amount, p.tip]));
    // The partial refund, as stored.
    const refunds = (await must<{ data: { id: string; totals: { total: number } }[] }>(A.manager.token, "GET", `/v1/orders/${o.id}/refunds`)).data;
    expect(r.refunds).toHaveLength(1);
    expect(r.refunds[0]).toMatchObject({ id: refunds[0]!.id, check_id: checkId, kind: "lines", tip: 0, business_date: r.business_date });
    expect(r.refunds[0]!.totals.total).toBe(refunds[0]!.totals.total);
    expect(r.refunds[0]!.lines).toEqual([expect.objectContaining({ line_id: soda, quantity: 1, total: s!.amounts.total })]);
    expect(r.refunds[0]!.tenders.reduce((n, t) => n + t.amount, 0)).toBe(r.refunds[0]!.totals.total);
    expect(r.totals.refunded_total).toBe(r.refunds[0]!.totals.total);
    // No names of staff or customers anywhere in it.
    const text = JSON.stringify(r);
    for (const name of ["Cal Cashier", "Mia Manager", "Ada Admin", "\"Lim\"", "+6500004567", "opened_by\"", "customer_ref", "added_by", "recorded_by", "applied_by"]) expect(text).not.toContain(name);
  });

  it("a cancelled order", async () => {
    const c = await reader(["order.cancelled"]);
    const o = await openOrder();
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: ids.soda, quantity: 3 }] });
    await must(A.manager.token, "POST", `/v1/orders/${o.id}/cancel`, { reason: "Walked out" });
    await c.drain();
    const r = c.reads[0]!.record!;
    cancelled = r;
    expect(r).toMatchObject({ id: o.id, status: "cancelled", completed_at: null, reopened: false, payments: [], refunds: [] });
    expect(r.cancelled_at).toBe(new Date(r.cancelled_at!).toISOString());
    const { tax_rounding: _rounding, ...apiTotals } = (await apiOrder(o.id)).totals;
    expect(r.totals).toMatchObject({ ...apiTotals, paid_total: 0, refunded_total: 0 });
  });

  it("nothing for an order of another merchant, an order that does not exist, or an id that is not one", async () => {
    const o = await openOrder();
    const records = consumerRecords(B.merchantId, new AbortController().signal);
    expect(await records.order(o.id)).toBeNull();
    expect(await records.order(randomUUID())).toBeNull();
    expect(await records.order("not-an-id")).toBeNull();
    expect(await consumerRecords(A.merchantId, new AbortController().signal).order(o.id)).toMatchObject({ id: o.id, status: "open" });
  });

  it("an aborted signal: the read is refused, and one aborted while it runs rejects with the signal's reason", async () => {
    const o = await openOrder();
    const gone = new AbortController();
    gone.abort(new Error("time limit passed"));
    await expect(consumerRecords(A.merchantId, gone.signal).order(o.id)).rejects.toThrow("time limit passed");
    const late = new AbortController();
    const read = consumerRecords(A.merchantId, late.signal).order(o.id);
    late.abort(new Error("lease lost"));
    await expect(read).rejects.toThrow("lease lost");
  });
});

/** An order of two lines, fired and paid in two (cash, then card with no tip): completed. */
async function completedOrder() {
  const o = await openOrder();
  await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: ids.burger, quantity: 1 }, { line_id: randomUUID(), product_id: ids.soda, quantity: 1 }] });
  await must(A.cashier.token, "POST", `/v1/orders/${o.id}/fire`, {});
  expect((await payInTwo(o.id, 0)).status).toBe("completed");
  return o.id;
}
/** Voids the order's recorded card payment, then pays what it owes again by card: completed again. */
async function voidCardAndRepay(orderId: string) {
  const card = (await must<{ data: { checks: { id: string; payments: { id: string; tender: string; status: string }[] }[] } }>(A.manager.token, "GET", `/v1/orders/${orderId}`)).data.checks[0]!.payments.find((p) => p.tender === "Card" && p.status === "recorded")!;
  const voided = await must<{ data: Snap; events: { type: string }[] }>(A.manager.token, "POST", `/v1/payments/${card.id}/void`, { reason: "Wrong card" });
  expect(voided.data.status).not.toBe("completed");
  const check = (await apiOrder(orderId)).checks[0]!;
  expect((await must<{ data: Snap }>(A.manager.token, "POST", `/v1/checks/${check.id}/payments`, { payment_id: randomUUID(), tender_type_id: ids.card, amount: check.balance })).data.status).toBe("completed");
  return voided.events.map((e) => e.type);
}
const reopenedEvents = async (orderId: string) => db.sql<{ operation_id: string }[]>`select operation_id from events where aggregate_id = ${orderId} and type = 'order.reopened' order by seq`;

describe("reopened: by the reopen route or by a void that takes a completed order back to open", () => {
  it("a completed order whose card payment is voided, paid again and completed again reads reopened on both order.completed events", async () => {
    const c = await reader(["order.completed"]);
    const id = await completedOrder();
    expect(await voidCardAndRepay(id)).toEqual(["payment.voided", "order.reopened"]);
    await c.drain();
    expect(c.reads.map((x) => [x.event.type, x.record?.reopened, x.record?.reopen_count])).toEqual([
      ["order.completed", true, 1],
      ["order.completed", true, 1],
    ]);
    // The event log says so for every reader, not only this record.
    expect((await reopenedEvents(id)).map((e) => e.operation_id)).toEqual(["payments.void"]);
  });

  it("the reopen route, and then a void after it: counted once each", async () => {
    // The order is reopened (only on its own business day, reopen_same_business_day): the case must not straddle the cutoff.
    pinBusinessDay();
    const c = await reader(["order.completed"]);
    const id = await completedOrder();
    await must(A.manager.token, "POST", `/v1/orders/${id}/reopen`, { reason: "Wrong tender" });
    expect((await payInTwo(id, 0)).status).toBe("completed");
    await voidCardAndRepay(id);
    await c.drain();
    expect(c.reads.map((x) => [x.record?.reopened, x.record?.reopen_count])).toEqual([
      [true, 2],
      [true, 2],
      [true, 2],
    ]);
    expect((await reopenedEvents(id)).map((e) => e.operation_id)).toEqual(["orders.reopen", "payments.void"]);
  });

  it("a void on an order that is not completed does not reopen it, and an order never reopened reads false", async () => {
    const o = await openOrder();
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: ids.burger, quantity: 1 }] });
    const check = (await apiOrder(o.id)).checks[0]!;
    const part = randomUUID();
    await must(A.manager.token, "POST", `/v1/checks/${check.id}/payments`, { payment_id: part, tender_type_id: ids.card, amount: 500 });
    const voided = await must<{ events: { type: string }[] }>(A.manager.token, "POST", `/v1/payments/${part}/void`, { reason: "Wrong card" });
    expect(voided.events.map((e) => e.type)).toEqual(["payment.voided"]);
    expect(await reopenedEvents(o.id)).toHaveLength(0);
    expect(await consumerRecords(A.merchantId, new AbortController().signal).order(o.id)).toMatchObject({ reopened: false, reopen_count: 0 });
    const never = await completedOrder();
    expect(await consumerRecords(A.merchantId, new AbortController().signal).order(never)).toMatchObject({ status: "completed", reopened: false, reopen_count: 0 });
  });
});

describe("payments and refunds, oldest first", () => {
  it("a split order whose second bill is paid first lists that bill's payment first", async () => {
    const o = await openOrder();
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: ids.burger, quantity: 1 }, { line_id: randomUUID(), product_id: ids.soda, quantity: 1 }] });
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/checks/split-even`, { n: 2 });
    const [one, two] = (await apiOrder(o.id)).checks;
    const second = randomUUID();
    const first = randomUUID();
    await must(A.manager.token, "POST", `/v1/checks/${two!.id}/payments`, { payment_id: second, tender_type_id: ids.card, amount: two!.balance });
    await must(A.manager.token, "POST", `/v1/checks/${one!.id}/payments`, { payment_id: first, tender_type_id: ids.cash, amount: one!.balance });
    const r = (await consumerRecords(A.merchantId, new AbortController().signal).order(o.id))!;
    expect(r.payments.map((p) => [p.id, p.check_id])).toEqual([
      [second, two!.id],
      [first, one!.id],
    ]);
    const sorted = [...r.payments].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    expect(r.payments).toEqual(sorted);
  });
});

describe("an aborted read", () => {
  it("cancels its running statement and frees its connection", async () => {
    const o = await openOrder();
    await db.sql.begin(async (t) => {
      // Holds the orders table, so the read waits on its first statement (for DB_LOCK_TIMEOUT_MS, 5 s, if nothing ends it).
      await t`lock table orders in access exclusive mode`;
      const ac = new AbortController();
      const read = consumerRecords(A.merchantId, ac.signal).order(o.id);
      read.catch(() => {});
      const waiting = async () => (await db.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'active' and wait_event_type = 'Lock' and pid <> pg_backend_pid()`)[0]!.n;
      for (let i = 0; i < 100 && (await waiting()) === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(await waiting()).toBe(1);
      ac.abort(new Error("lease lost"));
      await expect(read).rejects.toThrow("lease lost");
      const started = Date.now();
      while ((await waiting()) > 0 && Date.now() - started < 1_000) await new Promise((r) => setTimeout(r, 20));
      expect(await waiting(), "the aborted read's statement is still running").toBe(0);
    });
    // The pool still reads: the connection went back clean.
    expect(await consumerRecords(A.merchantId, new AbortController().signal).order(o.id)).toMatchObject({ id: o.id });
  });
});

describe("the record's shape", () => {
  it("is the one recorded for its version: a change to the shape needs a new version (and a new fixture)", () => {
    expect(full && cancelled, "the tests above ran").toBeTruthy();
    if (process.env.SAIL_WRITE_RECORD_FIXTURE === "1") writeFileSync(FIXTURE, `${JSON.stringify({ version: ORDER_RECORD_VERSION, shape: shapeOf([full, cancelled]) }, null, 2)}\n`);
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { version: string; shape: Record<string, string[]> };
    const shape = shapeOf([full, cancelled]);
    expect(fixture.version, `ORDER_RECORD_VERSION is ${ORDER_RECORD_VERSION}: write ${FIXTURE} for it`).toBe(ORDER_RECORD_VERSION);
    expect(shape, `the record's shape changed: bump ORDER_RECORD_VERSION (a minor for an added field, a major for a change or removal) and rewrite ${FIXTURE}`).toEqual(fixture.shape);
  });

  it("pins every field, those null in most orders as well: renaming or retyping one fails it", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { shape: Record<string, string[]> };
    for (const path of ["table", "table.id", "table.name", "customer_id", "station_id", "notes", "lines[].notes", "lines[].open_price", "payments[].reference"]) expect(fixture.shape[path], path).toContain(path === "table" ? "object" : path.endsWith("open_price") ? "number" : "string");
    const retyped = { ...full, table: { ...full.table!, name: 7 } };
    const renamed = { ...full, table: { id: full.table!.id, label: full.table!.name } };
    expect(shapeOf([retyped, cancelled])).not.toEqual(fixture.shape);
    expect(shapeOf([renamed, cancelled])).not.toEqual(fixture.shape);
  });
});

describe("reading never touches delivery's locks", () => {
  it("reads while delivery's Admin lock, replay lock, enable row and cursors are all held elsewhere, and holds no lock of its own after", async () => {
    const c = await reader(["order.fired"]);
    const o = await openOrder();
    await db.sql.begin(async (t) => {
      // Everything delivery locks for this consumer at this merchant, held by an Admin-like session.
      await t`select pg_advisory_xact_lock(hashtextextended(${adminLockKey(c.name, A.merchantId)}, 0)), pg_advisory_xact_lock(hashtextextended(${replayLockKey(c.name, A.merchantId)}, 0))`;
      await t`select 1 from event_consumer_merchants where consumer = ${c.name} for update`;
      await t`select 1 from event_consumer_cursors where consumer = ${c.name} for update`;
      const started = Date.now();
      const r = await consumerRecords(A.merchantId, AbortSignal.timeout(5_000)).order(o.id);
      expect(r?.id).toBe(o.id);
      expect(Date.now() - started).toBeLessThan(5_000);
      // Nobody waits for a lock, and no session but this one holds an advisory lock.
      expect(await db.sql`select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and not l.granted`).toHaveLength(0);
      const [me] = await t<{ pid: number }[]>`select pg_backend_pid() as pid`;
      expect(await db.sql`select 1 from pg_locks where locktype = 'advisory' and pid <> ${me!.pid} and database = (select oid from pg_database where datname = current_database())`).toHaveLength(0);
    });
    // In a handler too: the read runs while delivery holds the stream's lease, and nothing waits for a lock.
    const seen: { waiting: number }[] = [];
    const name = `ext.records${++n}`;
    cleanups.push(
      registerEventConsumer({
        name,
        types: ["line.added"],
        handle: async (event, ctx) => {
          expect((await ctx.records.order(event.aggregate.id))?.lines).toHaveLength(1);
          const [w] = await db.sql<{ n: number }[]>`select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and not l.granted`;
          seen.push({ waiting: w!.n });
        },
      }),
    );
    await must(A.admin.token, "POST", `/v1/event-consumers/${name}/enable`, {});
    await must(A.cashier.token, "POST", `/v1/orders/${o.id}/lines`, { lines: [{ line_id: randomUUID(), product_id: ids.soda, quantity: 1 }] });
    const r = createConsumerRunner([name]);
    await r.drain();
    await r.stop();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.waiting).toBe(0);
  });
});
