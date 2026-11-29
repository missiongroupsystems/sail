import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An empty bill (By item, Add a bill, nothing moved onto it) is never paid: when the order's other bills are paid, the
 * register drops it instead of closing it as paid at 0. A bill like that already stored closed loads, and is not shown.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { laksa: randomUUID(), kopi: randomUUID(), menu: randomUUID(), link: randomUUID(), card: randomUUID(), printer: randomUUID(), station: randomUUID() };
let stationSession: string;

type Check = { id: string; label: string; status: string; totals: { total: number }; balance: number; allocations: { line_id: string }[] };
type Snap = { id: string; status: string; checks: Check[] };
type Body = { data: Snap };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Empty Bills");
  const t = A.admin.token;
  await call("POST", "/v1/products", { token: t, body: { id: ids.laksa, name: "Laksa", price: 1600 } });
  await call("POST", "/v1/products", { token: t, body: { id: ids.kopi, name: "Kopi", price: 180 } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.laksa, ids.kopi].map((product_id) => ({ product_id })) }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  await call("POST", "/v1/tender-types", { token: t, body: { id: ids.card, name: "Card" } });
  await call("POST", "/v1/printers", { token: t, body: { id: ids.printer, outlet_id: A.outletId, name: "Receipt", ip: "10.0.0.9", role: "receipt" } });
  await call("POST", "/v1/stations", { token: t, body: { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Till", receipt_printer_id: ids.printer } });
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${ids.station}/pairing-code`, { token: t, body: {} });
  const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "iPad" }, idempotencyKey: null });
  stationSession = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: paired.body.data.station_token, body: { pin: "222222" } })).body.data.session_token;
});
afterAll(async () => {
  await db.drop();
});

/** A takeaway order with two sent lines, and an empty Bill 2 added beside Bill 1 (By item from one bill). */
async function orderWithEmptyBill(): Promise<Snap> {
  const t = A.admin.token;
  const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const id = o.body.data.id;
  await call("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: randomUUID(), product_id: ids.laksa, quantity: 1 }, { line_id: randomUUID(), product_id: ids.kopi, quantity: 1 }] } });
  expect((await call("POST", `/v1/orders/${id}/fire`, { token: t, body: {} })).status).toBe(200);
  const split = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: t, body: { moves: [], add_checks: 1 } });
  expect(split.status, JSON.stringify(split.body)).toBe(200);
  expect(split.body.data.checks.map((c) => c.allocations.length)).toEqual([2, 0]);
  return split.body.data;
}

const getOrder = async (id: string) => (await call<Body>("GET", `/v1/orders/${id}`, { token: A.admin.token })).body.data;

describe("empty bills", () => {
  it("an empty bill is never paid: paying the bill that holds every line completes the order with that bill only", async () => {
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    // Nothing is owed on the empty bill, so it cannot take a payment.
    const refused = await call("POST", `/v1/checks/${bill2!.id}/payments`, { token: A.admin.token, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: 1 } });
    expect(refused.status).toBe(409);
    const paid = await call<Body>("POST", `/v1/checks/${bill1!.id}/payments`, { token: A.admin.token, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: bill1!.balance } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const after = await getOrder(snap.id);
    expect(after.status).toBe("completed");
    expect(after.checks.map((c) => [c.label, c.status])).toEqual([["Bill 1", "paid"]]);
    // Nothing is left in the database recorded as paid with nothing on it.
    const rows = await db.sql`select c.status from checks c where c.order_id = ${snap.id} and not exists (select 1 from check_allocations a where a.check_id = c.id)`;
    expect(rows).toHaveLength(0);
  });

  it("an empty bill stored as paid before this fix still loads, and is left out of the order's bills", async () => {
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    await call("POST", `/v1/checks/${bill1!.id}/payments`, { token: A.admin.token, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: bill1!.balance } });
    // What the register used to store: the empty bill closed as paid at 0 beside the paid one.
    await db.sql`insert into checks (id, merchant_id, outlet_id, order_id, index, label, status, paid_at) values (${bill2!.id}, ${A.merchantId}, ${A.outletId}, ${snap.id}, 2, 'Bill 2', 'paid', now()) on conflict (id) do update set status = 'paid', paid_at = now()`;
    const res = await call<Body>("GET", `/v1/orders/${snap.id}`, { token: A.admin.token });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("completed");
    expect(res.body.data.checks.map((c) => c.label)).toEqual(["Bill 1"]);
  });

  it("an open empty bill stays on the order: it is where By item moves lines to, and every pre-bill leaves it out", async () => {
    const snap = await orderWithEmptyBill();
    const printed = await call<{ jobs: unknown[] }>("POST", `/v1/orders/${snap.id}/prebill`, { token: stationSession, body: {} });
    expect(printed.status, JSON.stringify(printed.body)).toBe(200);
    expect(printed.body.jobs).toHaveLength(1);
    const moved = await call<Body>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: A.admin.token, body: { moves: [{ line_id: snap.checks[0]!.allocations[1]!.line_id, check_ids: [snap.checks[1]!.id] }] } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.data.checks.map((c) => c.allocations.length)).toEqual([1, 1]);
  });
});
