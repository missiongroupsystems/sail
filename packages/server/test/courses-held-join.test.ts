import { randomUUID } from "node:crypto";
import type { OrderCourse } from "@sail/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * A line that joins a held course starts held. Once a course is held (by `orders.fire {hold_later}` or `courses.hold`),
 * an unsent line that enters it, added by staff (`lines.add`), moved into it (`lines.update` with `course_no`) or
 * accepted with a guest's QR round by staff, is held with it: a plain send never takes one main alone to the kitchen under
 * '-- Mains --' while the same ticket still says 'Held: Mains'. An explicit `hold` in the request wins. A line moved out
 * keeps its status: the register cannot tell a line held by hand from one held with its course. A guest's round sent
 * at once (hold orders off) is the exception: no staff step sees it, so it goes to the kitchen whole.
 */

let db: TestDb;
let call: Call;
let w: World;
const KEYS = ["soup", "steak", "cake", "menu", "area", "qrLink", "hot"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tables: string[] = [];

type Line = { id: string; product_id: string; status: string; course_no?: number | null };
type Snap = { id: string; status: string; lines: Line[]; courses?: OrderCourse[] };
type Res = { data: Snap; code?: string; details?: Record<string, unknown> };

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let nextTable = 0;
const openDineIn = async () => (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: tables[nextTable++], pax: 2 })).data.id;
const add = async (orderId: string, lines: Record<string, unknown>[]) => {
  const withIds = lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l }));
  const r = await must<Res>("POST", `/v1/orders/${orderId}/lines`, w.pins.server, { lines: withIds });
  return { res: r, ids: withIds.map((l) => l.line_id as string) };
};
const update = (orderId: string, lineId: string, body: Record<string, unknown>) => must<Res>("PATCH", `/v1/orders/${orderId}/lines/${lineId}`, w.pins.server, body);
const fire = (orderId: string, body: Record<string, unknown> = {}) => call<Res>("POST", `/v1/orders/${orderId}/fire`, { token: w.pins.server, body });
const snap = async (orderId: string) => (await must<Res>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;
const statusOf = (s: Snap, lineId: string) => s.lines.find((l) => l.id === lineId)?.status;
const courseCounts = (s: Snap, n: number) => s.courses?.find((c) => c.course_no === n)?.counts;
const ticketLines = async (orderId: string) => (await must<{ data: { order_id: string; lines: { order_line_id: string }[] }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server)).data.filter((t) => t.order_id === orderId).map((t) => t.lines.map((l) => l.order_line_id));

/** A guest's round at the table; it waits for staff while the QR link holds orders, else it is sent at once. */
async function guestRound(table: string, products: string[]): Promise<{ roundId: string; lineIds: string[]; guest: string }> {
  const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, w.m.admin.token, {});
  const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: `device-${randomUUID()}` }, idempotencyKey: null });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const roundId = randomUUID();
  const lineIds = products.map(() => randomUUID());
  const r = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: roundId, lines: products.map((product_id, i) => ({ line_id: lineIds[i], product_id, quantity: 1 })) } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { roundId, lineIds, guest: session.body.data.guest_token };
}
const guestStatus = async (guest: string, lineId: string) => (await must<{ data: { lines: { id: string; status: string }[] } }>("GET", "/v1/guest/order", guest)).data.lines.find((l) => l.id === lineId)?.status;

/** Starters sent, Mains and Desserts held: the order the cases below start from. */
async function heldLater() {
  const id = await openDineIn();
  const { ids: [soup, steak, cake] } = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }]);
  const r = await fire(id, { hold_later: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { id, table: tables[nextTable - 1]!, soup: soup!, steak: steak!, cake: cake! };
}

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  const t = w.m.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { course_names: ["Starters", "Mains", "Desserts"] });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: w.m.brandId, name: "Dinner", sections: [{ name: "All", items: [ids.soup, ids.steak, ids.cake, w.ids.laksa].map((product_id) => ({ product_id })) }] });
  await must("PATCH", `/v1/channel-links/${w.ids.posLink}`, t, { menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  for (let i = 0; i < 24; i++) {
    const id = randomUUID();
    tables.push(id);
    await must("POST", "/v1/tables", t, { id, outlet_id: w.m.outletId, area_id: ids.area, name: String(i + 1) });
  }
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: w.m.outletId, name: "Hot line", is_default: true });
});
afterAll(async () => {
  await db?.drop();
});

describe("lines.add into a held course", () => {
  it("another main added after hold_later starts held, and a plain send leaves it with the other main", async () => {
    const o = await heldLater();
    const { res, ids: [steak2] } = await add(o.id, [{ product_id: ids.steak }]);
    // The answer says so at once: the line and its course's counts.
    expect(statusOf(res.data, steak2!)).toBe("held");
    expect(courseCounts(res.data, 2)).toEqual({ pending: 0, held: 2, sent: 0, ready: 0 });
    const added = (await must<{ data: { type: string; payload: Record<string, unknown> }[] }>("GET", `/v1/outlets/${w.m.outletId}/events?types=line.added&limit=1000`, w.m.admin.token)).data.find((e) => e.payload.line_id === steak2);
    expect(added?.payload.held).toBe(true);
    const plain = await fire(o.id);
    expect(plain.status).toBe(409);
    expect(plain.body.details?.reason).toBe("nothing_to_send");
    expect(statusOf(await snap(o.id), steak2!)).toBe("held");
  });

  it("sending Mains sends both mains together, on one ticket", async () => {
    const o = await heldLater();
    const { ids: [steak2] } = await add(o.id, [{ product_id: ids.steak }]);
    const r = await fire(o.id, { course_no: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statusOf(r.body.data, o.steak)).toBe("fired");
    expect(statusOf(r.body.data, steak2!)).toBe("fired");
    expect((await ticketLines(o.id)).find((t) => t.includes(o.steak))?.sort()).toEqual([o.steak, steak2].sort());
  });

  it("courses.release puts the joined line back to pending with the rest of its course", async () => {
    const o = await heldLater();
    const { ids: [steak2] } = await add(o.id, [{ product_id: ids.steak }]);
    const r = await must<Res>("POST", `/v1/orders/${o.id}/courses/2/release`, w.pins.server, {});
    expect([statusOf(r.data, o.steak), statusOf(r.data, steak2!)]).toEqual(["pending", "pending"]);
  });

  it("a line added to a course with no held line stays pending, as does one with hold: false", async () => {
    const o = await heldLater();
    const { res, ids: [soup2, steak2] } = await add(o.id, [{ product_id: ids.soup }, { product_id: ids.steak, hold: false }]);
    expect(statusOf(res.data, soup2!)).toBe("pending");
    expect(statusOf(res.data, steak2!)).toBe("pending");
  });

  it("in one request, a line joins a course held by an earlier line of the same request", async () => {
    const id = await openDineIn();
    const { res, ids: [held, joined, soup] } = await add(id, [{ product_id: ids.steak, hold: true }, { product_id: ids.steak }, { product_id: ids.soup }]);
    expect([statusOf(res.data, held!), statusOf(res.data, joined!), statusOf(res.data, soup!)]).toEqual(["held", "held", "pending"]);
    expect(courseCounts(res.data, 2)).toEqual({ pending: 0, held: 2, sent: 0, ready: 0 });
    // In request order: a line before the held one is not held by it.
    const second = await add(id, [{ product_id: ids.cake }, { product_id: ids.cake, hold: true }]);
    expect(second.ids.map((l) => statusOf(second.res.data, l))).toEqual(["pending", "held"]);
  });

  it("a line with no course stays pending", async () => {
    const o = await heldLater();
    const { res, ids: [laksa] } = await add(o.id, [{ product_id: w.ids.laksa }]);
    expect(statusOf(res.data, laksa!)).toBe("pending");
  });

  it("a takeaway is untouched: a hand-held line does not hold the next one", async () => {
    const id = (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "Bag" })).data.id;
    const { ids: [steak1] } = await add(id, [{ product_id: ids.steak, hold: true }]);
    const { res, ids: [steak2] } = await add(id, [{ product_id: ids.steak }]);
    expect([statusOf(res.data, steak1!), statusOf(res.data, steak2!)]).toEqual(["held", "pending"]);
  });
});

describe("lines.update moving a line between courses", () => {
  it("a pending line moved into a held course is held at once", async () => {
    const o = await heldLater();
    const { ids: [soup2] } = await add(o.id, [{ product_id: ids.soup }]);
    const r = await update(o.id, soup2!, { course_no: 2 });
    expect(statusOf(r.data, soup2!)).toBe("held");
    expect(courseCounts(r.data, 2)).toEqual({ pending: 0, held: 2, sent: 0, ready: 0 });
  });

  it("an explicit hold: false wins", async () => {
    const o = await heldLater();
    const { ids: [soup2] } = await add(o.id, [{ product_id: ids.soup }]);
    const r = await update(o.id, soup2!, { course_no: 2, hold: false });
    expect(statusOf(r.data, soup2!)).toBe("pending");
  });

  it("a held line moved out keeps its status (a hand-held line and a course-held line look the same)", async () => {
    const o = await heldLater();
    const r = await update(o.id, o.steak, { course_no: 1 });
    expect(statusOf(r.data, o.steak)).toBe("held");
    const none = await update(o.id, o.cake, { course_no: null });
    expect(statusOf(none.data, o.cake)).toBe("held");
  });

  it("a pending line moved into a course with no held line stays pending", async () => {
    const id = await openDineIn();
    const { ids: [soup, steak] } = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    const r = await update(id, soup!, { course_no: 2 });
    expect([statusOf(r.data, soup!), statusOf(r.data, steak!)]).toEqual(["pending", "pending"]);
  });

  it("a change that leaves the course alone does not hold a pending line of a held course", async () => {
    const o = await heldLater();
    const { ids: [steak2] } = await add(o.id, [{ product_id: ids.steak, hold: false }]);
    const r = await update(o.id, steak2!, { notes: "Rare", course_no: 2 });
    expect(statusOf(r.data, steak2!)).toBe("pending");
  });
});

describe("a guest's round accepted into a held course", () => {
  it("accepted without hold_later: its main stays held with the order's Mains and its starter goes; the phone reads held", async () => {
    const o = await heldLater();
    const g = await guestRound(o.table, [ids.soup, ids.steak]);
    const r = await call<Res>("POST", `/v1/rounds/${g.roundId}/accept`, { token: w.pins.server, body: {} });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([statusOf(r.body.data, g.lineIds[0]!), statusOf(r.body.data, g.lineIds[1]!)]).toEqual(["fired", "held"]);
    expect(courseCounts(r.body.data, 2)).toEqual({ pending: 0, held: 2, sent: 0, ready: 0 });
    expect(await guestStatus(g.guest, g.lineIds[1]!)).toBe("held");
    // Sending Mains sends the guest's main with the order's.
    const sent = await fire(o.id, { course_no: 2 });
    expect([statusOf(sent.body.data, o.steak), statusOf(sent.body.data, g.lineIds[1]!)]).toEqual(["fired", "fired"]);
  });

  it("accepted with hold_later: a main of the round is not the next course while Mains are held", async () => {
    const o = await heldLater();
    const g = await guestRound(o.table, [ids.steak]);
    const r = await call<Res>("POST", `/v1/rounds/${g.roundId}/accept`, { token: w.pins.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statusOf(r.body.data, g.lineIds[0]!)).toBe("held");
  });

  it("accepted with hold_later: a held course that also has a pending line is not the round's next course", async () => {
    // Mains: one held by hand and one released (pending). The round's Main joins the held Mains, so Mains cannot be the
    // course this accept sends: its next course is Desserts, the one the POS names on the button.
    const id = await openDineIn();
    const { ids: [held, released] } = await add(id, [{ product_id: ids.steak, hold: true }, { product_id: ids.steak, hold: false }]);
    const g = await guestRound(tables[nextTable - 1]!, [ids.steak, ids.cake]);
    const r = await call<Res>("POST", `/v1/rounds/${g.roundId}/accept`, { token: w.pins.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([statusOf(r.body.data, g.lineIds[0]!), statusOf(r.body.data, g.lineIds[1]!)]).toEqual(["held", "fired"]);
    expect([statusOf(r.body.data, held!), statusOf(r.body.data, released!)]).toEqual(["held", "pending"]);
  });

  it("orders.fire hold_later keeps its own rule: a held course with a pending line is next", async () => {
    const id = await openDineIn();
    const { ids: [held, released, cake] } = await add(id, [{ product_id: ids.steak, hold: true }, { product_id: ids.steak, hold: false }, { product_id: ids.cake }]);
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([statusOf(r.body.data, held!), statusOf(r.body.data, released!), statusOf(r.body.data, cake!)]).toEqual(["fired", "fired", "held"]);
  });

  it("a round into courses with no held line is sent as before", async () => {
    const id = await openDineIn();
    await add(id, [{ product_id: ids.soup }]);
    const g = await guestRound(tables[nextTable - 1]!, [ids.steak]);
    const r = await call<Res>("POST", `/v1/rounds/${g.roundId}/accept`, { token: w.pins.server, body: {} });
    expect(statusOf(r.body.data, g.lineIds[0]!)).toBe("fired");
  });

  it("a round sent at once (hold orders off) goes out whole, even into a course staff are holding by hand", async () => {
    await must("PATCH", `/v1/channel-links/${ids.qrLink}`, w.m.admin.token, { hold_orders: false });
    try {
      // Staff hold one Main by hand; the guest's phone then sends a Main straight through.
      const id = await openDineIn();
      const { ids: [handHeld] } = await add(id, [{ product_id: ids.steak, hold: true }]);
      const g = await guestRound(tables[nextTable - 1]!, [ids.steak]);
      const s = await snap(id);
      expect([statusOf(s, handHeld!), statusOf(s, g.lineIds[0]!)]).toEqual(["held", "fired"]);
      // A ticket with the guest's Main under its course, and the order's Mains still held on it.
      const tickets = (await must<{ data: { order_id: string; lines: { order_line_id: string; course_no?: number | null }[]; held_courses?: { course_no: number; quantity: number }[] }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server)).data.filter((t) => t.order_id === id);
      const ticket = tickets.find((t) => t.lines.some((l) => l.order_line_id === g.lineIds[0]));
      expect(ticket?.lines.find((l) => l.order_line_id === g.lineIds[0])?.course_no).toBe(2);
      expect(ticket?.held_courses?.map((c) => [c.course_no, c.quantity])).toEqual([[2, 1]]);
      const fired = (await must<{ data: { type: string; payload: Record<string, unknown> }[] }>("GET", `/v1/outlets/${w.m.outletId}/events?types=order.fired&limit=1000`, w.m.admin.token)).data.find((e) => e.payload.round_id === g.roundId);
      expect(fired?.payload.line_ids).toEqual([g.lineIds[0]]);
      const submitted = (await must<{ data: { type: string; payload: Record<string, unknown> }[] }>("GET", `/v1/outlets/${w.m.outletId}/events?types=round.submitted&limit=1000`, w.m.admin.token)).data.find((e) => e.payload.round_id === g.roundId);
      expect(submitted?.payload.held).toBe(false);
      // The guest's phone reads the line as sent.
      expect(await guestStatus(g.guest, g.lineIds[0]!)).toBe("fired");
    } finally {
      await must("PATCH", `/v1/channel-links/${ids.qrLink}`, w.m.admin.token, { hold_orders: true });
    }
  });

  it("a waiting round's held lines do not make a course held for a staff line", async () => {
    const id = await openDineIn();
    await guestRound(tables[nextTable - 1]!, [ids.steak]);
    const { res, ids: [steak] } = await add(id, [{ product_id: ids.steak }]);
    expect(statusOf(res.data, steak!)).toBe("pending");
  });
});

describe("courses off", () => {
  it("a hand-held line holds nothing else", async () => {
    // Close every open order so the list can be emptied.
    const open = await db.sql<{ id: string }[]>`select id from orders where status not in ('completed','cancelled')`;
    for (const { id } of open) {
      for (const r of await db.sql<{ id: string }[]>`select id from guest_rounds where order_id = ${id} and status = 'pending'`) await must("POST", `/v1/rounds/${r.id}/reject`, w.pins.server, { reason: "test" });
      const s = await snap(id);
      for (const l of s.lines.filter((x) => x.status !== "voided")) await must("POST", `/v1/orders/${id}/lines/${l.id}/void`, w.pins.manager, { reason_text: "test" });
      await must("POST", `/v1/orders/${id}/cancel`, w.pins.manager, { reason: "test" });
    }
    await must("PATCH", "/v1/merchant/settings", w.m.admin.token, { course_names: [] });
    const id = await openDineIn();
    const { ids: [steak1] } = await add(id, [{ product_id: ids.steak, hold: true }]);
    const { res, ids: [steak2] } = await add(id, [{ product_id: ids.steak }]);
    expect([statusOf(res.data, steak1!), statusOf(res.data, steak2!)]).toEqual(["held", "pending"]);
  });
});
