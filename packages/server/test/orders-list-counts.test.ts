import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pinBusinessDayForSuite, type TestDb } from "./helpers.js";
import { bootWorld, type Call, type World } from "./world.js";

/**
 * `orders.list` on a day with more orders than one list holds: `counts` covers every order the filters match, so the back
 * office's Orders cards say what Today says, and `include_open` lists an order still open from an earlier day first.
 */
let db: TestDb;
let w: World;
let call: Call;
let today: string;
const id = { yesterday: "", early: "", late: "" };

type Snap = { id: string; business_date: string; status: string };
type Counts = { orders: number; open: number; completed: number; covers: number };

pinBusinessDayForSuite();

async function open(pax: number, items = 1) {
  const orderId = randomUUID();
  const o = await call<{ data: Snap }>("POST", "/v1/orders", { token: w.pins.cashier, body: { order_id: orderId, order_type: "takeaway", outlet_id: w.m.outletId, brand_id: w.m.brandId, pax } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  today = o.body.data.business_date;
  if (items) {
    const l = await call("POST", `/v1/orders/${orderId}/lines`, { token: w.pins.cashier, body: { lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: items }] } });
    expect(l.status, JSON.stringify(l.body)).toBe(200);
  }
  return orderId;
}
/** `n` more orders like this one, with its lines, each opened a second after the last. */
async function copies(from: string, n: number, prefix: string) {
  await db.sql`
    with made as (
      insert into orders select (jsonb_populate_record(o, jsonb_build_object('id', gen_random_uuid(), 'order_no', ${prefix} || g, 'opened_at', o.opened_at + g * interval '1 second'))).* from orders o, generate_series(1, ${n}::int) g where o.id = ${from}
      returning id)
    insert into order_lines select (jsonb_populate_record(l, jsonb_build_object('id', gen_random_uuid(), 'order_id', made.id))).* from order_lines l, made where l.order_id = ${from}`;
}

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
  // Still open: one from the day before (4 guests), and today's two, opened before everything else (2 guests, and an empty one).
  id.yesterday = await open(4);
  id.early = await open(2);
  id.late = await open(9, 0);
  // Completed: 211 with 3 guests each, and 6 empty ones, which are no checks.
  const done = await open(3);
  const empty = await open(5, 0);
  await db.sql`update orders set status = 'completed', completed_at = now() where id in ${db.sql([done, empty])}`;
  const cancelled = await open(7);
  await db.sql`update orders set status = 'cancelled' where id = ${cancelled}`;
  await copies(done, 210, "C-");
  await copies(empty, 5, "E-");
  await db.sql`update orders set opened_at = opened_at - interval '1 hour' where id in ${db.sql([id.early, id.late])}`;
  await db.sql`update orders set business_date = (business_date::date - 1)::text, opened_at = opened_at - interval '1 day' where id = ${id.yesterday}`;
}, 120_000);
afterAll(async () => db.drop());

const list = async (query: string) => {
  const r = await call<{ data: Snap[]; counts?: Counts }>("GET", `/v1/outlets/${w.m.outletId}/orders?${query}`, { token: w.m.admin.token });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const get = async <T>(path: string) => (await call<{ data: T }>("GET", `/v1/outlets/${w.m.outletId}/${path}`, { token: w.m.admin.token })).body.data;

describe("orders.list counts on a day of more than 200 orders", () => {
  it("counts every order, as Today does: open as the floor, completed and covers as the Z-report", async () => {
    const { data, counts } = await list(`business_date=${today}&include_open=true&counts=true&limit=200`);
    expect(data).toHaveLength(200);
    expect(counts).toEqual({ orders: 221, open: 3, completed: 211, covers: 633 });
    // The rows alone would say less: today's two open orders are older than the 200 listed.
    expect(data.filter((o) => o.status === "open").map((o) => o.id)).toEqual([id.yesterday]);
    const floor = await get<{ open_orders: number }>("floor");
    const z = await get<{ orders: { count: number; covers: number } }>("z-report");
    expect(counts).toMatchObject({ open: floor.open_orders, completed: z.orders.count, covers: z.orders.covers });
  });

  it("lists every open order under the open filter, the earlier day's first, and counts follow the filters", async () => {
    const open = await list(`business_date=${today}&include_open=true&open_only=true&counts=true&limit=200`);
    expect(open.data[0]!.id).toBe(id.yesterday);
    expect(open.data.map((o) => o.id).sort()).toEqual(Object.values(id).sort());
    expect(open.counts).toEqual({ orders: 3, open: 3, completed: 0, covers: 0 });
    expect((await list(`business_date=${today}&include_open=true&status=completed&counts=true&limit=1`)).counts).toEqual({ orders: 217, open: 0, completed: 211, covers: 633 });
    expect((await list(`business_date=${today}&include_open=true&q=C-21&counts=true`)).counts).toEqual({ orders: 2, open: 0, completed: 2, covers: 6 });
  });

  it("without include_open lists the day alone, and without counts the answer is as before", async () => {
    const day = await list(`business_date=${today}&open_only=true`);
    expect(day.data.map((o) => o.id).sort()).toEqual([id.early, id.late].sort());
    expect(day).not.toHaveProperty("counts");
  });
});
