import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, orderHelpers, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * `lines.add` with `merge` (the POS sends it): tapping the same item again raises the quantity of the one line already
 * on the order ("5 × Kopi"), instead of adding a line per tap. Only the same item merges: same product, pending or held
 * as the new line would be, same seat, course, notes and choices; never a sent line, an open price, a guest's QR item, or
 * an order that has a payment. Without the flag every line is a new line, as before.
 */

let db: TestDb;
let call: Call;
let w: World;
let h: ReturnType<typeof orderHelpers>;
const ids = Object.fromEntries(["burger", "cheese", "onion", "extras", "qrLink", "area", "table", "table2"].map((k) => [k, randomUUID()])) as Record<"burger" | "cheese" | "onion" | "extras" | "qrLink" | "area" | "table" | "table2", string>;

type Line = { id: string; product_id: string; status: string; quantity: number; seat_no: number | null; course_no?: number | null; round_id: string | null };
type Res = { data: { id: string; version: number; lines: Line[] }; events: { type: string }[]; merged?: Record<string, string>; code?: string };

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const takeaway = async () => {
  const o = await h.open(w.pins.server);
  expect(o.status).toBe(201);
  return o.body.data.id;
};
/** Adds the lines in one request, with `merge` unless `merge: false`; each line gets its own id. */
const add = async (orderId: string, lines: Record<string, unknown>[], merge = true) => {
  const withIds = lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l }));
  const r = await call<Res>("POST", `/v1/orders/${orderId}/lines`, { token: w.pins.server, body: { lines: withIds, ...(merge && { merge: true }) } });
  return { status: r.status, body: r.body, ids: withIds.map((l) => l.line_id) };
};
const live = (r: { body: Res }) => r.body.data.lines.filter((l) => l.status !== "voided");
const snap = async (orderId: string) => (await must<Res>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  h = orderHelpers(call, w);
  const t = w.m.admin.token;
  await must("POST", "/v1/products", t, { id: ids.cheese, name: "Extra cheese", price: 150, kind: "component" });
  await must("POST", "/v1/products", t, { id: ids.onion, name: "No onion", price: 0, kind: "component" });
  await must("POST", "/v1/modifier-groups", t, { id: ids.extras, name: "Extras", min_select: 0, max_select: 2, max_per_modifier: 2, options: [{ product_id: ids.cheese }, { product_id: ids.onion }] });
  await must("POST", "/v1/products", t, { id: ids.burger, name: "Burger", price: 1650, modifier_group_ids: [ids.extras] });
  await must("POST", "/v1/menus", t, { id: randomUUID(), brand_id: w.m.brandId, name: "M2", sections: [{ name: "All", items: [w.ids.laksa, w.ids.kopi, w.ids.openItem, ids.burger].map((product_id) => ({ product_id })) }] }).then((m) => must("PATCH", `/v1/channel-links/${w.ids.posLink}`, t, { menu_id: (m as { data: { id: string } }).data.id }));
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  await must("POST", "/v1/tables", t, { id: ids.table, outlet_id: w.m.outletId, area_id: ids.area, name: "1" });
  await must("POST", "/v1/tables", t, { id: ids.table2, outlet_id: w.m.outletId, area_id: ids.area, name: "2" });
});
afterAll(async () => {
  await db?.drop();
});

describe("lines.add with merge", () => {
  it("without the flag every add is a new line, as before", async () => {
    const id = await takeaway();
    await add(id, [{ product_id: w.ids.kopi }], false);
    const r = await add(id, [{ product_id: w.ids.kopi }], false);
    expect(live(r)).toHaveLength(2);
    expect(r.body.merged).toBeUndefined();
    expect(r.body.events.map((e) => e.type)).toContain("line.added");
  });

  it("the same item again raises the quantity of its line, says which line it joined, and emits line.updated", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    expect(first.body.merged).toEqual({});
    const second = await add(id, [{ product_id: w.ids.kopi, quantity: 2 }]);
    expect(second.status).toBe(200);
    expect(live(second)).toEqual([expect.objectContaining({ id: first.ids[0], quantity: 3 })]);
    expect(second.body.merged).toEqual({ [second.ids[0]!]: first.ids[0] });
    const types = second.body.events.map((e) => e.type);
    expect(types).toContain("line.updated");
    expect(types).not.toContain("line.added");
  });

  it("lines of one request merge with each other, and a different item stays its own line", async () => {
    const id = await takeaway();
    const r = await add(id, [{ product_id: w.ids.kopi }, { product_id: w.ids.laksa }, { product_id: w.ids.kopi }]);
    expect(live(r).map((l) => [l.product_id, l.quantity])).toEqual([
      [w.ids.kopi, 2],
      [w.ids.laksa, 1],
    ]);
    expect(r.body.merged).toEqual({ [r.ids[2]!]: r.ids[0] });
  });

  it("a line sent to the kitchen is never raised: an add after Send starts a new line", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    expect((await h.fire(w.pins.server, id)).status).toBe(200);
    const r = await add(id, [{ product_id: w.ids.kopi }]);
    expect(r.body.merged).toEqual({});
    expect(live(r).map((l) => [l.id, l.status, l.quantity])).toEqual([
      [first.ids[0], "fired", 1],
      [r.ids[0], "pending", 1],
    ]);
  });

  it("merges a held line only with a held line", async () => {
    const id = await takeaway();
    const held = await add(id, [{ product_id: w.ids.kopi, hold: true }]);
    const pending = await add(id, [{ product_id: w.ids.kopi }]);
    expect(live(pending)).toHaveLength(2);
    const again = await add(id, [{ product_id: w.ids.kopi, hold: true }]);
    expect(again.body.merged).toEqual({ [again.ids[0]!]: held.ids[0] });
    expect(live(again).find((l) => l.id === held.ids[0])).toMatchObject({ status: "held", quantity: 2 });
  });

  it("a different seat or note is a different line; the same seat and note merge", async () => {
    const id = await takeaway();
    const a = await add(id, [{ product_id: w.ids.kopi, seat_no: 1, notes: "Less sweet" }]);
    expect(live(await add(id, [{ product_id: w.ids.kopi, seat_no: 2, notes: "Less sweet" }]))).toHaveLength(2);
    expect(live(await add(id, [{ product_id: w.ids.kopi, seat_no: 1 }]))).toHaveLength(3);
    const same = await add(id, [{ product_id: w.ids.kopi, seat_no: 1, notes: "Less sweet" }]);
    expect(same.body.merged).toEqual({ [same.ids[0]!]: a.ids[0] });
    expect(live(same)).toHaveLength(3);
  });

  it("choices merge only when they are the same set, in any order", async () => {
    const id = await takeaway();
    const both = [{ group_id: ids.extras, product_id: ids.cheese }, { group_id: ids.extras, product_id: ids.onion }];
    const a = await add(id, [{ product_id: ids.burger, modifiers: both }]);
    const reversed = await add(id, [{ product_id: ids.burger, modifiers: [...both].reverse() }]);
    expect(reversed.body.merged).toEqual({ [reversed.ids[0]!]: a.ids[0] });
    expect(live(await add(id, [{ product_id: ids.burger, modifiers: [both[0]] }]))).toHaveLength(2);
    expect(live(await add(id, [{ product_id: ids.burger }]))).toHaveLength(3);
    expect(live(await add(id, [{ product_id: ids.burger, modifiers: [{ ...both[0]!, quantity: 2 }] }]))).toHaveLength(4);
  });

  it("an open price never merges", async () => {
    const o = await h.open(w.pins.manager);
    const id = o.body.data.id;
    const r1 = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.manager, body: { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.openItem, quantity: 1, open_price: 500 }] } });
    const r2 = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.manager, body: { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.openItem, quantity: 1, open_price: 500 }] } });
    expect(r1.status).toBe(200);
    expect(r2.body.merged).toEqual({});
    expect(live(r2)).toHaveLength(2);
  });

  it("courses: the same item in another course is a different line", async () => {
    const t = w.m.admin.token;
    await must("PATCH", "/v1/merchant/settings", t, { course_names: ["Starters", "Mains"] });
    try {
      const o = await must<Res>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: ids.table2, pax: 2 });
      const id = o.data.id;
      const a = await add(id, [{ product_id: w.ids.laksa, course_no: 1 }]);
      expect(live(await add(id, [{ product_id: w.ids.laksa, course_no: 2 }]))).toHaveLength(2);
      const same = await add(id, [{ product_id: w.ids.laksa, course_no: 1 }]);
      expect(same.body.merged).toEqual({ [same.ids[0]!]: a.ids[0] });
      await must("POST", `/v1/orders/${id}/cancel`, w.pins.manager, { reason: "test" });
    } finally {
      await must("PATCH", "/v1/merchant/settings", t, { course_names: [] });
    }
  });

  it("a guest's QR item is never raised by staff", async () => {
    const t = w.m.admin.token;
    await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: w.ids.menu, hold_orders: true });
    const orderId = (await must<Res>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: ids.table, pax: 2 })).data.id;
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${ids.table}/qr/rotate`, t, {});
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: `device-${randomUUID()}` }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const round = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const r = await add(orderId, [{ product_id: w.ids.kopi }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.merged).toEqual({});
    expect(live(r).filter((l) => l.product_id === w.ids.kopi)).toHaveLength(2);
  });

  it("a merged add takes the daily cap as a new line would, and a refused one leaves the line as it was", async () => {
    const cap = await call("POST", "/v1/stock/daily-cap", { token: w.pins.manager, body: { outlet_id: w.m.outletId, product_id: w.ids.laksa, quantity: 2 } });
    expect(cap.status).toBe(200);
    try {
      const id = await takeaway();
      await add(id, [{ product_id: w.ids.laksa }]);
      expect(live(await add(id, [{ product_id: w.ids.laksa }]))).toEqual([expect.objectContaining({ quantity: 2 })]);
      const over = await add(id, [{ product_id: w.ids.laksa }]);
      expect([over.status, over.body.code]).toEqual([422, "unavailable"]);
      expect((await snap(id)).lines.filter((l) => l.status !== "voided")).toEqual([expect.objectContaining({ quantity: 2 })]);
      // Undo of a merged tap lowers the line by what the tap added, and gives the cap back.
      const line = (await snap(id)).lines[0]!;
      const undo = await call<Res>("POST", `/v1/orders/${id}/lines/${line.id}/void`, { token: w.pins.server, body: { quantity: 1, reason_text: "Undo" } });
      expect(undo.status).toBe(200);
      expect(live(undo)).toEqual([expect.objectContaining({ id: line.id, quantity: 1 })]);
      expect(live(await add(id, [{ product_id: w.ids.laksa }]))).toEqual([expect.objectContaining({ id: line.id, quantity: 2 })]);
    } finally {
      await call("POST", "/v1/stock/daily-cap", { token: w.pins.manager, body: { outlet_id: w.m.outletId, product_id: w.ids.laksa, quantity: null } });
    }
  });

  it("a partial void of a merged line keeps the merged taps on the line, not on the voided remnant", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    const second = await add(id, [{ product_id: w.ids.kopi }]);
    const undo = await call<Res>("POST", `/v1/orders/${id}/lines/${first.ids[0]}/void`, { token: w.pins.server, body: { quantity: 1, reason_text: "Undo" } });
    expect(undo.status).toBe(200);
    const lines = undo.body.data.lines as (Line & { merged_line_ids: string[] })[];
    expect(lines.find((l) => l.id === first.ids[0])!.merged_line_ids).toEqual([second.ids[0]]);
    expect(lines.filter((l) => l.status === "voided").map((l) => l.merged_line_ids)).toEqual([[]]);
  });

  it("an order with a payment never has a line raised", async () => {
    const s = await h.orderWith(w.pins.cashier, [{ product_id: w.ids.kopi }, { product_id: w.ids.laksa }]);
    const paid = await h.pay(w.pins.cashier, s.checks[0]!.id, { tender_type_id: w.ids.card, amount: 100 });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const r = await add(s.id, [{ product_id: w.ids.kopi }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.merged).toEqual({});
    expect(live(r).filter((l) => l.product_id === w.ids.kopi)).toHaveLength(2);
  });

  it("two tills adding the same item at once end with one line of 2: none lost, none doubled", async () => {
    // The same staff member, signed in on the second till too.
    const serverStation2 = (await must<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", w.station2Token, { pin: "444444" })).data.session_token;
    for (let round = 0; round < 5; round++) {
      const id = await takeaway();
      const body = () => ({ merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }] });
      const [a, b] = await Promise.all([call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body: body() }), call<Res>("POST", `/v1/orders/${id}/lines`, { token: serverStation2, body: body() })]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const lines = (await snap(id)).lines.filter((l) => l.status !== "voided");
      expect(lines).toEqual([expect.objectContaining({ product_id: w.ids.kopi, quantity: 2 })]);
    }
  });

  it("a line named by a discount or comp applied to chosen lines is never raised: the add is a new line, outside the comp", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    const comp = await call<Res>("POST", `/v1/orders/${id}/adjustments`, { token: w.pins.manager, body: { application_id: randomUUID(), rule_key: "seed:staff-meal", reason: "Lunch", line_ids: [first.ids[0]] } });
    expect(comp.status, JSON.stringify(comp.body)).toBe(200);
    const r = await add(id, [{ product_id: w.ids.kopi }]);
    expect(r.body.merged).toEqual({});
    expect(live(r).map((l) => [l.id, l.quantity])).toEqual([
      [first.ids[0], 1],
      [r.ids[0], 1],
    ]);
    // A comp applied to the whole order names no line: it covers a new line anyway, so the line is raised as before.
    const order = await takeaway();
    const a = await add(order, [{ product_id: w.ids.kopi }]);
    expect((await call("POST", `/v1/orders/${order}/adjustments`, { token: w.pins.manager, body: { application_id: randomUUID(), rule_key: "seed:staff-meal", reason: "Lunch" } })).status).toBe(200);
    const again = await add(order, [{ product_id: w.ids.kopi }]);
    expect(again.body.merged).toEqual({ [again.ids[0]!]: a.ids[0] });
  });

  it("a removed comp no longer keeps its line from being raised", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    const app = randomUUID();
    expect((await call("POST", `/v1/orders/${id}/adjustments`, { token: w.pins.manager, body: { application_id: app, rule_key: "seed:staff-meal", reason: "Lunch", line_ids: [first.ids[0]] } })).status).toBe(200);
    const removed = await call("DELETE", `/v1/orders/${id}/adjustments/${app}`, { token: w.pins.manager, body: { reason: "Wrong line" } });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const r = await add(id, [{ product_id: w.ids.kopi }]);
    expect(r.body.merged).toEqual({ [r.ids[0]!]: first.ids[0] });
  });

  it("a line of an order split into bills is never raised", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }, { product_id: w.ids.laksa }]);
    const split = await call("POST", `/v1/orders/${id}/checks/split-even`, { token: w.pins.manager, body: { n: 2 } });
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    const r = await add(id, [{ product_id: w.ids.kopi }]);
    expect(r.body.merged).toEqual({});
    expect(live(r).filter((l) => l.product_id === w.ids.kopi).map((l) => [l.id, l.quantity])).toEqual([
      [first.ids[0], 1],
      [r.ids[0], 1],
    ]);
  });

  it("the same choices at another price than the line's are a new line", async () => {
    const id = await takeaway();
    const cheese = [{ group_id: ids.extras, product_id: ids.cheese }];
    const a = await add(id, [{ product_id: ids.burger, modifiers: cheese }]);
    await must("PATCH", `/v1/products/${ids.cheese}`, w.m.admin.token, { price: 200 });
    try {
      const r = await add(id, [{ product_id: ids.burger, modifiers: cheese }]);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.merged).toEqual({});
      expect(live(r).map((l) => [l.id, l.quantity])).toEqual([
        [a.ids[0], 1],
        [r.ids[0], 1],
      ]);
    } finally {
      await must("PATCH", `/v1/products/${ids.cheese}`, w.m.admin.token, { price: 150 });
    }
  });

  it("a line is raised only by the staff member who added it: another's tap is a line of its own", async () => {
    const id = await takeaway();
    const mine = await add(id, [{ product_id: w.ids.kopi }]);
    const theirs = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.cashier, body: { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }] } });
    expect(theirs.status).toBe(200);
    expect(theirs.body.merged).toEqual({});
    expect(live({ body: theirs.body })).toHaveLength(2);
    const again = await add(id, [{ product_id: w.ids.kopi }]);
    expect(again.body.merged).toEqual({ [again.ids[0]!]: mine.ids[0] });
    expect(live(again).map((l) => l.quantity)).toEqual([2, 1]);
  });

  it("a merged add sent again, by another signed-in user or under a new key, raises the line once and answers as the first time", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    const body = { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }] };
    const once = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body });
    expect(once.body.merged).toEqual({ [body.lines[0]!.line_id]: first.ids[0] });
    for (const replay of [{ token: w.pins.cashier }, { token: w.pins.server, idempotencyKey: randomUUID() }]) {
      const r = await call<Res>("POST", `/v1/orders/${id}/lines`, { ...replay, body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.merged).toEqual(once.body.merged);
      expect(r.body.events).toEqual([]);
      expect(r.body.data.version).toBe(once.body.data.version);
      expect(live(r).map((l) => [l.id, l.quantity])).toEqual([[first.ids[0], 2]]);
    }
    // A request partly new is not a repeat: refused, nothing added; each line sent again on its own lands once.
    const fresh = randomUUID();
    const mixed = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.cashier, body: { merge: true, lines: [...body.lines, { line_id: fresh, product_id: w.ids.laksa, quantity: 1 }] } });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(409);
    expect(mixed.body).toMatchObject({ code: "state_conflict", details: { reason: "lines_already_added" } });
    expect((await snap(id)).lines.map((l) => [l.id, l.quantity])).toEqual([[first.ids[0], 2]]);
  });

  // A replay with no stored answer: another signed-in user, or a new idempotency key.
  const replays = () => [{ token: w.pins.cashier }, { token: w.pins.server, idempotencyKey: randomUUID() }];

  it("a request whose lines merged with each other, sent again, adds nothing and answers as the first time", async () => {
    const id = await takeaway();
    const body = { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }, { line_id: randomUUID(), product_id: w.ids.kopi, quantity: 2 }] };
    const once = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body });
    expect(once.body.merged).toEqual({ [body.lines[1]!.line_id]: body.lines[0]!.line_id });
    expect(live(once).map((l) => [l.id, l.quantity])).toEqual([[body.lines[0]!.line_id, 3]]);
    expect((once.body.data.lines[0] as Line & { merged_line_ids: string[] }).merged_line_ids).toEqual([body.lines[1]!.line_id]);
    for (const replay of replays()) {
      const r = await call<Res>("POST", `/v1/orders/${id}/lines`, { ...replay, body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.merged).toEqual(once.body.merged);
      expect(r.body.events).toEqual([]);
      expect(r.body.data.version).toBe(once.body.data.version);
      expect(live(r).map((l) => [l.id, l.quantity])).toEqual([[body.lines[0]!.line_id, 3]]);
    }
  });

  it("a request that added a line and merged another, sent again, adds nothing; another product or quantity is refused", async () => {
    const id = await takeaway();
    const first = await add(id, [{ product_id: w.ids.kopi }]);
    const body = { merge: true, lines: [{ line_id: randomUUID(), product_id: w.ids.laksa, quantity: 1 }, { line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 }] };
    const once = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body });
    expect(once.body.merged).toEqual({ [body.lines[1]!.line_id]: first.ids[0] });
    const after = [
      [first.ids[0], 2],
      [body.lines[0]!.line_id, 1],
    ];
    for (const replay of replays()) {
      const r = await call<Res>("POST", `/v1/orders/${id}/lines`, { ...replay, body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.merged).toEqual(once.body.merged);
      expect(r.body.data.version).toBe(once.body.data.version);
      expect(live(r).map((l) => [l.id, l.quantity])).toEqual(after);
    }
    for (const changed of [{ ...body, lines: [body.lines[0]!, { ...body.lines[1]!, quantity: 2 }] }, { ...body, lines: [{ ...body.lines[0]!, product_id: w.ids.kopi }, body.lines[1]!] }]) {
      const r = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.cashier, body: changed });
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body).toMatchObject({ code: "state_conflict", details: { reason: "lines_already_added" } });
    }
    expect((await snap(id)).lines.map((l) => [l.id, l.quantity])).toEqual(after);
  });

  it("a refused repeat sent again line by line (as a till splits a refused batch) adds each item once", async () => {
    const id = await takeaway();
    const x = randomUUID();
    const y = randomUUID();
    await must("POST", `/v1/orders/${id}/lines`, w.pins.server, { merge: true, lines: [{ line_id: x, product_id: w.ids.kopi, quantity: 1 }, { line_id: y, product_id: w.ids.kopi, quantity: 1 }] });
    const z = randomUUID();
    const batch = [{ line_id: x, product_id: w.ids.kopi, quantity: 1 }, { line_id: y, product_id: w.ids.kopi, quantity: 1 }, { line_id: z, product_id: w.ids.kopi, quantity: 1 }];
    const r = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body: { merge: true, lines: batch } });
    expect(r.status).toBe(409);
    for (const one of batch) expect((await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body: { merge: true, lines: [one] } })).status).toBe(200);
    expect((await snap(id)).lines.map((l) => [l.id, l.quantity])).toEqual([[x, 3]]);
  });
});
