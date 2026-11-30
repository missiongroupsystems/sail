import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { tx, withTransaction } from "../src/db/client.js";
import { dropEmptyBills } from "../src/services/checks.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An empty bill (By item, Add a bill, nothing moved onto it) is never paid: when the order's other bills are paid, the
 * register drops it instead of closing it as paid at 0. A bill like that already stored closed loads, and is not shown.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { laksa: randomUUID(), kopi: randomUUID(), teh: randomUUID(), menu: randomUUID(), link: randomUUID(), card: randomUUID(), printer: randomUUID(), station: randomUUID() };
let stationSession: string;

type Check = { id: string; index: number; label: string; status: string; locked: boolean; totals: { total: number }; balance: number; allocations: { line_id: string }[]; payments: { id: string; status: string }[] };
type Snap = { id: string; status: string; bill_requested_at: string | null; checks: Check[] };
type Refusal = { code: string; message: string; jobs?: unknown[] };
type Body = { data: Snap };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Empty Bills");
  const t = A.admin.token;
  await call("POST", "/v1/products", { token: t, body: { id: ids.laksa, name: "Laksa", price: 1600 } });
  await call("POST", "/v1/products", { token: t, body: { id: ids.kopi, name: "Kopi", price: 180 } });
  await call("POST", "/v1/products", { token: t, body: { id: ids.teh, name: "Teh", price: 220 } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.laksa, ids.kopi, ids.teh].map((product_id) => ({ product_id })) }] } });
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

  it("a pre-bill for an empty bill is refused in words, and records no bill request", async () => {
    const snap = await orderWithEmptyBill();
    const res = await call<Refusal>("POST", `/v1/orders/${snap.id}/prebill`, { token: stationSession, body: { check_id: snap.checks[1]!.id } });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Bill 2 has nothing on it to print");
    expect((await getOrder(snap.id)).bill_requested_at).toBeNull();
    expect(await db.sql`select 1 from print_jobs where order_id = ${snap.id}`).toHaveLength(0);
    expect(await db.sql`select 1 from events where aggregate_id = ${snap.id} and type = 'order.bill_requested'`).toHaveLength(0);
  });

  it("a pre-bill for a bill of another order is not found", async () => {
    const a = await orderWithEmptyBill();
    const b = await orderWithEmptyBill();
    const res = await call<Refusal>("POST", `/v1/orders/${a.id}/prebill`, { token: stationSession, body: { check_id: b.checks[0]!.id } });
    expect(res.status).toBe(404);
  });

  it("a pre-bill of an order with nothing on any bill prints nothing and records no bill request", async () => {
    const o = await call<Body>("POST", "/v1/orders", { token: A.admin.token, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
    const id = o.body.data.id;
    const res = await call<Refusal>("POST", `/v1/orders/${id}/prebill`, { token: stationSession, body: {} });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("There is nothing on the bill to print");
    expect((await getOrder(id)).bill_requested_at).toBeNull();
    expect(await db.sql`select 1 from events where aggregate_id = ${id} and type = 'order.bill_requested'`).toHaveLength(0);
  });

  it("a bill whose pre-bill was printed is dropped when it is empty at close; the print job keeps its own copy", async () => {
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    const kopi = bill1!.allocations[1]!.line_id;
    const t = A.admin.token;
    await call("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [bill2!.id] }] } });
    expect((await call("POST", `/v1/orders/${snap.id}/prebill`, { token: stationSession, body: { check_id: bill2!.id } })).status).toBe(200);
    const back = await call<Body>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [bill1!.id] }] } });
    const one = back.body.data.checks[0]!;
    expect((await call("POST", `/v1/checks/${one.id}/payments`, { token: t, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: one.balance } })).status).toBe(200);
    const after = await getOrder(snap.id);
    expect(after.status).toBe("completed");
    expect(after.checks.map((c) => c.label)).toEqual(["Bill 1"]);
    expect(await db.sql`select 1 from checks where id = ${bill2!.id}`).toHaveLength(0);
    const jobs = await db.sql`select document->'data'->>'check_label' as label from print_jobs where order_id = ${snap.id}`;
    expect(jobs.map((r) => r.label)).toEqual(["Bill 2 of 2"]);
  });

  it("when every bill is empty, the bill kept is the lowest-numbered one", async () => {
    const o = await call<Body>("POST", "/v1/orders", { token: A.admin.token, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
    const id = o.body.data.id;
    expect((await call("POST", `/v1/orders/${id}/checks/allocate`, { token: A.admin.token, body: { moves: [], add_checks: 2 } })).status).toBe(200);
    await withTransaction(() => dropEmptyBills(id));
    const left = await db.sql`select index from checks where order_id = ${id}`;
    expect(left.map((r) => r.index)).toEqual([1]);
  });

  it("a receipt written earlier in the same transaction keeps its empty bill: the check reads this transaction's rows", async () => {
    const snap = await orderWithEmptyBill();
    const bill2 = snap.checks[1]!;
    await withTransaction(async () => {
      // The merchant's scope, as a request sets it (middleware/pipeline.ts applyRls).
      await tx()`select set_config('app.current_merchant', ${A.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_brands', '*', true)`;
      await tx()`insert into digital_receipts (token, merchant_id, outlet_id, check_id, document, channel, expires_at) values (${randomUUID()}, ${A.merchantId}, ${A.outletId}, ${bill2.id}, '{}'::jsonb, 'link', now() + interval '1 day')`;
      await dropEmptyBills(snap.id);
    });
    expect(await db.sql`select 1 from checks where id = ${bill2.id}`).toHaveLength(1);
    expect(await db.sql`select 1 from digital_receipts where check_id = ${bill2.id}`).toHaveLength(1);
  });

  it("a closed empty bill with a digital receipt is shown, as the register keeps it, and its receipt link opens", async () => {
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    const t = A.admin.token;
    // Sent while Bill 2 still held the kopi; the kopi then went back to Bill 1.
    const kopi = bill1!.allocations[1]!.line_id;
    await call("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [bill2!.id] }] } });
    const sent = await call<{ data: { url: string } }>("POST", `/v1/checks/${bill2!.id}/receipt/send`, { token: stationSession, body: { channel: "link" } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const back = await call<Body>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [bill1!.id] }] } });
    const one = back.body.data.checks[0]!;
    await call("POST", `/v1/checks/${one.id}/payments`, { token: t, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: one.balance } });
    // As an older register stored it: closed as paid at 0.
    await db.sql`update checks set status = 'paid', paid_at = now() where id = ${bill2!.id}`;
    const after = await getOrder(snap.id);
    expect(after.checks.map((c) => c.label)).toEqual(["Bill 1", "Bill 2"]);
    const token = sent.body.data.url.split("/").pop()!;
    expect((await call("GET", `/v1/receipts/${token}`, {})).status).toBe(200);
  });

  // An agent's database role has no access to digital receipts (a receipt's link is a credential).
  const agent = async () => {
    const id = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: A.admin.token, body: { name: `till-${randomUUID().slice(0, 6)}`, role: "cashier", toolsets: ["pos.order", "pos.read", "pos.payment"], risk_ceiling: "T2" } });
    expect(id.status, JSON.stringify(id.body)).toBe(201);
    return (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: id.body.data.credential }, idempotencyKey: null })).body.data.agent_token;
  };

  it("an agent reads an order with a closed empty bill, and pays the last bill of an order with an empty one", async () => {
    const tok = await agent();
    const snap = await orderWithEmptyBill();
    const bill1 = snap.checks[0]!;
    const read = await call<Body>("GET", `/v1/orders/${snap.id}`, { token: tok });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    // A payment is above an agent's ceiling: it is a proposal, carried out as the agent once a Manager approves it.
    const proposed = await call<{ details: { proposal_id: string } }>("POST", `/v1/checks/${bill1.id}/payments`, { token: tok, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: bill1.balance } });
    expect(proposed.status, JSON.stringify(proposed.body).slice(0, 300)).toBe(202);
    const approved = await call<{ data: { status: string; result: { status: number; body: unknown } | null } }>("POST", `/v1/proposals/${proposed.body.details.proposal_id}/approve`, { token: stationSession, body: {} });
    expect(approved.status, JSON.stringify(approved.body).slice(0, 400)).toBe(200);
    expect(approved.body.data.result?.status, JSON.stringify(approved.body.data.result).slice(0, 400)).toBe(200);
    expect((await getOrder(snap.id)).status).toBe("completed");
    // As an older register stored it: an empty bill closed as paid at 0 beside the paid one.
    await db.sql`insert into checks (id, merchant_id, outlet_id, order_id, index, label, status, paid_at) values (${randomUUID()}, ${A.merchantId}, ${A.outletId}, ${snap.id}, 5, 'Bill 5', 'paid', now())`;
    const again = await call<Body>("GET", `/v1/orders/${snap.id}`, { token: tok });
    expect(again.status, JSON.stringify(again.body).slice(0, 300)).toBe(200);
    expect(again.body.data.checks.map((c) => c.label)).toEqual(["Bill 1"]);
  });

  it("a pre-billed bill emptied before the close is dropped, a later void and a new item land on an open bill, and the order closes again", async () => {
    // Bills 1, 2 and 3 with one line each; Bill 2's pre-bill is printed, then its line moves to Bill 1.
    const t = A.admin.token;
    const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
    const id = o.body.data.id;
    const [laksa, kopi, teh] = [randomUUID(), randomUUID(), randomUUID()];
    await call("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: laksa, product_id: ids.laksa, quantity: 1 }, { line_id: kopi, product_id: ids.kopi, quantity: 1 }, { line_id: teh, product_id: ids.teh, quantity: 1 }] } });
    expect((await call("POST", `/v1/orders/${id}/fire`, { token: t, body: {} })).status).toBe(200);
    const three = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: t, body: { moves: [], add_checks: 2 } });
    const [b1, b2, b3] = three.body.data.checks;
    const spread = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [b2!.id] }, { line_id: teh, check_ids: [b3!.id] }] } });
    expect(spread.body.data.checks.map((c) => c.allocations.length)).toEqual([1, 1, 1]);
    const pre = await call<{ jobs: { id: string }[] }>("POST", `/v1/orders/${id}/prebill`, { token: stationSession, body: { check_id: b2!.id } });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    const moved = await call<Body>("POST", `/v1/orders/${id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [b1!.id] }] } });
    const pay = async (c: Check) => {
      const res = await call<Body>("POST", `/v1/checks/${c.id}/payments`, { token: t, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: c.balance } });
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      return res.body.data;
    };
    await pay(moved.body.data.checks[0]!);
    const closed = await pay(moved.body.data.checks.find((c) => c.id === b3!.id)!);
    expect(closed.status).toBe("completed");
    // The emptied bill is gone, not kept as paid at 0; its print job still reads as Bill 2 from its own copy.
    expect(await db.sql`select index from checks where order_id = ${id} order by index`).toEqual([{ index: 1 }, { index: 3 }]);
    const [job] = await db.sql<{ label: string }[]>`select document->'data'->>'check_label' as label from print_jobs where id = ${pre.body.jobs[0]!.id}`;
    expect(job!.label).toBe("Bill 2 of 3");
    expect((await call("POST", `/v1/print-jobs/${pre.body.jobs[0]!.id}/reprint`, { token: t, body: {} })).status).toBe(201);

    // Bill 1's payment is voided while Bill 3's stands, and an item is added.
    const paid1 = closed.checks.find((c) => c.id === b1!.id)!.payments[0]!;
    const voided = await call("POST", `/v1/payments/${paid1.id}/void`, { token: t, body: { reason: "Wrong card" } });
    expect(voided.status, JSON.stringify(voided.body).slice(0, 300)).toBe(200);
    const more = randomUUID();
    const added = await call<Body>("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: more, product_id: ids.kopi, quantity: 1 }] } });
    expect(added.status, JSON.stringify(added.body).slice(0, 300)).toBe(200);
    expect((await call("POST", `/v1/orders/${id}/fire`, { token: t, body: {} })).status).toBe(200);
    const now = await getOrder(id);
    const holder = now.checks.find((c) => c.allocations.some((a) => a.line_id === more));
    // The new item is on a bill the POS lists and can take payment for: open, and numbered after the highest.
    expect(holder, JSON.stringify(now.checks)).toBeDefined();
    expect([holder!.label, holder!.status, holder!.locked]).toEqual(["Bill 4", "open", false]);
    expect(now.checks.map((c) => [c.label, c.status])).toEqual([["Bill 1", "open"], ["Bill 3", "paid"], ["Bill 4", "open"]]);
    // Every listed bill with a balance is paid, and the order completes.
    for (const c of now.checks.filter((x) => x.balance > 0)) await pay(c);
    expect((await getOrder(id)).status).toBe("completed");
  });

  it("a bill kept at close for its digital receipt takes no new item after a void: the item goes on a new open bill", async () => {
    const t = A.admin.token;
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    const [laksa, kopi] = bill1!.allocations.map((a) => a.line_id);
    // Bill 1 holds the laksa, Bill 2 the kopi; a receipt link is sent for Bill 2, then the kopi moves to a third bill.
    await call("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi!, check_ids: [bill2!.id] }] } });
    expect((await call("POST", `/v1/checks/${bill2!.id}/receipt/send`, { token: stationSession, body: { channel: "link" } })).status).toBe(200);
    const three = await call<Body>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [], add_checks: 1 } });
    const bill3 = three.body.data.checks[2]!;
    const moved = await call<Body>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi!, check_ids: [bill3.id] }] } });
    const payments: Record<string, string> = {};
    for (const c of moved.body.data.checks.filter((x) => x.balance > 0)) {
      const pid = randomUUID();
      payments[c.label] = pid;
      expect((await call("POST", `/v1/checks/${c.id}/payments`, { token: t, body: { payment_id: pid, tender_type_id: ids.card, amount: c.balance } })).status).toBe(200);
    }
    expect((await getOrder(snap.id)).status).toBe("completed");
    expect(laksa).toBeDefined();
    // Bill 2 is kept (its receipt link still opens) and is listed, closed with nothing to pay.
    expect(await db.sql`select index from checks where order_id = ${snap.id} order by index`).toEqual([{ index: 1 }, { index: 2 }, { index: 3 }]);
    expect((await call("POST", `/v1/payments/${payments["Bill 1"]}/void`, { token: t, body: { reason: "Wrong card" } })).status).toBe(200);
    const more = randomUUID();
    expect((await call("POST", `/v1/orders/${snap.id}/lines`, { token: t, body: { lines: [{ line_id: more, product_id: ids.teh, quantity: 1 }] } })).status).toBe(200);
    const now = await getOrder(snap.id);
    const holder = now.checks.find((c) => c.allocations.some((a) => a.line_id === more));
    expect(holder, JSON.stringify(now.checks.map((c) => [c.label, c.status, c.allocations.length]))).toBeDefined();
    expect([holder!.label, holder!.status, holder!.locked]).toEqual(["Bill 4", "open", false]);
    expect(await db.sql`select 1 from check_allocations where check_id = ${bill2!.id}`).toHaveLength(0);
    // Moving an item onto the closed bill is refused too.
    const onto = await call<Refusal>("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: more, check_ids: [bill2!.id] }] } });
    expect([onto.status, (onto.body as Refusal).message]).toEqual([422, "Items cannot be moved onto a paid bill"]);
    await call("POST", `/v1/orders/${snap.id}/fire`, { token: t, body: {} });
    for (const c of (await getOrder(snap.id)).checks.filter((x) => x.balance > 0)) expect((await call("POST", `/v1/checks/${c.id}/payments`, { token: t, body: { payment_id: randomUUID(), tender_type_id: ids.card, amount: c.balance } })).status).toBe(200);
    expect((await getOrder(snap.id)).status).toBe("completed");
  });

  it("a receipt is neither printed nor sent for a bill with nothing on it", async () => {
    const snap = await orderWithEmptyBill();
    const empty = snap.checks[1]!;
    const printed = await call<Refusal>("POST", `/v1/checks/${empty.id}/receipt/print`, { token: stationSession, body: {} });
    expect([printed.status, printed.body.message]).toEqual([409, "Bill 2 has nothing on it to print"]);
    const sent = await call<Refusal>("POST", `/v1/checks/${empty.id}/receipt/send`, { token: stationSession, body: { channel: "link" } });
    expect([sent.status, sent.body.message]).toEqual([409, "Bill 2 has nothing on it to send"]);
    expect(await db.sql`select 1 from print_jobs where check_id = ${empty.id}`).toHaveLength(0);
    expect(await db.sql`select 1 from digital_receipts where check_id = ${empty.id}`).toHaveLength(0);
    // The bill that holds the items still prints and sends.
    expect((await call("POST", `/v1/checks/${snap.checks[0]!.id}/receipt/print`, { token: stationSession, body: {} })).status).toBe(200);
    expect((await call("POST", `/v1/checks/${snap.checks[0]!.id}/receipt/send`, { token: stationSession, body: { channel: "link" } })).status).toBe(200);
  });

  it("a pre-bill waits for a move under way on the order, then sees the bill it empties", async () => {
    const snap = await orderWithEmptyBill();
    const [bill1, bill2] = snap.checks;
    const kopi = bill1!.allocations[1]!.line_id;
    const t = A.admin.token;
    await call("POST", `/v1/orders/${snap.id}/checks/allocate`, { token: t, body: { moves: [{ line_id: kopi, check_ids: [bill2!.id] }] } });
    // A move back to Bill 1 holds the order's row lock (as checks.allocate does) and commits a moment later.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const mover = db.sql.begin(async (tx) => {
      await tx`select id from orders where id = ${snap.id} for update`;
      locked();
      await held;
      await tx`update check_allocations set check_id = ${bill1!.id} where order_line_id = ${kopi}`;
      for (const b of [bill1!.id, bill2!.id]) await tx`update checks c set subtotal = s.base, discount_total = s.discount, fee_total = s.fee, tax_total = s.tax, total = s.total from (select coalesce(sum(base), 0)::int as base, coalesce(sum(discount), 0)::int as discount, coalesce(sum(fee), 0)::int as fee, coalesce(sum(tax), 0)::int as tax, coalesce(sum(total), 0)::int as total from check_allocations where check_id = ${b}) s where c.id = ${b}`;
    });
    await isLocked;
    const printing = call<Refusal>("POST", `/v1/orders/${snap.id}/prebill`, { token: stationSession, body: { check_id: bill2!.id } });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await mover;
    const res = await printing;
    expect([res.status, res.body.message]).toEqual([409, "Bill 2 has nothing on it to print"]);
    expect(await db.sql`select 1 from print_jobs where check_id = ${bill2!.id}`).toHaveLength(0);
  });
});
