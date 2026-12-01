import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * The last unsent line goes: a paid order completes, and a bumped one turns ready, by itself. An order whose kitchen
 * had bumped everything, or whose bills were all paid, waited only for its unsent (pending or held) lines; when the last
 * of them is removed (lines.void before sending, or a waiting QR round rejected) the register re-runs the same rules a
 * bump and a payment run, instead of leaving the order open in "fired" with nothing to send and nothing to pay.
 */

let db: TestDb;
let call: Call;
let w: World;
const ids = Object.fromEntries(["soup", "steak", "cake", "water", "menu", "area"].map((k) => [k, randomUUID()])) as Record<"soup" | "steak" | "cake" | "water" | "menu" | "area", string>;
const tables: string[] = [];

type Line = { id: string; product_id: string; status: string };
type Snap = { id: string; status: string; balance: number; lines: Line[]; checks: { id: string; balance: number }[] };
const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let nextTable = 0;
const openDineIn = async () => (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: tables[nextTable++], pax: 2 })).data.id;
const add = async (orderId: string, products: string[], extra: Record<string, unknown> = {}) => (await must<{ data: Snap }>("POST", `/v1/orders/${orderId}/lines`, w.pins.server, { lines: products.map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1, ...extra })) })).data;
const snap = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;
const payAll = async (orderId: string) => {
  const s = await snap(orderId);
  for (const ch of s.checks) if (ch.balance > 0) await must("POST", `/v1/checks/${ch.id}/payments`, w.pins.cashier, { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: ch.balance });
};
const bumpAll = async (orderId: string) => {
  const ts = (await must<{ data: { id: string; order_id: string; bumped_at: string | null }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server)).data.filter((t) => t.order_id === orderId && !t.bumped_at);
  for (const t of ts) await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
};
const voidLine = (orderId: string, lineId: string, body: Record<string, unknown> = {}) => must<{ data: Snap; events: { type: string }[] }>("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, w.pins.server, { reason_text: "Changed mind", ...body });
const fire = (orderId: string, body: Record<string, unknown> = {}) => must<{ data: Snap }>("POST", `/v1/orders/${orderId}/fire`, w.pins.server, body);
/** Move a line onto a bill of its own (By item), so the other bill can be paid without locking it. */
const ownBill = async (orderId: string, lineId: string) => {
  const s = await must<{ data: Snap }>("POST", `/v1/orders/${orderId}/checks/allocate`, w.pins.server, { moves: [], add_checks: 1 });
  const bill2 = s.data.checks[1]!.id;
  await must("POST", `/v1/orders/${orderId}/checks/allocate`, w.pins.server, { moves: [{ line_id: lineId, check_ids: [bill2] }] });
  return bill2;
};
const payBill = async (orderId: string, index: number) => {
  const ch = (await snap(orderId)).checks[index]!;
  return must<{ data: Snap }>("POST", `/v1/checks/${ch.id}/payments`, w.pins.cashier, { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: ch.balance });
};
const lineOf = (s: Snap, product: string) => s.lines.find((l) => l.product_id === product && l.status !== "voided")!;
const outletEvents = async (type: string) => (await must<{ data: { type: string; aggregate: { id: string }; payload: Record<string, unknown> }[] }>("GET", `/v1/outlets/${w.m.outletId}/events?types=${type}&limit=1000`, w.m.admin.token)).data;
/** A guest's QR round at the table, waiting for staff. */
async function waitingRound(table: string, products: string[]): Promise<string> {
  const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, w.m.admin.token, {});
  const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: `device-${randomUUID()}` }, idempotencyKey: null });
  const roundId = randomUUID();
  const r = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: roundId, lines: products.map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return roundId;
}

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  const t = w.m.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { course_names: ["Starters", "Mains", "Desserts"] });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  // Water has no tag: it goes to the kitchen printer and to no display.
  await must("POST", "/v1/products", t, { id: ids.water, name: "Water", price: 100 });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: w.m.brandId, name: "Dinner", sections: [{ name: "All", items: [ids.soup, ids.steak, ids.cake, ids.water, w.ids.laksa, w.ids.kopi].map((product_id) => ({ product_id })) }] });
  await must("PATCH", `/v1/channel-links/${w.ids.posLink}`, t, { menu_id: ids.menu });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  for (let i = 0; i < 16; i++) {
    const id = randomUUID();
    tables.push(id);
    await must("POST", "/v1/tables", t, { id, outlet_id: w.m.outletId, area_id: ids.area, name: String(i + 1) });
  }
  await must("POST", "/v1/channel-links", t, { id: randomUUID(), channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/display-destinations", t, { id: randomUUID(), outlet_id: w.m.outletId, name: "Hot line", include_tags: ["kitchen"] });
});
afterAll(async () => {
  await db?.drop();
});

describe("the held Desserts removed after the kitchen bumped the rest", () => {
  it("an unpaid order turns ready, with order.status_changed", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.soup, ids.steak, ids.cake]);
    await fire(id, { hold_later: true });
    await fire(id, { course_no: 2 });
    await bumpAll(id);
    expect((await snap(id)).status).toBe("fired");
    const r = await voidLine(id, lineOf(s, ids.cake).id);
    expect(r.data.status).toBe("ready");
    expect((await outletEvents("order.status_changed")).filter((e) => e.aggregate.id === id).map((e) => e.payload)).toEqual([{ from: "fired", to: "ready", note: null }]);
  });

  it("with the whole bill paid the held line is locked by the payment: the void is refused, and the order waits as before", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.soup, ids.steak, ids.cake]);
    await fire(id, { hold_later: true });
    await payAll(id);
    await bumpAll(id);
    const r = await call<{ code: string; details?: Record<string, unknown> }>("POST", `/v1/orders/${id}/lines/${lineOf(s, ids.cake).id}/void`, { token: w.pins.manager, body: { reason_text: "x" } });
    expect(r.status).toBe(422);
    expect(r.body.details?.invariant).toBe("check_locked_by_payment");
    expect((await snap(id)).status).toBe("fired");
  });

  it("with the rest paid on its own bill, the order completes", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.soup, ids.steak, ids.cake]);
    await ownBill(id, lineOf(s, ids.cake).id);
    await fire(id, { hold_later: true });
    await fire(id, { course_no: 2 });
    await payBill(id, 0);
    await bumpAll(id);
    expect((await snap(id)).status).toBe("fired");
    const r = await voidLine(id, lineOf(s, ids.cake).id);
    expect(r.data.status).toBe("completed");
    expect(r.data.balance).toBe(0);
    expect((await outletEvents("order.completed")).some((e) => e.aggregate.id === id)).toBe(true);
  });

  it("removing part of the held line leaves the rest held: nothing changes", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.soup]);
    const cake = (await must<{ data: Snap }>("POST", `/v1/orders/${id}/lines`, w.pins.server, { lines: [{ line_id: randomUUID(), product_id: ids.cake, quantity: 2 }] })).data;
    await fire(id, { hold_later: true });
    await bumpAll(id);
    const r = await voidLine(id, lineOf(cake, ids.cake).id, { quantity: 1 });
    expect(r.data.status).toBe("fired");
    expect(s.lines.length).toBe(1);
  });
});

describe("a pending line removed before it is sent", () => {
  it("the order paid for the rest completes, and an unpaid one bumped turns ready", async () => {
    const paid = await openDineIn();
    const s = await add(paid, [ids.soup, ids.steak]);
    await ownBill(paid, lineOf(s, ids.steak).id);
    await fire(paid, { line_ids: [lineOf(s, ids.soup).id] });
    await payBill(paid, 0);
    await bumpAll(paid);
    expect((await voidLine(paid, lineOf(s, ids.steak).id)).data.status).toBe("completed");

    const unpaid = await openDineIn();
    const u = await add(unpaid, [ids.soup, ids.steak]);
    await fire(unpaid, { line_ids: [lineOf(u, ids.soup).id] });
    await bumpAll(unpaid);
    expect((await voidLine(unpaid, lineOf(u, ids.steak).id)).data.status).toBe("ready");
  });

  it("an order with nothing ever sent stays open", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.soup, ids.steak]);
    await voidLine(id, lineOf(s, ids.soup).id);
    expect((await voidLine(id, lineOf(s, ids.steak).id)).data.status).toBe("open");
  });

  it("an order whose sent lines reached no display is not made ready: only a bump says the kitchen is done", async () => {
    const id = await openDineIn();
    const s = await add(id, [ids.water, ids.steak]);
    await fire(id, { line_ids: [lineOf(s, ids.water).id] });
    expect(await db.sql`select 1 from kitchen_tickets where order_id = ${id}`).toHaveLength(0);
    expect((await voidLine(id, lineOf(s, ids.steak).id)).data.status).toBe("fired");
  });
});

describe("a line held by hand, courses or not", () => {
  it("a takeaway paid for the rest completes when its hand-held line is removed", async () => {
    const id = (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "Bag" })).data.id;
    const s = (await must<{ data: Snap }>("POST", `/v1/orders/${id}/lines`, w.pins.server, { lines: [{ line_id: randomUUID(), product_id: w.ids.laksa, quantity: 1 }, { line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1, hold: true }] })).data;
    const kopi = lineOf(s, w.ids.kopi);
    await ownBill(id, kopi.id);
    await fire(id);
    await payBill(id, 0);
    await bumpAll(id);
    expect((await snap(id)).status).toBe("fired");
    expect((await voidLine(id, kopi.id)).data.status).toBe("completed");
  });

  it("a dine-in line with no course held by hand: removing it makes the bumped order ready", async () => {
    const id = await openDineIn();
    const s = (await must<{ data: Snap }>("POST", `/v1/orders/${id}/lines`, w.pins.server, { lines: [{ line_id: randomUUID(), product_id: w.ids.laksa, quantity: 1 }, { line_id: randomUUID(), product_id: w.ids.laksa, quantity: 1, hold: true }] })).data;
    await fire(id);
    await bumpAll(id);
    expect((await voidLine(id, s.lines.find((l) => l.status === "held")!.id)).data.status).toBe("ready");
  });
});

describe("a QR round waiting for staff rejected", () => {
  it("the bumped order it held back turns ready", async () => {
    const id = await openDineIn();
    await add(id, [ids.soup]);
    await fire(id);
    const roundId = await waitingRound(tables[nextTable - 1]!, [ids.steak]);
    await bumpAll(id);
    expect((await snap(id)).status).toBe("fired");
    const r = await must<{ data: Snap }>("POST", `/v1/rounds/${roundId}/reject`, w.pins.server, { reason: "Kitchen closed" });
    expect(r.data.status).toBe("ready");
  });
});
