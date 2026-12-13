import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { billDocumentFor } from "../src/services/checks.js";
import { withTransaction } from "../src/db/client.js";
import { api, freshDb, pinBusinessDay, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A bill keeps its number. Closing an order drops an empty bill, so the numbers left can have a gap (Bill 1, Bill 3);
 * a bill added after that takes the next number after the highest, never one already on the order.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { laksa: randomUUID(), kopi: randomUUID(), teh: randomUUID(), menu: randomUUID(), link: randomUUID(), cash: randomUUID(), printer: randomUUID(), station: randomUUID() };
let manager: string;

type Check = { id: string; index: number; label: string; status: string; balance: number; allocations: { line_id: string }[]; payments: { id: string; status: string }[] };
type Snap = { id: string; status: string; lines: { id: string }[]; checks: Check[] };
type Body = { data: Snap; code?: string; message?: string };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Bill Numbers");
  const t = A.admin.token;
  for (const [id, name, price] of [[ids.laksa, "Laksa", 1600], [ids.kopi, "Kopi", 180], [ids.teh, "Teh", 200]] as const) await call("POST", "/v1/products", { token: t, body: { id, name, price } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.laksa, ids.kopi, ids.teh].map((product_id) => ({ product_id })) }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  await call("POST", "/v1/tender-types", { token: t, body: { id: ids.cash, name: "Cash", is_cash: true } });
  expect((await call("POST", "/v1/shifts", { token: t, body: { outlet_id: A.outletId, station_id: null, float_cents: 0 } })).status).toBe(201);
  await call("POST", "/v1/printers", { token: t, body: { id: ids.printer, outlet_id: A.outletId, name: "Receipt", ip: "10.0.0.9", role: "receipt" } });
  await call("POST", "/v1/stations", { token: t, body: { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Till", receipt_printer_id: ids.printer } });
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${ids.station}/pairing-code`, { token: t, body: {} });
  const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "iPad" }, idempotencyKey: null });
  manager = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: paired.body.data.station_token, body: { pin: "222222" } })).body.data.session_token;
});
afterAll(async () => {
  await db.drop();
});

const getOrder = async (id: string) => (await call<Body>("GET", `/v1/orders/${id}`, { token: manager })).body.data;
const pay = (c: Check) => call<Body>("POST", `/v1/checks/${c.id}/payments`, { token: manager, body: { payment_id: randomUUID(), tender_type_id: ids.cash, amount: c.balance } });

/** By item into Bill 1, 2 and 3 with a line on Bill 1 and Bill 3; both paid, so the order closes and Bill 2 is dropped. */
async function paidWithAGap(): Promise<Snap> {
  const o = await call<Body>("POST", "/v1/orders", { token: manager, body: { order_id: randomUUID(), order_type: "takeaway" } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const id = o.body.data.id;
  const [laksa, kopi] = [randomUUID(), randomUUID()];
  await call("POST", `/v1/orders/${id}/lines`, { token: manager, body: { lines: [{ line_id: laksa, product_id: ids.laksa, quantity: 1 }, { line_id: kopi, product_id: ids.kopi, quantity: 1 }] } });
  expect((await call("POST", `/v1/orders/${id}/fire`, { token: manager, body: {} })).status).toBe(200);
  const three = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: manager, body: { moves: [], add_checks: 2 } });
  expect(three.status, JSON.stringify(three.body)).toBe(200);
  const bill3 = three.body.data.checks[2]!;
  const moved = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: manager, body: { moves: [{ line_id: kopi, check_ids: [bill3.id] }] } });
  expect(moved.body.data.checks.map((c) => c.allocations.length)).toEqual([1, 0, 1]);
  for (const c of [moved.body.data.checks[0]!, moved.body.data.checks[2]!]) expect((await pay(c)).status).toBe(200);
  const closed = await getOrder(id);
  expect(closed.status).toBe("completed");
  expect(closed.checks.map((c) => [c.index, c.label])).toEqual([[1, "Bill 1"], [3, "Bill 3"]]);
  return closed;
}

describe("bill numbers after an empty bill is dropped", () => {
  it("after a reopen, Add a bill takes the next number after the highest (Bill 4) and the others keep theirs", async () => {
    // A reopen is for the order's own business day (reopen_same_business_day): the case must not straddle the cutoff.
    pinBusinessDay();
    const closed = await paidWithAGap();
    expect((await call<Body>("POST", `/v1/orders/${closed.id}/reopen`, { token: manager, body: { reason: "Wrong items" } })).status).toBe(200);
    const added = await call<Body>("POST", `/v1/orders/${closed.id}/checks/allocate`, { token: manager, body: { moves: [], add_checks: 1 } });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.data.checks.map((c) => [c.index, c.label])).toEqual([[1, "Bill 1"], [3, "Bill 3"], [4, "Bill 4"]]);
  });

  it("after a payment void, Add a bill takes Bill 4", async () => {
    const closed = await paidWithAGap();
    const payment = closed.checks[0]!.payments[0]!;
    expect((await call("POST", `/v1/payments/${payment.id}/void`, { token: manager, body: { reason: "Wrong tender" } })).status).toBe(200);
    // Bill 3's payment still stands; Bill 1 owes again.
    const added = await call<Body>("POST", `/v1/orders/${closed.id}/checks/allocate`, { token: manager, body: { moves: [], add_checks: 1 } });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.data.checks.map((c) => c.label)).toEqual(["Bill 1", "Bill 3", "Bill 4"]);
  });

  it("an item added when every bill is locked by a payment goes on a new bill, Bill 4", async () => {
    const closed = await paidWithAGap();
    // Voiding one of the two payments opens the order again; both bills keep the lock their payments gave them.
    expect((await call("POST", `/v1/payments/${closed.checks[0]!.payments[0]!.id}/void`, { token: manager, body: { reason: "Wrong tender" } })).status).toBe(200);
    const res = await call<Body>("POST", `/v1/orders/${closed.id}/lines`, { token: manager, body: { lines: [{ line_id: randomUUID(), product_id: ids.teh, quantity: 1 }] } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await getOrder(closed.id);
    expect(after.checks.map((c) => [c.label, c.allocations.length])).toEqual([["Bill 1", 1], ["Bill 3", 1], ["Bill 4", 1]]);
  });

  it("a printed bill names only its own number when the numbers have a gap (never \"Bill 3 of 2\")", async () => {
    const closed = await paidWithAGap();
    const doc = await withTransaction(() => billDocumentFor(closed.checks[1]!.id, "receipt"));
    expect(doc.check_label).toBe("Bill 3");
  });

  it("\"of N\" counts only the bills that have something on them: an empty Bill 3 is not one of them", async () => {
    const o = await call<Body>("POST", "/v1/orders", { token: manager, body: { order_id: randomUUID(), order_type: "takeaway" } });
    const id = o.body.data.id;
    const [laksa, kopi] = [randomUUID(), randomUUID()];
    await call("POST", `/v1/orders/${id}/lines`, { token: manager, body: { lines: [{ line_id: laksa, product_id: ids.laksa, quantity: 1 }, { line_id: kopi, product_id: ids.kopi, quantity: 1 }] } });
    const three = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: manager, body: { moves: [], add_checks: 2 } });
    const [b1, b2] = three.body.data.checks;
    await call("POST", `/v1/orders/${id}/checks/allocate`, { token: manager, body: { moves: [{ line_id: kopi, check_ids: [b2!.id] }] } });
    const pre = await call<{ jobs: { id: string }[] }>("POST", `/v1/orders/${id}/prebill`, { token: manager, body: {} });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    const labels = await db.sql`select document->'data'->>'check_label' as label from print_jobs where order_id = ${id} order by created_at`;
    expect(labels.map((r) => r.label)).toEqual(["Bill 1 of 2", "Bill 2 of 2"]);
    const doc = await withTransaction(() => billDocumentFor(b1!.id, "prebill"));
    expect(doc.check_label).toBe("Bill 1 of 2");
  });

  it("\"of N\" leaves out a closed bill that is not listed", async () => {
    const closed = await paidWithAGap();
    // As an older register stored it: an empty Bill 2 closed as paid at 0, which the order's bills leave out.
    await db.sql`insert into checks (id, merchant_id, outlet_id, order_id, index, label, status, paid_at) values (${randomUUID()}, ${A.merchantId}, ${A.outletId}, ${closed.id}, 2, 'Bill 2', 'paid', now())`;
    expect((await getOrder(closed.id)).checks.map((c) => c.label)).toEqual(["Bill 1", "Bill 3"]);
    const doc = await withTransaction(() => billDocumentFor(closed.checks[0]!.id, "receipt"));
    expect(doc.check_label).toBe("Bill 1");
  });
});
