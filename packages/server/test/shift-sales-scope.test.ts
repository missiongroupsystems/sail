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

describe("a shift's report at one station, and the orders no shift has", () => {
  const station = randomUUID();
  const area = randomUUID();
  const table = randomUUID();
  let till = ""; // the cashier signed in on the station: its payments carry the station, as the till's do
  let dayOfSuite = "";
  const stationReport = async (shift: { id: string; station_id: string | null }, businessDate: string) => report({ outletId: m.outletId, businessDate, stationId: shift.station_id, shiftId: shift.id });
  const close = async (shift: { id: string; station_id: string | null }, businessDate: string) => {
    const z = await stationReport(shift, businessDate);
    const r = await call("POST", `/v1/shifts/${shift.id}/close`, { token: m.manager.token, body: { counted_cash_cents: z.cash.expected } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const openAt = async (stationId: string | null) => {
    const r = await call<{ data: { id: string; business_date: string; station_id: string | null } }>("POST", "/v1/shifts", { token: m.manager.token, body: { outlet_id: m.outletId, station_id: stationId, float_cents: 0 } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };
  const newOrder = async (token: string, body: Record<string, unknown>, lines: { product: "burger" | "soda"; quantity: number }[], fire = true): Promise<Snap> => {
    const o = await call<{ data: Snap }>("POST", "/v1/orders", { token, body: { order_id: randomUUID(), outlet_id: m.outletId, brand_id: m.brandId, ...body } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const r = await call<{ data: Snap & { lines: { id: string }[] } }>("POST", `/v1/orders/${o.body.data.id}/lines`, { token, body: { lines: lines.map((l) => ({ line_id: randomUUID(), product_id: ids[l.product], quantity: l.quantity })) } });
    if (fire) await call("POST", `/v1/orders/${o.body.data.id}/fire`, { token, body: {} });
    return r.body.data;
  };
  const payAt = async (token: string, o: Snap, amount?: number, tender: "cash" | "card" = "cash") => {
    advancePinnedClock(5);
    const check = (await db.sql<{ id: string; balance: number }[]>`select id, total - paid_total as balance from checks where order_id = ${o.id}`)[0]!;
    const r = await call("POST", `/v1/checks/${check.id}/payments`, { token, body: { payment_id: randomUUID(), tender_type_id: ids[tender], amount: amount ?? Number(check.balance) } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const statusOf = (o: Snap) => db.sql<{ s: string }[]>`select status as s from orders where id = ${o.id}`.then((r) => r[0]!.s);
  const discount = async (o: Snap, rule: string) => {
    const r = await call("POST", `/v1/orders/${o.id}/adjustments`, { token: m.manager.token, body: { application_id: randomUUID(), rule_key: rule, reason: "Regular" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const voidOne = async (o: Snap) => {
    const line = (await db.sql<{ id: string }[]>`select id from order_lines where order_id = ${o.id} and status <> 'voided' and fired_at is not null limit 1`)[0]!;
    const r = await call("POST", `/v1/orders/${o.id}/lines/${line.id}/void`, { token: m.manager.token, body: { quantity: 1, reason_text: "Changed mind" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };

  beforeAll(async () => {
    const must = async (method: string, path: string, body: unknown) => {
      const r = await call(method, path, { token: m.admin.token, body });
      if (r.status >= 300) throw new Error(`${path} -> ${r.status} ${JSON.stringify(r.body)}`);
      return r;
    };
    dayOfSuite = (await db.sql<{ d: string }[]>`select business_date as d from shifts limit 1`)[0]!.d;
    // Whatever the first case left open is closed: each case opens its own shifts.
    for (const s of await db.sql<{ id: string; station_id: string | null; business_date: string }[]>`select id, station_id, business_date from shifts where status = 'open'`) await close(s, s.business_date);
    await must("POST", "/v1/stations", { id: station, outlet_id: m.outletId, brand_id: m.brandId, name: "Front" });
    await must("POST", "/v1/areas", { id: area, outlet_id: m.outletId, name: "Main" });
    await must("POST", "/v1/tables", { id: table, outlet_id: m.outletId, area_id: area, name: "T1" });
    await must("POST", "/v1/pricing-rules", { rule_key: "svc", body: { kind: "fee", name: "Service", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, conditions: { order_types: ["dine_in"] }, priority: 100, application: "auto", tax_class_id: null, report_class: "service_charge" }, effective_from: "2020-01-01T00:00:00Z" });
    await must("POST", "/v1/pricing-rules", { rule_key: "ten", body: { kind: "discount", name: "Ten off", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, priority: 30, application: "manual", min_role: "cashier", report_class: "promo" }, effective_from: "2020-01-01T00:00:00Z" });
    await must("POST", "/v1/pricing-rules", { rule_key: "comp", body: { kind: "discount", name: "Comp", calc: "percent", value: { type: "fixed", amount: 10_000 }, scope: { type: "all" }, priority: 10, application: "manual", min_role: "manager", report_class: "comp" }, effective_from: "2020-01-01T00:00:00Z" });
    const code = await must("POST", `/v1/stations/${station}/pairing-code`, {});
    const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: (code.body as { data: { code: string } }).data.code, device_label: "iPad" }, idempotencyKey: null });
    const session = await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: paired.body.data.station_token, body: { pin: "333333" } });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    till = session.body.data.session_token;
  });

  it("two shifts in a row at one station each show only their own orders, discounts, service charge and covers; voids are left out", async () => {
    const date = dayOfSuite;
    const before = await report({ outletId: m.outletId, businessDate: date, stationId: station });
    // Shift 1 at the station: a dine-in table of 2 with the service charge and ten off, paid at the till; a void on it.
    const s1 = await openAt(station);
    const dine = await newOrder(till, { order_type: "dine_in", table_id: table, pax: 2 }, [{ product: "burger", quantity: 2 }]);
    await voidOne(dine);
    await discount(dine, "ten");
    await payAt(till, dine);
    expect(await statusOf(dine)).toBe("completed");
    const one = await stationReport(s1, date);
    await close(s1, date);
    // Shift 2 at the same station: a takeaway paid at the till; a void on it.
    const s2 = await openAt(station);
    const take = await newOrder(till, { order_type: "takeaway", takeaway_ref: "T" }, [{ product: "soda", quantity: 3 }]);
    await voidOne(take);
    await payAt(till, take);
    const two = await stationReport(s2, date);
    const stationDay = await report({ outletId: m.outletId, businessDate: date, stationId: station });

    expect(one.orders).toMatchObject({ count: 1, covers: 2, by_type: { dine_in: 1 } });
    expect(two.orders).toMatchObject({ count: 1, covers: 0, by_type: { takeaway: 1 } });
    expect(one.sales.total).toBe(await totals(dine));
    expect(two.sales.total).toBe(await totals(take));
    // The adjustments are the dine-in order's, in shift 1 only.
    const adj = (z: ZReport, key: string) => Number(z.adjustments.find((a) => a.rule_key === key)?.total ?? 0);
    expect(adj(one, "svc")).toBeGreaterThan(0);
    expect(adj(one, "ten")).toBeLessThan(0);
    expect(one.sales.fees_charged).toBe(adj(one, "svc"));
    expect(one.sales.discounts).toBe(adj(one, "ten"));
    expect(two.adjustments).toEqual([]);
    expect([two.sales.discounts, two.sales.fees_charged]).toEqual([0, 0]);
    addsUp(one);
    addsUp(two);
    // The station's day has both, as each shift had under the station rule: the shifts split it.
    expect(stationDay.orders.count - before.orders.count).toBe(2);
    expect(stationDay.orders.covers - before.orders.covers).toBe(2);
    expect(stationDay.sales.total - before.sales.total).toBe(one.sales.total + two.sales.total);
    expect(stationDay.sales.discounts - before.sales.discounts).toBe(one.sales.discounts + two.sales.discounts);
    expect(stationDay.sales.fees_charged - before.sales.fees_charged).toBe(one.sales.fees_charged + two.sales.fees_charged);
    // A void records no station or shift: a shift's report gives no voids figure; the station's day counts both.
    expect(one.voids).toBeNull();
    expect(two.voids).toBeNull();
    expect(stationDay.voids!.count - before.voids!.count).toBe(2);
    await close(s2, date);
  });

  it("an order whose last payment has no shift, and a fully discounted one, are in no shift but in the day", async () => {
    const date = dayOfSuite;
    const s = await openAt(null);
    const before = await report({ outletId: m.outletId, businessDate: date });
    // Part-paid in the shift, the rest taken by card once no shift is open: its last payment has no shift.
    const late = await newOrder(m.cashier.token, { order_type: "takeaway", takeaway_ref: "L" }, [{ product: "burger", quantity: 1 }]);
    await payAt(m.cashier.token, late, 500);
    // Fully discounted while the shift is open: nothing to pay, so no payment and no shift.
    const free = await newOrder(m.cashier.token, { order_type: "takeaway", takeaway_ref: "F" }, [{ product: "soda", quantity: 1 }]);
    await discount(free, "comp");
    if ((await statusOf(free)) !== "completed") {
      const done = await call("POST", `/v1/orders/${free.id}/complete`, { token: m.manager.token, body: {} });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    }
    expect(await totals(free)).toBe(0);
    expect(await statusOf(free)).toBe("completed");
    await close(s, date);
    await payAt(m.cashier.token, late, undefined, "card");
    expect(await statusOf(late)).toBe("completed");
    expect((await db.sql<{ shift_id: string | null }[]>`select shift_id from payments where order_id = ${late.id} order by created_at desc limit 1`)[0]!.shift_id).toBeNull();

    const shift = await report({ outletId: m.outletId, businessDate: date, shiftId: s.id });
    const after = await report({ outletId: m.outletId, businessDate: date });
    expect(shift.orders.count).toBe(0);
    expect(shift.sales.total).toBe(0);
    // The 5.00 the shift took is on an order billed elsewhere (no shift).
    expect(shift.reconciliation).toMatchObject({ tenders: 500, sales_total: 0, paid_for_other_orders: 500 });
    addsUp(shift);
    expect(after.orders.count - before.orders.count).toBe(2);
    expect(after.sales.total - before.sales.total).toBe(await totals(late));
    addsUp(after);
  });

  it("a closed shift's stored figures are the report at its close; an order completed after the close is in no stored shift", async () => {
    const date = dayOfSuite;
    const s1 = await openAt(station);
    const a = await newOrder(till, { order_type: "takeaway", takeaway_ref: "A" }, [{ product: "burger", quantity: 1 }]);
    await payAt(till, a);
    // Paid in full in shift 1 before it is sent: it completes only once sent, after shift 1 has closed.
    const later = await newOrder(till, { order_type: "takeaway", takeaway_ref: "B" }, [{ product: "soda", quantity: 2 }], false);
    await payAt(till, later);
    expect(await statusOf(later)).not.toBe("completed");

    const live = await withTransaction(() => zReport({ outletId: m.outletId, businessDate: date, stationId: station, shiftId: s1.id }, { float: 0, counted: 0 }));
    const closed = await call("POST", `/v1/shifts/${s1.id}/close`, { token: m.manager.token, body: { counted_cash_cents: 0, variance_reason: "Test" } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const [stored] = await db.sql<{ summary: ZReport }[]>`select summary from shifts where id = ${s1.id}`;
    const same = (z: ZReport) => ({ ...JSON.parse(JSON.stringify(z)), generated_at: null });
    expect(same(stored!.summary)).toEqual(same(live));
    expect(stored!.summary.orders.count).toBe(1);
    expect(stored!.summary.reconciliation).toMatchObject({ sales_total: await totals(a), held_on_open_orders: await totals(later) });

    await call("POST", `/v1/orders/${later.id}/fire`, { token: till, body: {} });
    if ((await statusOf(later)) !== "completed") expect((await call("POST", `/v1/orders/${later.id}/complete`, { token: till, body: {} })).status).toBe(200);
    // The live report of shift 1 now has both orders; its stored summary keeps the snapshot at close, which has one.
    const now = await stationReport(s1, date);
    expect(now.orders.count).toBe(2);
    expect(now.sales.total).toBe((await totals(a)) + (await totals(later)));
    addsUp(now);
    const [still] = await db.sql<{ summary: ZReport }[]>`select summary from shifts where id = ${s1.id}`;
    expect(still!.summary.orders.count).toBe(1);
    expect(still!.summary.sales.total).toBe(await totals(a));
  });
});
