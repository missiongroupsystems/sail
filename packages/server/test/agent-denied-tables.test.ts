import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An agent's database role is denied a few tables (migration 0017), digital receipts among them: a receipt's link is a
 * credential. Operations an agent may call must still work for it when they touch one of those tables on its behalf.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
let agent: string;
const ids = { laksa: randomUUID(), kopi: randomUUID(), menu: randomUUID(), link: randomUUID(), card: randomUUID() };

type Check = { id: string; label: string; balance: number; allocations: { line_id: string }[] };
type Body = { data: { id: string; checks: Check[] } };

beforeAll(async () => {
  // A short lock timeout, so a receipt row held elsewhere cuts the request off quickly (bounded-waits.test.ts).
  db = await freshDb({ DB_LOCK_TIMEOUT_MS: "400" });
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Agent Tables");
  const t = A.admin.token;
  await call("POST", "/v1/products", { token: t, body: { id: ids.laksa, name: "Laksa", price: 1600 } });
  await call("POST", "/v1/products", { token: t, body: { id: ids.kopi, name: "Kopi", price: 180 } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.laksa, ids.kopi].map((product_id) => ({ product_id })) }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  await call("POST", "/v1/tender-types", { token: t, body: { id: ids.card, name: "Card" } });
  const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: t, body: { name: "Till assistant", role: "cashier", toolsets: ["pos.order", "pos.read", "pos.payment", "pos.refund"], risk_ceiling: "T2" } });
  expect(identity.status, JSON.stringify(identity.body)).toBe(201);
  agent = (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential }, idempotencyKey: null })).body.data.agent_token;
});
afterAll(async () => {
  await db.drop();
});

/** An order with a laksa for seat 1 and a kopi for seat 2, split evenly in three by staff, with a receipt link sent for Bill 3. */
async function splitInThree(): Promise<Body["data"]> {
  const t = A.admin.token;
  const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
  const id = o.body.data.id;
  await call("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: randomUUID(), product_id: ids.laksa, quantity: 1, seat_no: 1 }, { line_id: randomUUID(), product_id: ids.kopi, quantity: 1, seat_no: 2 }] } });
  const split = await call<Body>("POST", `/v1/orders/${id}/checks/split-even`, { token: t, body: { n: 3 } });
  expect(split.status, JSON.stringify(split.body).slice(0, 300)).toBe(200);
  expect((await call("POST", `/v1/checks/${split.body.data.checks[2]!.id}/receipt/send`, { token: t, body: { channel: "link" } })).status).toBe(200);
  return split.body.data;
}

const receiptsOf = async (orderId: string) => (await db.sql<{ label: string }[]>`select c.label from digital_receipts r join checks c on c.id = r.check_id where c.order_id = ${orderId}`).map((r) => r.label);

describe("agents and the tables their role is denied", () => {
  it("an agent puts a split order back on one bill; the receipt of the bill that goes moves to Bill 1", async () => {
    const o = await splitInThree();
    const res = await call<Body>("POST", `/v1/orders/${o.id}/checks/unsplit`, { token: agent, body: {} });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.data.checks.map((c) => c.label)).toEqual(["Bill 1"]);
    expect(await receiptsOf(o.id)).toEqual(["Bill 1"]);
  });

  it("an agent splits evenly into fewer bills", async () => {
    const o = await splitInThree();
    const res = await call<Body>("POST", `/v1/orders/${o.id}/checks/split-even`, { token: agent, body: { n: 2 } });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.data.checks.map((c) => c.label)).toEqual(["Bill 1", "Bill 2"]);
    expect(await receiptsOf(o.id)).toEqual(["Bill 1"]);
  });

  it("an agent splits by seat into fewer bills", async () => {
    const o = await splitInThree();
    const res = await call<Body>("POST", `/v1/orders/${o.id}/checks/split-by-seat`, { token: agent, body: { shared: "even" } });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.data.checks.map((c) => c.label)).toEqual(["Bill 1 · Seat 1", "Bill 2 · Seat 2"]);
    expect(await receiptsOf(o.id)).toEqual(["Bill 1 · Seat 1"]);
  });

  it("a re-split by an agent moves only its own order's receipts", async () => {
    const mine = await splitInThree();
    const other = await splitInThree();
    expect((await call("POST", `/v1/orders/${mine.id}/checks/unsplit`, { token: agent, body: {} })).status).toBe(200);
    expect(await receiptsOf(other.id)).toEqual(["Bill 3"]);
  });

  it("a receipt row locked elsewhere cuts an agent's re-split off with 503, not 500, and nothing moves", async () => {
    const o = await splitInThree();
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const held = db.sql.begin(async (t) => {
      await t`select 1 from digital_receipts r join checks c on c.id = r.check_id where c.order_id = ${o.id} for update of r`;
      locked();
      await new Promise<void>((r) => (release = r));
    });
    await isLocked;
    let res;
    try {
      res = await call<{ code: string }>("POST", `/v1/orders/${o.id}/checks/unsplit`, { token: agent, body: {} });
    } finally {
      release();
      await held;
    }
    expect([res.status, res.body.code], JSON.stringify(res.body).slice(0, 300)).toEqual([503, "overloaded"]);
    expect(await receiptsOf(o.id)).toEqual(["Bill 3"]);
    expect(await db.sql`select 1 from checks where order_id = ${o.id}`).toHaveLength(3);
  });

  it("a dry run of a re-split by an agent moves no receipt", async () => {
    const o = await splitInThree();
    const res = await call<Body>("POST", `/v1/orders/${o.id}/checks/unsplit`, { token: agent, body: { dry_run: true } });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(await receiptsOf(o.id)).toEqual(["Bill 3"]);
    expect(await db.sql`select 1 from checks where order_id = ${o.id}`).toHaveLength(3);
  });

  it("an agent is refused a receipt link in words, as the link is a secret, and no receipt is made", async () => {
    const t = A.admin.token;
    const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
    const id = o.body.data.id;
    await call("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: randomUUID(), product_id: ids.laksa, quantity: 1 }] } });
    await call("POST", `/v1/orders/${id}/fire`, { token: t, body: {} });
    const bill = (await call<Body>("GET", `/v1/orders/${id}`, { token: t })).body.data.checks[0]!;
    expect((await call("POST", `/v1/checks/${bill.id}/payments`, { token: t, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: bill.balance } })).status).toBe(200);
    const refund = await call<{ refund: { id: string } }>("POST", `/v1/checks/${bill.id}/refunds`, { token: t, body: { refund_id: randomUUID(), request: { kind: "full" }, reason: "Guest complaint", print: false } });
    expect(refund.status, JSON.stringify(refund.body).slice(0, 300)).toBe(201);
    for (const path of [`/v1/checks/${bill.id}/receipt/send`, `/v1/refunds/${refund.body.refund.id}/receipt/send`]) {
      const res = await call<{ code: string; message: string }>("POST", path, { token: agent, body: { channel: "link" } });
      expect([res.status, res.body.code], path).toEqual([403, "permission_denied"]);
      expect(res.body.message).toMatch(/carries a secret/);
    }
    expect(await receiptsOf(id)).toEqual([]);
  });
});
