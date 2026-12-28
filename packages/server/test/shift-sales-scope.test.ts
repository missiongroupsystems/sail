import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { zReport, type ZReport } from "../src/services/shifts.js";
import { advancePinnedClock, api, freshDb, pinBusinessDayForSuite, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * One shift's report covers that shift's sales, not the whole day's: an order belongs to the shift that took its last
 * payment, as it belongs to the station that did. Two shifts in a row on one day split the day's sales between them,
 * and each one's reconciliation adds up.
 */
let db: TestDb;
let call: ReturnType<typeof api>["call"];
let m: SeededMerchant;
const ids = { burger: randomUUID(), soda: randomUUID(), menu: randomUUID(), link: randomUUID(), cash: randomUUID(), card: randomUUID() };
type Snap = { id: string; status: string; business_date: string; checks: { id: string; balance: number }[] };

pinBusinessDayForSuite();

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  m = await seedMerchant(db.sql, "Diner", { preset: "us", timeZone: "America/New_York", currency: "USD", locale: "en-US" });
  const must = async (method: string, path: string, body: unknown) => {
    const r = await call(method, path, { token: m.admin.token, body });
    if (r.status >= 300) throw new Error(`${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  };
  await must("POST", "/v1/products", { id: ids.burger, name: "Burger", price: 1650 });
  await must("POST", "/v1/products", { id: ids.soda, name: "Soda", price: 350 });
  await must("POST", "/v1/menus", { id: ids.menu, brand_id: m.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.burger }, { product_id: ids.soda }] }] });
  await must("POST", "/v1/channel-links", { id: ids.link, channel: "pos", outlet_id: m.outletId, brand_id: m.brandId, menu_id: ids.menu });
  await must("POST", "/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  await must("POST", "/v1/tender-types", { id: ids.card, name: "Card", is_terminal: true });
});
afterAll(async () => db.drop());

async function order(lines: { product: "burger" | "soda"; quantity: number }[]): Promise<Snap> {
  const o = await call<{ data: Snap }>("POST", "/v1/orders", { token: m.cashier.token, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "T", outlet_id: m.outletId, brand_id: m.brandId } });
  const r = await call<{ data: Snap }>("POST", `/v1/orders/${o.body.data.id}/lines`, { token: m.cashier.token, body: { lines: lines.map((l) => ({ line_id: randomUUID(), product_id: ids[l.product], quantity: l.quantity })) } });
  await call("POST", `/v1/orders/${o.body.data.id}/fire`, { token: m.cashier.token, body: {} });
  return r.body.data;
}
async function pay(o: Snap, tender: "cash" | "card", amount?: number) {
  advancePinnedClock(5);
  const check = (await db.sql<{ id: string; balance: number }[]>`select id, total - paid_total as balance from checks where order_id = ${o.id}`)[0]!;
  const r = await call<{ data: Snap }>("POST", `/v1/checks/${check.id}/payments`, { token: m.cashier.token, body: { payment_id: randomUUID(), tender_type_id: ids[tender], amount: amount ?? Number(check.balance) } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
const openShift = async () => {
  const r = await call<{ data: { id: string; business_date: string } }>("POST", "/v1/shifts", { token: m.manager.token, body: { outlet_id: m.outletId, station_id: null, float_cents: 0 } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
};
const report = (scope: Parameters<typeof zReport>[0]) => withTransaction(() => zReport(scope));
const totals = (o: Snap) => db.sql<{ total: number }[]>`select total from orders where id = ${o.id}`.then((r) => Number(r[0]!.total));
/** tenders = completed sales + held on open orders + paid for other orders − paid elsewhere + beyond order totals. */
const addsUp = (z: ZReport) => {
  const r = z.reconciliation;
  expect(r.tenders).toBe(z.tenders.reduce((s, t) => s + t.amount, 0));
  expect(r.sales_total + r.held_on_open_orders + r.paid_for_other_orders - r.paid_elsewhere + r.beyond_order_totals).toBe(r.tenders);
  expect(r.beyond_order_totals).toBe(0);
};

describe("a shift's report covers that shift's sales", () => {
  it("two shifts on one day split the day's sales; an order paid in both belongs to the shift of its last payment", async () => {
    // Shift 1: A paid in full in cash; C (burger and soda) paid 10.00 by card, the rest left for later.
    const s1 = await openShift();
    const a = await order([{ product: "burger", quantity: 1 }]);
    await pay(a, "cash");
    const c = await order([{ product: "burger", quantity: 1 }, { product: "soda", quantity: 1 }]);
    await pay(c, "card", 1000);
    const s1Report = await report({ outletId: m.outletId, businessDate: s1.business_date, shiftId: s1.id });
    const closed = await call("POST", `/v1/shifts/${s1.id}/close`, { token: m.manager.token, body: { counted_cash_cents: s1Report.cash.expected } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);

    // Shift 2: B paid in full by card; C's rest in cash (C completes here); 5.00 of A given back in cash; D still open, unpaid.
    const s2 = await openShift();
    expect(s2.business_date).toBe(s1.business_date);
    const b = await order([{ product: "soda", quantity: 2 }]);
    await pay(b, "card");
    await pay(c, "cash");
    const aCheck = (await db.sql<{ id: string }[]>`select id from checks where order_id = ${a.id}`)[0]!;
    const refunded = await call("POST", `/v1/checks/${aCheck.id}/refunds`, { token: m.manager.token, body: { refund_id: randomUUID(), request: { kind: "amount", amount: 500 }, reason: "Guest complaint", print: false } });
    expect(refunded.status, JSON.stringify(refunded.body)).toBe(201);
    const d = await order([{ product: "burger", quantity: 2 }]);
    const [status] = await db.sql<{ a: string; b: string; c: string; d: string }[]>`select
      (select status from orders where id = ${a.id}) as a, (select status from orders where id = ${b.id}) as b, (select status from orders where id = ${c.id}) as c, (select status from orders where id = ${d.id}) as d`;
    expect(status).toEqual({ a: "completed", b: "completed", c: "completed", d: "fired" });

    const [ta, tb, tc] = [await totals(a), await totals(b), await totals(c)];
    const day = await report({ outletId: m.outletId, businessDate: s1.business_date });
    const one = await report({ outletId: m.outletId, businessDate: s1.business_date, shiftId: s1.id });
    const two = await report({ outletId: m.outletId, businessDate: s1.business_date, shiftId: s2.id });

    // The day: A, B and C completed, D open.
    expect(day.orders.count).toBe(3);
    expect(day.orders.open_count).toBe(1);
    expect(day.sales.total).toBe(ta + tb + tc);
    // Shift 1 sold A only; C, part-paid there, is shift 2's sale (its last payment) and shows here as paid for another order.
    expect(one.orders.count).toBe(1);
    expect(one.sales.total).toBe(ta);
    expect(one.orders.open_count).toBe(0);
    expect(one.reconciliation).toMatchObject({ tenders: ta + 1000, sales_total: ta, paid_for_other_orders: 1000, paid_elsewhere: 0, held_on_open_orders: 0 });
    addsUp(one);
    // Shift 2 sold B and C; C's 10.00 was taken in shift 1. A's refund counts where it was given.
    expect(two.orders.count).toBe(2);
    expect(two.sales.total).toBe(tb + tc);
    expect(two.refunds.amount).toBe(500);
    expect(one.refunds.amount).toBe(0);
    expect(two.reconciliation).toMatchObject({ tenders: tb + tc - 1000, sales_total: tb + tc, paid_for_other_orders: 0, paid_elsewhere: 1000, held_on_open_orders: 0 });
    addsUp(two);
    addsUp(day);

    // The shifts' completed sales add up to the day's, block by block.
    for (const k of ["gross", "discounts", "fees", "fees_charged", "tax", "total", "net_before_refunds"] as const) expect(one.sales[k] + two.sales[k], k).toBe(day.sales[k]);
    expect(one.orders.count + two.orders.count).toBe(day.orders.count);
    expect(one.orders.covers + two.orders.covers).toBe(day.orders.covers);
    const taxOf = (z: ZReport) => z.sales.taxes.reduce((s, t) => s + Number(t.amount), 0);
    expect(taxOf(one) + taxOf(two)).toBe(taxOf(day));
    expect(one.refunds.amount + two.refunds.amount).toBe(day.refunds.amount);
  });
});
