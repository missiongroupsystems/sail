import { randomUUID } from "node:crypto";
import { MenuCourseSchema, OrderCoursesFieldsSchema, type OrderCourse } from "@sail/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onFire } from "../src/routes/orders.js";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * Courses, the register: hold, release and send by course. `courses.hold` and `courses.release` move all of one
 * course's unsent lines or none; `orders.fire` sends one course (`course_no`), or the lowest course with the lines that
 * have no course while it holds every later one (`hold_later`), in one transaction; `rounds.accept` takes `hold_later`
 * too. A guest's round waiting for staff is never touched, courses work on dine-in orders only, a number beyond the list
 * is no course, and nothing here changes a price.
 */

let db: TestDb;
let call: Call;
let w: World;

const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["soup", "steak", "cake", "bread", "menu", "qrLink", "area", "mains", "breadSection", "desserts", "dest"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tables: string[] = [];

type Line = { id: string; product_id: string; status: string; course_no?: number | null; amounts: Record<string, number> };
type Snap = { id: string; version: number; status: string; order_type: string; lines: Line[]; courses?: OrderCourse[]; totals: Record<string, number>; checks: { id: string }[]; balance: number };
type Ev = { type: string; payload: Record<string, unknown> };
type Res = { data: Snap; events: Ev[]; warnings: string[]; code?: string; message?: string; remedy?: string; details?: Record<string, unknown> };

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const admin = () => w.m.admin.token;
const setNames = (names: string[]) => call<Res>("PATCH", "/v1/merchant/settings", { token: admin(), body: { course_names: names } });
let nextTable = 0;
const tableFor = () => tables[nextTable++]!;
async function openOrder(type: "dine_in" | "takeaway" = "dine_in", table = tableFor()): Promise<string> {
  const body = type === "dine_in" ? { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 } : { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "Bag" };
  return (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, body)).data.id;
}
const add = async (orderId: string, lines: Record<string, unknown>[]) => (await must<Res>("POST", `/v1/orders/${orderId}/lines`, w.pins.server, { lines: lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l })) })).data;
const snap = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;
const hold = (orderId: string, n: number, body: Record<string, unknown> = {}, opts: { token?: string; key?: string } = {}) => call<Res>("POST", `/v1/orders/${orderId}/courses/${n}/hold`, { token: opts.token ?? w.pins.server, body, idempotencyKey: opts.key });
const release = (orderId: string, n: number, body: Record<string, unknown> = {}, opts: { token?: string; key?: string } = {}) => call<Res>("POST", `/v1/orders/${orderId}/courses/${n}/release`, { token: opts.token ?? w.pins.server, body, idempotencyKey: opts.key });
const fire = (orderId: string, body: Record<string, unknown> = {}, opts: { token?: string; key?: string } = {}) => call<Res>("POST", `/v1/orders/${orderId}/fire`, { token: opts.token ?? w.pins.server, body, idempotencyKey: opts.key });
/** Each line's product and status, in line order. */
const statuses = (s: Snap) => s.lines.map((l) => [name(l.product_id), l.status]);
const name = (productId: string) => ({ [ids.soup]: "soup", [ids.steak]: "steak", [ids.cake]: "cake", [ids.bread]: "bread" })[productId] ?? productId;
const ticketCount = async (orderId: string) => (await db.sql<{ n: number }[]>`select count(*)::int as n from kitchen_tickets where order_id = ${orderId}`)[0]!.n;
const printJobCount = async (orderId: string) => (await db.sql<{ n: number }[]>`select count(*)::int as n from print_jobs where order_id = ${orderId}`)[0]!.n;
/** The order lines that reached a kitchen ticket. */
const ticketedLines = async (orderId: string) => (await db.sql<{ id: string }[]>`select distinct l.order_line_id as id from kitchen_ticket_lines l join kitchen_tickets t on t.id = l.ticket_id where t.order_id = ${orderId}`).map((r) => r.id).sort();
const ticketsOf = async (orderId: string) => (await must<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server)).data.filter((t) => t.order_id === orderId);
const close = async (orderId: string) => {
  const s = await snap(orderId);
  if (s.status === "completed" || s.status === "cancelled") return;
  // A waiting QR round is rejected, not voided line by line (lines.void refuses its lines).
  for (const r of await db.sql<{ id: string }[]>`select id from guest_rounds where order_id = ${orderId} and status = 'pending'`) await must("POST", `/v1/rounds/${r.id}/reject`, w.pins.server, { reason: "test" });
  if (["completed", "cancelled"].includes((await snap(orderId)).status)) return;
  for (const l of (await snap(orderId)).lines.filter((x) => x.status !== "voided")) await must("POST", `/v1/orders/${orderId}/lines/${l.id}/void`, w.pins.manager, { reason_text: "test" });
  await must("POST", `/v1/orders/${orderId}/cancel`, w.pins.manager, { reason: "test" });
};
/** Amounts of every line and the order's totals: what a course must never change. */
const money = (s: Snap) => ({ totals: s.totals, balance: s.balance, lines: s.lines.map((l) => [l.id, l.amounts]) });
const eventTypes = (r: { body: Res }) => r.body.events.map((e) => e.type);
/** The payloads of a response's events, read from the outlet's event log (a response lists its events without them). */
const payloads = async (r: { body: Res }, type?: string) => {
  const log = (await must<{ data: (Ev & { id: string })[] }>("GET", `/v1/outlets/${w.m.outletId}/events?limit=1000&aggregate_id=${r.body.data.id}`, admin())).data;
  return r.body.events.filter((e) => !type || e.type === type).map((e) => log.find((l) => l.id === (e as unknown as { id: string }).id)!.payload);
};

const accept = (roundId: string, body: Record<string, unknown> = {}, opts: { key?: string } = {}) => call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body, idempotencyKey: opts.key });
const reject = (roundId: string) => call<Res>("POST", `/v1/rounds/${roundId}/reject`, { token: w.pins.server, body: { reason: "Guest left" } });
/** The order's events of one type in the outlet's log. */
const logged = async (orderId: string, type: string) => (await must<{ data: Ev[] }>("GET", `/v1/outlets/${w.m.outletId}/events?limit=1000&aggregate_id=${orderId}`, admin())).data.filter((e) => e.type === type);

/** A guest's QR round on the order's table, waiting for staff (the QR link holds orders). Returns the round id. */
async function waitingRound(table: string, lines: Record<string, unknown>[], device = `device-${randomUUID()}`): Promise<string> {
  return (await guestRound(table, lines, device)).roundId;
}
/** As `waitingRound`, with the guest's token too, to read the order as the phone does. */
async function guestRound(table: string, lines: Record<string, unknown>[], device = `device-${randomUUID()}`): Promise<{ roundId: string; guest: string }> {
  const url = (await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, admin(), {})).data.url;
  const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: url.split("/t/")[1], device_id: device }, idempotencyKey: null });
  if (session.status !== 201) throw new Error(`guest session ${session.status} ${JSON.stringify(session.body)}`);
  const roundId = randomUUID();
  const r = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: roundId, lines: lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l })) } });
  if (r.status !== 201) throw new Error(`round ${r.status} ${JSON.stringify(r.body)}`);
  return { roundId, guest: session.body.data.guest_token };
}

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  const t = admin();
  expect((await setNames(NAMES)).status).toBe(200);
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"] });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.bread, name: "Bread", price: 300, tags: ["kitchen"] });
  await must("POST", "/v1/menus", t, {
    id: ids.menu,
    brand_id: w.m.brandId,
    name: "Dinner",
    sections: [
      { id: ids.mains, name: "Mains", default_course_no: 2, items: [{ product_id: ids.steak }, { product_id: ids.soup }, { product_id: ids.cake }] },
      { id: ids.breadSection, name: "Bread", items: [{ product_id: ids.bread }] },
    ],
  });
  await must("PATCH", `/v1/channel-links/${w.ids.posLink}`, t, { menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  for (let i = 0; i < 80; i++) {
    const id = randomUUID();
    tables.push(id);
    await must("POST", "/v1/tables", t, { id, outlet_id: w.m.outletId, area_id: ids.area, name: String(i + 1) });
  }
  await must("POST", "/v1/display-destinations", t, { id: ids.dest, outlet_id: w.m.outletId, name: "Hot line", is_default: true });
});

afterAll(async () => {
  await db?.drop();
});

/** A dine-in order with a soup (Starters), a steak (Mains), a cake (Desserts) and a bread (no course), all unsent. */
async function threeCourses(): Promise<{ id: string; s: Snap }> {
  const id = await openOrder();
  const s = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }, { product_id: ids.bread }]);
  expect(s.lines.map((l) => l.course_no)).toEqual([1, 2, 3, null]);
  return { id, s };
}

describe("courses.hold and courses.release", () => {
  it("hold every unsent line of one course and nothing else, and release puts them back to unsent without sending", async () => {
    const { id, s } = await threeCourses();
    const more = await add(id, [{ product_id: ids.steak }]);
    const steaks = more.lines.filter((l) => l.product_id === ids.steak).map((l) => l.id);
    const held = await hold(id, 2);
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(statuses(held.body.data)).toEqual([["soup", "pending"], ["steak", "held"], ["cake", "pending"], ["bread", "pending"], ["steak", "held"]]);
    expect(eventTypes(held)).toEqual(["course.held", "order.repriced"]);
    expect((await payloads(held))[0]).toEqual({ course_no: 2, line_ids: steaks });
    expect(held.body.data.courses!.find((c) => c.course_no === 2)).toMatchObject({ state: "held", counts: { pending: 0, held: 2, sent: 0, ready: 0 } });
    expect(held.body.data.version).toBe(more.version + 1);
    const released = await release(id, 2);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(statuses(released.body.data)).toEqual(statuses(more));
    expect(eventTypes(released)).toEqual(["course.released", "order.repriced"]);
    expect((await payloads(released))[0]).toEqual({ course_no: 2, line_ids: steaks });
    expect(await ticketCount(id)).toBe(0); // a release never sends
    expect(s.lines.length).toBe(4);
    await close(id);
  });

  it("never hold a sent line: only the course's unsent lines move", async () => {
    const id = await openOrder();
    await add(id, [{ product_id: ids.soup }]);
    expect((await fire(id)).status).toBe(200);
    const after = await add(id, [{ product_id: ids.soup }]);
    const r = await hold(id, 1);
    expect(r.status).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["soup", "held"]]);
    expect((await payloads(r))[0]).toEqual({ course_no: 1, line_ids: [after.lines[1]!.id] });
    await close(id);
  });

  it("are idempotent: nothing to hold or release answers the order as it is, with no event and no new version", async () => {
    const { id } = await threeCourses();
    const first = await hold(id, 3);
    expect(first.status).toBe(200);
    const again = await hold(id, 3);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.events).toEqual([]);
    expect(again.body.data.version).toBe(first.body.data.version);
    expect(statuses(again.body.data)).toEqual(statuses(first.body.data));
    // Releasing a course that has nothing held, or holding one with no lines at all, is the same.
    const none = await release(id, 1);
    expect(none.status).toBe(200);
    expect(none.body.events).toEqual([]);
    expect(none.body.data.version).toBe(first.body.data.version);
    await close(id);
  });

  it("replay the first answer for the same idempotency key", async () => {
    const { id } = await threeCourses();
    const key = randomUUID();
    const a = await hold(id, 2, {}, { key });
    const b = await hold(id, 2, {}, { key });
    expect(b.status).toBe(200);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect(b.body).toEqual(a.body);
    await close(id);
  });

  it("answer a stale expected_version as every order write does", async () => {
    const { id, s } = await threeCourses();
    const stale = await hold(id, 2, { expected_version: s.version - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
    expect((await release(id, 2, { expected_version: s.version - 1 })).body.code).toBe("version_conflict");
    expect(statuses(await snap(id)).every(([, st]) => st === "pending")).toBe(true);
    expect((await hold(id, 2, { expected_version: s.version })).status).toBe(200);
    await close(id);
  });

  it("refuse a course the list does not have, an order that is not dine-in, and a station without a person", async () => {
    const { id } = await threeCourses();
    const beyond = await hold(id, 4);
    expect(beyond.status).toBe(400);
    expect(beyond.body.message).toBe("There is no course 4: the courses are 1 to 3 (Starters, Mains, Desserts)");
    expect((await hold(id, 7)).status).toBe(400); // not a course number at all
    expect((await hold(id, 2, {}, { token: w.stationToken })).status).toBe(403);
    const takeaway = await openOrder("takeaway");
    await add(takeaway, [{ product_id: ids.steak }]);
    for (const r of [await hold(takeaway, 2), await release(takeaway, 2)]) {
      expect(r.status).toBe(400);
      expect(r.body.message).toBe("Courses are for dine-in orders only");
    }
    await close(id);
    await close(takeaway);
  });

  it("change no price: held lines stay on the bill as they were", async () => {
    const { id, s } = await threeCourses();
    const h = await hold(id, 2);
    expect(money(h.body.data)).toEqual(money(s));
    const r = await release(id, 2);
    expect(money(r.body.data)).toEqual(money(s));
    await close(id);
  });
});

describe("a guest's round waiting for staff", () => {
  it("is never held, released or sent by a course: unaccepted food never reaches the kitchen", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    // Staff: a soup to send and a steak held. The guest: a soup and a steak, waiting (stored as held).
    const staff = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak, hold: true }]);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    const withRound = await snap(id);
    const waiting = withRound.lines.filter((l) => !staff.lines.some((s) => s.id === l.id)).map((l) => l.id);
    expect(waiting).toHaveLength(2);
    const waitingStatus = () => snap(id).then((s) => s.lines.filter((l) => waiting.includes(l.id)).map((l) => l.status));

    const rel = await release(id, 2);
    expect(rel.status).toBe(200);
    expect((await payloads(rel))[0]).toEqual({ course_no: 2, line_ids: [staff.lines[1]!.id] });
    expect(await waitingStatus()).toEqual(["held", "held"]);
    const h = await hold(id, 1);
    expect((await payloads(h))[0]).toEqual({ course_no: 1, line_ids: [staff.lines[0]!.id] });
    expect(await waitingStatus()).toEqual(["held", "held"]);

    const sent = await fire(id, { course_no: 1 });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(await waitingStatus()).toEqual(["held", "held"]);
    const later = await fire(id, { hold_later: true });
    expect(later.status, JSON.stringify(later.body)).toBe(200);
    expect(await waitingStatus()).toEqual(["held", "held"]);
    expect(await ticketedLines(id)).toEqual(staff.lines.map((l) => l.id).sort());
    // Course 2 with only the round's steak left: nothing of the order's own to send.
    const nothing = await fire(id, { course_no: 2 });
    expect(nothing.status).toBe(409);
    expect(await waitingStatus()).toEqual(["held", "held"]);

    // Accepted, the round is part of the order and goes out as before.
    const accepted = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: {} });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(await waitingStatus()).toEqual(["fired", "fired"]);
    await close(id);
  });
});

describe("staff operations on a guest's round waiting for staff", () => {
  /** A dine-in order with a staff soup (pending) and a staff steak (held), and a guest's waiting round of a soup and a cake. */
  async function withWaiting() {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const staff = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak, hold: true }]);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.cake }]);
    const before = await snap(id);
    const waiting = before.lines.filter((l) => !staff.lines.some((x) => x.id === l.id)).map((l) => l.id);
    expect(waiting).toHaveLength(2);
    return { id, roundId, staff, before, waiting };
  }
  const expectWaitingRefusal = (r: { status: number; body: Res }) => {
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.code).toBe("state_conflict");
    expect(r.body.message).toBe("This item is in a QR order waiting for acceptance");
    expect(r.body.details).toMatchObject({ waiting_round: true, allowed_transitions: ["rounds.accept", "rounds.reject"] });
  };
  /** The order as a bill sees it: lines, statuses, totals and each bill. */
  const bills = (x: Snap & { checks: unknown[] }) => ({ ...money(x), statuses: statuses(x), checks: x.checks });

  it("a send with include_held leaves the waiting lines out; naming one is refused in words", async () => {
    const { id, staff, waiting } = await withWaiting();
    const named = await fire(id, { line_ids: [waiting[0]!] });
    expectWaitingRefusal(named);
    expect(named.body.remedy).toBe("Accept or reject the QR order first.");
    const mixed = await fire(id, { line_ids: [staff.lines[0]!.id, waiting[1]!] });
    expectWaitingRefusal(mixed);
    expect(await ticketCount(id)).toBe(0);
    const all = await fire(id, { include_held: true });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(statuses(all.body.data)).toEqual([["soup", "fired"], ["steak", "fired"], ["soup", "held"], ["cake", "held"]]);
    expect(await ticketedLines(id)).toEqual(staff.lines.map((l) => l.id).sort());
    expect((await payloads(all, "order.fired"))[0]).toMatchObject({ line_ids: staff.lines.map((l) => l.id) });
    await close(id);
  });

  it("lines.update refuses a waiting line: no release, no quantity, no modifiers, no course, no seat", async () => {
    const { id, before, waiting } = await withWaiting();
    for (const body of [{ hold: false }, { hold: true }, { quantity: 3 }, { course_no: 2 }, { seat_no: 2 }, { notes: "no onion" }, { modifiers: [] }]) expectWaitingRefusal(await call<Res>("PATCH", `/v1/orders/${id}/lines/${waiting[0]}`, { token: w.pins.server, body }));
    const after = await snap(id);
    expect(bills(after)).toEqual(bills(before));
    expect(after.version).toBe(before.version);
    // The next plain send still leaves the round alone.
    expect(statuses((await fire(id)).body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["soup", "held"], ["cake", "held"]]);
    await close(id);
  });

  it("lines.void refuses a waiting line and points to rejecting the QR order", async () => {
    const { id, roundId, before, waiting } = await withWaiting();
    for (const token of [w.pins.server, w.pins.manager]) {
      const r = await call<Res>("POST", `/v1/orders/${id}/lines/${waiting[1]}/void`, { token, body: { reason_text: "Guest changed their mind" } });
      expectWaitingRefusal(r);
      expect(r.body.remedy).toBe("Reject the QR order to remove its items, or accept it first to remove one.");
    }
    expect(bills(await snap(id))).toEqual(bills(before));
    // Rejecting is the way, and then the lines are gone.
    expect((await reject(roundId)).status).toBe(200);
    expect((await snap(id)).lines.filter((l) => waiting.includes(l.id)).map((l) => l.status)).toEqual(["voided", "voided"]);
    await close(id);
  });

  it("adjustments.apply_manual refuses a discount aimed at a waiting line; an order-wide one prices only the order's own lines", async () => {
    const { id, staff, before, waiting } = await withWaiting();
    const aimed = await call<Res>("POST", `/v1/orders/${id}/adjustments`, { token: w.pins.manager, body: { application_id: randomUUID(), rule_key: "seed:staff-meal", reason: "Lunch", line_ids: [waiting[0]!] } });
    expectWaitingRefusal(aimed);
    expect(bills(await snap(id))).toEqual(bills(before));
    const own = await call<Res>("POST", `/v1/orders/${id}/adjustments`, { token: w.pins.manager, body: { application_id: randomUUID(), rule_key: "seed:staff-meal", reason: "Lunch", line_ids: [staff.lines[0]!.id] } });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.data.lines.filter((l) => waiting.includes(l.id)).map((l) => l.amounts)).toEqual(before.lines.filter((l) => waiting.includes(l.id)).map((l) => l.amounts));
    await close(id);
  });

  it("checks.allocate refuses to move a waiting line onto a bill", async () => {
    const { id, before, waiting } = await withWaiting();
    const r = await call<Res>("POST", `/v1/orders/${id}/checks/allocate`, { token: w.pins.server, body: { moves: [{ line_id: waiting[0]!, check_ids: [before.checks[0]!.id] }], add_checks: 1 } });
    expectWaitingRefusal(r);
    expect(bills(await snap(id))).toEqual(bills(before));
    await close(id);
  });
});

describe("orders.fire with course_no", () => {
  it("sends that course, pending or held, with the pending lines that have no course, and nothing else", async () => {
    const { id, s } = await threeCourses();
    await hold(id, 2);
    const r = await fire(id, { course_no: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "pending"], ["steak", "fired"], ["cake", "pending"], ["bread", "fired"]]);
    expect(eventTypes(r)).toEqual(["order.fired", "order.repriced"]);
    expect((await payloads(r))[0]).toMatchObject({ round: 1, course_nos: [2], line_ids: [s.lines[1]!.id, s.lines[3]!.id] });
    expect(await ticketCount(id)).toBe(1);
    expect(r.body.data.status).toBe("fired");
    await close(id);
  });

  it("sends nothing the second time: refused, with no second ticket or print job, even with a new line that has no course", async () => {
    const { id } = await threeCourses();
    expect((await fire(id, { course_no: 1 })).status).toBe(200);
    const tickets = await ticketCount(id);
    const jobs = await printJobCount(id);
    await add(id, [{ product_id: ids.bread }]);
    const again = await fire(id, { course_no: 1 });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("state_conflict");
    expect(again.body.message).toBe("Nothing to send in Starters");
    expect(again.body.details).toMatchObject({ reason: "nothing_to_send", course_no: 1 });
    expect(await ticketCount(id)).toBe(tickets);
    expect(await printJobCount(id)).toBe(jobs);
    expect(statuses(await snap(id)).at(-1)).toEqual(["bread", "pending"]);
    await close(id);
  });

  it("replays the first answer for the same idempotency key and makes one ticket", async () => {
    const { id } = await threeCourses();
    const key = randomUUID();
    const a = await fire(id, { course_no: 2 }, { key });
    const b = await fire(id, { course_no: 2 }, { key });
    expect(b.status).toBe(200);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect(b.body).toEqual(a.body);
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });

  it("refuses with line_ids or include_held, a course the list does not have, and a stale version", async () => {
    const { id, s } = await threeCourses();
    for (const body of [{ course_no: 1, line_ids: [s.lines[0]!.id] }, { course_no: 1, include_held: true }, { hold_later: true, line_ids: [s.lines[0]!.id] }, { hold_later: true, include_held: true }]) {
      const r = await fire(id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect((await fire(id, { course_no: 4 })).body.message).toBe("There is no course 4: the courses are 1 to 3 (Starters, Mains, Desserts)");
    const stale = await fire(id, { course_no: 1, expected_version: s.version - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
    expect(await ticketCount(id)).toBe(0);
    await close(id);
  });

  it("is a T2 send: an agent's call becomes a proposal and sends nothing, while an agent may hold a course (T1)", async () => {
    const identity = await must<{ data: { credential: string } }>("POST", "/v1/agent-identities", admin(), { name: "Course helper", role: "server", outlet_ids: [w.m.outletId], toolsets: ["pos.read", "pos.order", "kitchen"], risk_ceiling: "T1" });
    const session = await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.data.credential, task_id: "t-courses" }, idempotencyKey: null });
    const agent = session.body.data.agent_token;
    const { id } = await threeCourses();
    const proposed = await fire(id, { course_no: 1 }, { token: agent });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(202);
    expect(proposed.body.code).toBe("requires_confirmation");
    expect((await fire(id, { hold_later: true }, { token: agent })).status).toBe(202);
    expect(await ticketCount(id)).toBe(0);
    const held = await hold(id, 2, {}, { token: agent });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    // An agent may write a line's course.
    const line = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: agent, body: { lines: [{ line_id: randomUUID(), product_id: ids.cake, quantity: 1, course_no: 3 }] } });
    expect(line.status, JSON.stringify(line.body)).toBe(200);
    expect((await call<Res>("PATCH", `/v1/orders/${id}/lines/${line.body.data.lines.at(-1)!.id}`, { token: agent, body: { course_no: 2 } })).status).toBe(200);
    expect((await release(id, 2, {}, { token: agent })).status).toBe(200);
    await close(id);
  });
});

describe("a refusal with nothing to send", () => {
  it("says why in details, so an offline queue can drop a send that is already done without reading the words", async () => {
    const { id } = await threeCourses();
    expect((await fire(id, { hold_later: true })).status).toBe(200);
    const later = await fire(id, { hold_later: true });
    expect(later.status).toBe(409);
    expect(later.body.code).toBe("state_conflict");
    expect(later.body.details).toMatchObject({ reason: "nothing_to_send", course_no: null });
    const plain = await fire(id);
    expect(plain.status).toBe(409);
    expect(plain.body.message).toBe("Nothing to send");
    expect(plain.body.details).toMatchObject({ reason: "nothing_to_send" });
    expect(plain.body.details).not.toHaveProperty("course_no");
    // Another state conflict carries no such reason.
    const takeaway = await openOrder("takeaway");
    await add(takeaway, [{ product_id: ids.bread }]);
    await close(takeaway);
    const closed = await fire(takeaway);
    expect(closed.status).toBe(409);
    expect(closed.body.details?.reason).toBeUndefined();
    await close(id);
  });
});

describe("orders.fire with hold_later", () => {
  it("sends the lowest course with every pending line that has no course and holds every later course, in one answer", async () => {
    const { id, s } = await threeCourses();
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"], ["bread", "fired"]]);
    expect(eventTypes(r)).toEqual(["course.held", "course.held", "order.fired", "order.repriced"]);
    expect((await payloads(r)).slice(0, 2)).toEqual([{ course_no: 2, line_ids: [s.lines[1]!.id] }, { course_no: 3, line_ids: [s.lines[2]!.id] }]);
    expect((await payloads(r))[2]).toMatchObject({ course_nos: [1], line_ids: [s.lines[0]!.id, s.lines[3]!.id] });
    expect(r.body.data.courses!.map((c) => [c.course_no, c.state])).toEqual([[1, "sent"], [2, "held"], [3, "held"]]);
    expect(money(r.body.data)).toEqual(money(s)); // a course never changes a price
    // Then Mains alone, then Desserts alone: one ticket each.
    const mains = await fire(id, { course_no: 2 });
    expect(statuses(mains.body.data)).toEqual([["soup", "fired"], ["steak", "fired"], ["cake", "held"], ["bread", "fired"]]);
    // Desserts is only held: a send that names no course never sends it, so a second tap sends nothing.
    const again = await fire(id, { hold_later: true });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe("Nothing to send");
    expect(await ticketCount(id)).toBe(2);
    const next = await fire(id, { course_no: 3 }); // named, the held course goes
    expect(statuses(next.body.data).every(([, st]) => st === "fired")).toBe(true);
    expect(await ticketCount(id)).toBe(3);
    expect(money(next.body.data)).toEqual(money(s));
    await close(id);
  });

  it("a second send-and-hold, from another device or with a new key, sends nothing while the table is on Starters", async () => {
    const { id } = await threeCourses();
    expect((await fire(id, { hold_later: true }, { key: randomUUID() })).status).toBe(200);
    const again = await fire(id, { hold_later: true }, { key: randomUUID() });
    expect(again.status).toBe(409);
    expect(statuses(await snap(id))).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"], ["bread", "fired"]]);
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });

  it("skips a sent course's held remainder: Starters part sent with one held, Mains pending, sends Mains", async () => {
    const id = await openOrder();
    await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }]);
    expect((await fire(id, { course_no: 1 })).status).toBe(200);
    const more = await add(id, [{ product_id: ids.soup, hold: true }]);
    expect(more.courses!.find((c) => c.course_no === 1)).toMatchObject({ state: "sent", counts: { held: 1 } });
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "fired"], ["cake", "held"], ["soup", "held"]]);
    expect((await payloads(r, "order.fired"))[0]).toMatchObject({ course_nos: [2] });
    await close(id);
  });

  it("sends the lowest pending course past a course held by staff, and leaves the held one for its own send", async () => {
    const { id } = await threeCourses();
    await hold(id, 1);
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "held"], ["steak", "fired"], ["cake", "held"], ["bread", "fired"]]);
    await close(id);
  });

  it("with only lines that have no course sends them as a plain send would, and a repeat is refused", async () => {
    const id = await openOrder();
    await add(id, [{ product_id: ids.bread }, { product_id: ids.bread }]);
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["bread", "fired"], ["bread", "fired"]]);
    expect(eventTypes(r)).toEqual(["order.fired", "order.repriced"]);
    expect((await payloads(r, "order.fired"))[0]).toMatchObject({ course_nos: [] });
    expect((await fire(id, { hold_later: true })).status).toBe(409);
    await close(id);
  });

  it("with course_no sends that course and holds only the courses after it", async () => {
    const { id } = await threeCourses();
    const r = await fire(id, { course_no: 2, hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "pending"], ["steak", "fired"], ["cake", "held"], ["bread", "fired"]]);
    await close(id);
  });

  it("never leaves the order half held and half sent: a failure while sending undoes the holds", async () => {
    const { id, s } = await threeCourses();
    failFireFor = id;
    const r = await fire(id, { hold_later: true });
    failFireFor = null;
    expect(r.status).toBe(500);
    const after = await snap(id);
    expect(statuses(after)).toEqual(statuses(s));
    expect(after.version).toBe(s.version);
    expect(await ticketCount(id)).toBe(0);
    await close(id);
  });

  it("keeps a held course blocking completion and the order's ready state", async () => {
    const { id, s } = await threeCourses();
    const sent = await fire(id, { hold_later: true });
    const paid = await call<Res>("POST", `/v1/checks/${s.checks[0]!.id}/payments`, { token: w.pins.cashier, body: { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: sent.body.data.balance } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.data.status).toBe("fired"); // paid in full, but Mains and Desserts are held
    const complete = await call<Res>("POST", `/v1/orders/${id}/complete`, { token: w.pins.server, body: {} });
    expect(complete.status).toBe(422);
    expect(complete.body.message).toBe("2 items not sent");
    for (const t of await ticketsOf(id)) await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
    expect((await snap(id)).status).toBe("fired"); // not ready while a course is held
    expect((await fire(id, { course_no: 2 })).body.data.status).toBe("fired");
    const last = await fire(id, { course_no: 3 });
    expect(last.body.data.status).toBe("completed"); // the last item sent completes the paid order, as today
  });

  it("treats a stored course beyond the list as no course: sent with the first course, never held", async () => {
    const { id, s } = await threeCourses();
    await db.sql`update order_lines set course_no = 5 where id = ${s.lines[2]!.id}`; // the cake, written by an older list
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "fired"], ["bread", "fired"]]);
    expect((await payloads(r, "course.held")).map((pl) => pl.course_no)).toEqual([2]);
    expect((await hold(id, 5)).status).toBe(400);
    await close(id);
  });

  it("goes with the order's own course when no course is sent: a stray number alone is sent by course_no 1 as no course", async () => {
    const { id, s } = await threeCourses();
    await db.sql`update order_lines set course_no = 5 where id = ${s.lines[2]!.id}`;
    const r = await fire(id, { course_no: 1 });
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "pending"], ["cake", "fired"], ["bread", "fired"]]);
    await close(id);
  });
});

describe("courses on an order that is not dine-in", () => {
  it("refuses course_no; hold_later does nothing, so the send is the plain one", async () => {
    const id = await openOrder("takeaway");
    await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.bread }]);
    const r = await fire(id, { course_no: 1 });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("Courses are for dine-in orders only");
    const plain = await fire(id, { hold_later: true });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    expect(statuses(plain.body.data).every(([, st]) => st === "fired")).toBe(true);
    expect(eventTypes(plain)).not.toContain("course.held");
    expect((await payloads(plain, "order.fired"))[0]).not.toHaveProperty("course_nos");
    await close(id);
  });

  it("never uses a converted order's stored numbers to hold or send", async () => {
    const { id } = await threeCourses();
    expect((await call("POST", `/v1/orders/${id}/change-type`, { token: w.pins.server, body: { order_type: "takeaway", customer_ref: { name: "Bag" } } })).status).toBe(200);
    expect((await hold(id, 2)).status).toBe(400);
    const r = await fire(id, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data).every(([, st]) => st === "fired")).toBe(true);
    await close(id);
  });
});

describe("rounds.list", () => {
  type Listed = { data: { id: string; lines: { product_id: string; course_no?: number | null }[] }[] };
  it("gives each line its course_no, by the order's read rules, so a POS can label an accept", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.bread }]);
    const listed = (await must<Listed>("GET", `/v1/outlets/${w.m.outletId}/rounds?status=pending`, w.pins.server)).data.find((r) => r.id === roundId)!;
    expect(listed.lines.map((l) => [name(l.product_id), l.course_no])).toEqual([["soup", 1], ["steak", 2], ["bread", null]]);
    // A number beyond the list reads as no course, as on the order.
    await db.sql`update order_lines set course_no = 5 where id in (select unnest(line_ids) from guest_rounds where id = ${roundId}) and product_id = ${ids.steak}`;
    const again = (await must<Listed>("GET", `/v1/outlets/${w.m.outletId}/rounds?status=pending`, w.pins.server)).data.find((r) => r.id === roundId)!;
    expect(again.lines.map((l) => l.course_no)).toEqual([1, null, null]);
    await close(id);
  });
});

describe("refusals say why in details.reason", () => {
  it("no_such_course, not_dine_in and line_sent, on every operation that refuses them", async () => {
    const reason = (r: { status: number; body: Res }, status: number, want: string) => {
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      expect(r.body.details, JSON.stringify(r.body)).toMatchObject({ reason: want });
    };
    const dine = await openOrder();
    const line = (extra: Record<string, unknown>) => ({ lines: [{ line_id: randomUUID(), product_id: ids.steak, quantity: 1, ...extra }] });
    reason(await call<Res>("POST", `/v1/orders/${dine}/lines`, { token: w.pins.server, body: line({ course_no: 4 }) }), 400, "no_such_course");
    reason(await call<Res>("POST", `/v1/orders/${dine}/quote`, { token: w.pins.server, body: { extra_lines: line({ course_no: 4 }).lines } }), 400, "no_such_course");
    reason(await hold(dine, 4), 400, "no_such_course");
    reason(await release(dine, 4), 400, "no_such_course");
    reason(await fire(dine, { course_no: 4 }), 400, "no_such_course");
    const s = await add(dine, [{ product_id: ids.steak }]);
    reason(await call<Res>("PATCH", `/v1/orders/${dine}/lines/${s.lines[0]!.id}`, { token: w.pins.server, body: { course_no: 4 } }), 400, "no_such_course");
    expect((await fire(dine)).status).toBe(200);
    const sent = await call<Res>("PATCH", `/v1/orders/${dine}/lines/${s.lines[0]!.id}`, { token: w.pins.server, body: { notes: "No salt" } });
    reason(sent, 409, "line_sent");
    expect(sent.body.message).toBe("A sent line cannot be changed");
    const product = await call<Res>("PATCH", `/v1/products/${ids.bread}`, { token: admin(), body: { default_course_no: 4 } });
    reason(product, 400, "no_such_course");

    const away = await openOrder("takeaway");
    reason(await call<Res>("POST", `/v1/orders/${away}/lines`, { token: w.pins.server, body: line({ course_no: 1 }) }), 400, "not_dine_in");
    reason(await hold(away, 1), 400, "not_dine_in");
    reason(await release(away, 1), 400, "not_dine_in");
    reason(await fire(away, { course_no: 1 }), 400, "not_dine_in");
    const t = await add(away, [{ product_id: ids.steak }]);
    reason(await call<Res>("PATCH", `/v1/orders/${away}/lines/${t.lines[0]!.id}`, { token: w.pins.server, body: { course_no: 2 } }), 400, "not_dine_in");
    await close(dine);
    await close(away);
  });
});

describe("rounds.accept and course fields it does not take", () => {
  it("refuses course_no, alone or with hold_later, in words, and accepts nothing", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    for (const body of [{ course_no: 2 }, { hold_later: true, course_no: 2 }, { hold_later: true, course_nos: [2] }]) {
      const r = await accept(roundId, body);
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.message).toBe(`rounds.accept does not take ${Object.keys(body).find((k) => k.startsWith("course"))}, with or without hold_later: it accepts the whole round`);
      expect(r.body.remedy).toBe("Accept with hold_later to send the round's next course and hold its later ones, then send a later course with orders.fire and its course_no.");
      expect(r.body.details).toMatchObject({ field: Object.keys(body).find((k) => k.startsWith("course")) });
    }
    expect((await db.sql<{ status: string }[]>`select status from guest_rounds where id = ${roundId}`)[0]!.status).toBe("pending");
    expect((await accept(roundId, { hold_later: true })).status).toBe(200);
    await close(id);
  });
});

describe("two devices at once", () => {
  it("firing the same course: one sends it, the other is told there is nothing to send, and one ticket is made", async () => {
    const { id } = await threeCourses();
    const [a, b] = await Promise.all([fire(id, { course_no: 2 }), fire(id, { course_no: 2 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    // Taken one after the other under the order lock: the second finds the course sent, not a clash on the ticket.
    expect((a.status === 409 ? a : b).body.message).toBe("Nothing to send in Mains");
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });

  it("send-and-hold twice: the first sends Starters and holds the rest, the second finds nothing pending and is refused", async () => {
    const { id, s } = await threeCourses();
    const [a, b] = await Promise.all([fire(id, { hold_later: true }), fire(id, { hold_later: true })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body.message).toBe("Nothing to send");
    const after = await snap(id);
    // The table is on Starters: Mains, held by the first, is never sent by the second.
    expect(statuses(after)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"], ["bread", "fired"]]);
    expect(await ticketCount(id)).toBe(1);
    expect((await ticketedLines(id)).length).toBe(2);
    expect(money(after)).toEqual(money(s));
    await close(id);
  });

  it("holding and firing the same course: whichever goes first, the course ends sent once", async () => {
    const { id } = await threeCourses();
    const [h, f] = await Promise.all([hold(id, 2), fire(id, { course_no: 2 })]);
    expect(h.status).toBe(200);
    expect(f.status).toBe(200);
    expect((await snap(id)).lines[1]!.status).toBe("fired");
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });

  it("a stale version on fire or hold is refused as a version conflict, and nothing moves", async () => {
    const { id, s } = await threeCourses();
    await add(id, [{ product_id: ids.bread }]); // someone else's change
    const [f, h] = await Promise.all([fire(id, { course_no: 2, expected_version: s.version }), hold(id, 3, { expected_version: s.version })]);
    expect([f.body.code, h.body.code]).toEqual(["version_conflict", "version_conflict"]);
    expect(statuses(await snap(id)).every(([, st]) => st === "pending")).toBe(true);
    await close(id);
  });
});

describe("rounds.accept with hold_later", () => {
  it("sends the round's lowest course and its lines with no course, and holds the later courses as the order's own", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }, { product_id: ids.bread }]);
    const r = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"], ["bread", "fired"]]);
    // The accept prices the round (order.repriced, as every order write does); the lines kept held were held while the
    // round waited, so no course.held: their status did not change. The send's own events go to the log, as before.
    expect(eventTypes(r)).toEqual(["round.accepted", "order.repriced"]);
    expect((await payloads(r, "order.repriced"))[0]).toMatchObject({ totals: { total: r.body.data.totals.total } });
    expect(await logged(id, "course.held")).toHaveLength(0);
    // Accepted, the held lines are part of the order: priced, counted in their course, and sent by course.
    expect(r.body.data.courses!.map((c) => [c.course_no, c.state])).toEqual([[1, "sent"], [2, "held"], [3, "held"]]);
    expect(r.body.data.lines.every((l) => l.amounts.total! > 0)).toBe(true);
    expect(statuses((await fire(id, { course_no: 2 })).body.data)[1]).toEqual(["steak", "fired"]);
    await close(id);
  });

  it("holds every course of the round when the order's own lower course is still unsent", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.soup }]);
    const roundId = await waitingRound(table, [{ product_id: ids.steak }, { product_id: ids.bread }]);
    const r = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(statuses(r.body.data)).toEqual([["soup", "pending"], ["steak", "held"], ["bread", "fired"]]);
    await close(id);
  });

  it("counts the round's own lines as pending: a course only held by staff is not next", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.soup, hold: true }]); // Starters, held by staff
    const roundId = await waitingRound(table, [{ product_id: ids.steak }, { product_id: ids.cake }]);
    const r = await accept(roundId, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // The lowest pending course is the round's Mains: it goes, its Desserts stay held, and the staff's Starters stay held.
    expect(statuses(r.body.data)).toEqual([["soup", "held"], ["steak", "fired"], ["cake", "held"]]);
    await close(id);
  });

  it("an order whose Mains are held by staff, and a guest round adding a Main: the round's Main joins the held Mains, and a held course is never next", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    expect((await fire(id, { course_no: 1 })).status).toBe(200);
    expect((await hold(id, 2)).status).toBe(200);
    const roundId = await waitingRound(table, [{ product_id: ids.steak }, { product_id: ids.cake }]);
    const r = await accept(roundId, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // The round's Main is held with the staff's (`heldCourses`), so the next course is Desserts, as a staff send with
    // hold_later and no course would pick with the same lines.
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["steak", "held"], ["cake", "fired"]]);
    expect(r.body.data.courses!.find((c) => c.course_no === 2)).toMatchObject({ counts: { held: 2, sent: 0 } });
    await close(id);
  });

  it("a round kept wholly held reads accepted, and fired once one of its lines is sent", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.soup }]);
    const roundId = await waitingRound(table, [{ product_id: ids.steak }]);
    const r = await accept(roundId, { hold_later: true });
    expect(statuses(r.body.data)).toEqual([["soup", "pending"], ["steak", "held"]]);
    const roundStatus = async () => (await db.sql<{ status: string }[]>`select status from guest_rounds where id = ${roundId}`)[0]!.status;
    expect(await roundStatus()).toBe("accepted");
    expect((await fire(id, { course_no: 1 })).status).toBe(200);
    expect(await roundStatus()).toBe("accepted"); // nothing of the round went
    expect((await fire(id, { course_no: 2 })).status).toBe(200);
    expect(await roundStatus()).toBe("fired");
    await close(id);
  });

  it("without hold_later sends the whole round, as before", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    const r = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: {} });
    expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "fired"]]);
    await close(id);
  });
});

describe("the guest's phone after a send-and-hold accept", () => {
  type View = { rounds: { id: string; status: string; kitchen_done: boolean }[]; lines: { id: string; status: string; round_id: string | null }[] };
  const view = async (guest: string) => (await must<{ data: View }>("GET", "/v1/guest/order", guest)).data;
  const roundOf = async (guest: string, roundId: string) => (await view(guest)).rounds.find((r) => r.id === roundId)!;
  const bumpAll = async (orderId: string) => {
    for (const t of (await ticketsOf(orderId)) as unknown as { id: string; status: string }[]) if (t.status !== "ready") await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
  };

  it("a round is not done while one of its lines is still held: the Starter bumped, the Main still to come", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const { roundId, guest } = await guestRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    expect(statuses((await accept(roundId, { hold_later: true })).body.data)).toEqual([["soup", "fired"], ["steak", "held"]]);
    await bumpAll(id);
    expect(await roundOf(guest, roundId)).toMatchObject({ status: "fired", kitchen_done: false });
    expect((await fire(id, { course_no: 2 })).status).toBe(200);
    expect((await roundOf(guest, roundId)).kitchen_done).toBe(false);
    await bumpAll(id);
    expect((await roundOf(guest, roundId)).kitchen_done).toBe(true);
    await close(id);
  });

  it("an accepted round whose lines were all held and then removed is done: nothing is left to make", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.soup }]); // a lower course still unsent: the whole round stays held
    const { roundId, guest } = await guestRound(table, [{ product_id: ids.steak }]);
    const accepted = await accept(roundId, { hold_later: true });
    expect(statuses(accepted.body.data)).toEqual([["soup", "pending"], ["steak", "held"]]);
    expect(await roundOf(guest, roundId)).toMatchObject({ status: "accepted", kitchen_done: false });
    const steak = accepted.body.data.lines.find((l) => l.product_id === ids.steak)!;
    await must("POST", `/v1/orders/${id}/lines/${steak.id}/void`, w.pins.server, { reason_text: "Guest changed their mind" });
    expect(await roundOf(guest, roundId)).toMatchObject({ status: "accepted", kitchen_done: true });
    await close(id);
  });
});

describe("dry runs commit nothing", () => {
  it("on hold, release, fire by course, hold_later and rounds.accept with hold_later", async () => {
    const { id, s } = await threeCourses();
    const dry = async (r: Promise<{ status: number; headers: Headers; body: Res }>) => {
      const x = await r;
      expect(x.status, JSON.stringify(x.body)).toBe(200);
      expect(x.headers.get("x-dry-run")).toBe("true");
      return x;
    };
    expect(statuses((await dry(hold(id, 2, { dry_run: true }))).body.data)[1]).toEqual(["steak", "held"]); // the preview shows the change
    expect(statuses(await snap(id))).toEqual(statuses(s));
    await dry(fire(id, { course_no: 2, dry_run: true }));
    await dry(fire(id, { hold_later: true, dry_run: true }));
    expect(statuses(await snap(id))).toEqual(statuses(s));
    expect(await ticketCount(id)).toBe(0);
    expect(await printJobCount(id)).toBe(0);
    expect((await hold(id, 2)).status).toBe(200);
    const held = await snap(id);
    await dry(release(id, 2, { dry_run: true }));
    expect(statuses(await snap(id))).toEqual(statuses(held));
    expect((await snap(id)).version).toBe(held.version);
    await close(id);

    const table = tableFor();
    const order = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    await dry(accept(roundId, { hold_later: true, dry_run: true }));
    expect((await db.sql<{ status: string }[]>`select status from guest_rounds where id = ${roundId}`)[0]!.status).toBe("pending");
    expect(await ticketCount(order)).toBe(0);
    await dry(call<Res>("POST", `/v1/rounds/${roundId}/reject`, { token: w.pins.server, body: { reason: "Guest left", dry_run: true } }));
    expect((await db.sql<{ status: string }[]>`select status from guest_rounds where id = ${roundId}`)[0]!.status).toBe("pending");
    expect((await snap(order)).lines.map((l) => l.status)).toEqual(["held", "held"]);
    await close(order);
  });
});

describe("the same key twice", () => {
  it("replays release, hold_later and rounds.accept: one change, one ticket", async () => {
    const { id } = await threeCourses();
    expect((await hold(id, 2)).status).toBe(200);
    const rk = randomUUID();
    const [r1, r2] = [await release(id, 2, {}, { key: rk }), await release(id, 2, {}, { key: rk })];
    expect(r2.headers.get("idempotent-replayed")).toBe("true");
    expect(r2.body).toEqual(r1.body);
    const fk = randomUUID();
    const [f1, f2] = [await fire(id, { hold_later: true }, { key: fk }), await fire(id, { hold_later: true }, { key: fk })];
    expect(f2.status).toBe(200);
    expect(f2.headers.get("idempotent-replayed")).toBe("true");
    expect(f2.body).toEqual(f1.body);
    expect(await ticketCount(id)).toBe(1);
    await close(id);

    const table = tableFor();
    const order = await openOrder("dine_in", table);
    const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    const ak = randomUUID();
    const a1 = await accept(roundId, { hold_later: true }, { key: ak });
    const a2 = await accept(roundId, { hold_later: true }, { key: ak });
    expect(a2.status, JSON.stringify(a2.body)).toBe(200);
    expect(a2.headers.get("idempotent-replayed")).toBe("true");
    expect(a2.body).toEqual(a1.body);
    expect(await ticketCount(order)).toBe(1);
    await close(order);
  });
});

describe("course actions and the rest of the order", () => {
  it("release then a plain Send sends the released course with everything else pending", async () => {
    const { id } = await threeCourses();
    await hold(id, 2);
    await release(id, 2);
    const r = await fire(id);
    expect(statuses(r.body.data).every(([, st]) => st === "fired")).toBe(true);
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });

  it("leave a voided line alone, in a held course and in a sent one", async () => {
    const { id } = await threeCourses();
    const more = await add(id, [{ product_id: ids.steak }]);
    const [steakA, steakB] = more.lines.filter((l) => l.product_id === ids.steak).map((l) => l.id);
    await must("POST", `/v1/orders/${id}/lines/${steakB}/void`, w.pins.server, { reason_text: "Wrong table" });
    const h = await hold(id, 2);
    expect((await payloads(h))[0]).toEqual({ course_no: 2, line_ids: [steakA] });
    expect(h.body.data.courses!.find((c) => c.course_no === 2)!.counts).toEqual({ pending: 0, held: 1, sent: 0, ready: 0 });
    const sent = await fire(id, { course_no: 2 });
    expect((await payloads(sent, "order.fired"))[0]).toMatchObject({ line_ids: [steakA, more.lines[3]!.id] });
    // Sent, then its one line voided: the course has nothing left to send, and is gone from the counts.
    await must("POST", `/v1/orders/${id}/lines/${steakA}/void`, w.pins.manager, { reason_text: "Sent back" });
    const again = await fire(id, { course_no: 2 });
    expect(again.status).toBe(409);
    expect(again.body.details).toMatchObject({ reason: "nothing_to_send", course_no: 2 });
    expect((await snap(id)).courses!.map((c) => c.course_no)).toEqual([1, 3]);
    await close(id);
  });

  it("hold and send by course on an order split in two with one bill paid: no total or bill changes", async () => {
    const { id } = await threeCourses();
    const split = await must<Res>("POST", `/v1/orders/${id}/checks/split-even`, w.pins.server, { n: 2 });
    const [b1, b2] = split.data.checks as unknown as { id: string; balance: number }[];
    expect((await call("POST", `/v1/checks/${b1!.id}/payments`, { token: w.pins.cashier, body: { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: b1!.balance } })).status).toBe(200);
    const before = await snap(id);
    const bills = (x: Snap) => ({ ...money(x), checks: x.checks });
    for (const r of [await hold(id, 3), await fire(id, { course_no: 2 }), await fire(id, { hold_later: true }), await release(id, 3)]) {
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(bills(r.body.data)).toEqual(bills(before));
    }
    const last = await fire(id, { course_no: 3 });
    expect(bills(last.body.data)).toEqual(bills(before));
    const paid = await call<Res>("POST", `/v1/checks/${b2!.id}/payments`, { token: w.pins.cashier, body: { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: b2!.balance } });
    expect(paid.body.data.status).toBe("completed");
  });

  it("a station with no person signed in cannot send by course", async () => {
    const { id } = await threeCourses();
    for (const body of [{ course_no: 1 }, { hold_later: true }]) expect((await fire(id, body, { token: w.stationToken })).status).toBe(403);
    expect(await ticketCount(id)).toBe(0);
    await close(id);
  });

  it("a station that takes payment first refuses a send by course, and holds nothing, until the order is paid", async () => {
    expect((await call("PATCH", `/v1/stations/${w.ids.station2}`, { token: admin(), body: { pay_before_firing: true } })).status).toBe(200);
    try {
      const id = (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.cashierStation2, { order_id: randomUUID(), order_type: "dine_in", table_id: tableFor(), pax: 2 })).data.id;
      const s = (await must<Res>("POST", `/v1/orders/${id}/lines`, w.pins.cashierStation2, { lines: [ids.soup, ids.steak, ids.cake].map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) })).data;
      for (const body of [{ course_no: 1 }, { hold_later: true }]) {
        const r = await fire(id, body, { token: w.pins.cashierStation2 });
        expect(r.status).toBe(422);
        expect(r.body.details).toMatchObject({ invariant: "pay_before_firing" });
      }
      expect(statuses(await snap(id))).toEqual(statuses(s));
      expect((await call("POST", `/v1/checks/${s.checks[0]!.id}/payments`, { token: w.pins.cashierStation2, body: { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: s.balance } })).status).toBe(200);
      const r = await fire(id, { hold_later: true }, { token: w.pins.cashierStation2 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(statuses(r.body.data)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"]]);
      await fire(id, { course_no: 2 }, { token: w.pins.cashierStation2 });
      expect((await fire(id, { course_no: 3 }, { token: w.pins.cashierStation2 })).body.data.status).toBe("completed");
    } finally {
      expect((await call("PATCH", `/v1/stations/${w.ids.station2}`, { token: admin(), body: { pay_before_firing: false } })).status).toBe(200);
    }
  });

  it("hold_later with a course beyond the list, or with a course on a takeaway, is refused", async () => {
    const { id } = await threeCourses();
    const beyond = await fire(id, { course_no: 4, hold_later: true });
    expect(beyond.status).toBe(400);
    expect(beyond.body.message).toBe("There is no course 4: the courses are 1 to 3 (Starters, Mains, Desserts)");
    const takeaway = await openOrder("takeaway");
    await add(takeaway, [{ product_id: ids.soup }]);
    const t = await fire(takeaway, { course_no: 1, hold_later: true });
    expect(t.status).toBe(400);
    expect(t.body.message).toBe("Courses are for dine-in orders only");
    expect(await ticketCount(id)).toBe(0);
    expect(await ticketCount(takeaway)).toBe(0);
    await close(id);
    await close(takeaway);
  });
});

describe("an agent's send by course, confirmed by a person", () => {
  it("runs as proposed when approved, and a stale version at approval sends nothing", async () => {
    const identity = await must<{ data: { credential: string } }>("POST", "/v1/agent-identities", admin(), { name: "Course runner", role: "server", outlet_ids: [w.m.outletId], toolsets: ["pos.read", "pos.order", "kitchen"], risk_ceiling: "T1" });
    const agent = (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.data.credential, task_id: "t-courses-2" }, idempotencyKey: null })).body.data.agent_token;
    const { id, s } = await threeCourses();
    const proposed = await call<{ data: { id: string } }>("POST", `/v1/orders/${id}/fire`, { token: agent, body: { course_no: 2, expected_version: s.version } });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(202);
    const approved = await call<{ data: { status: string; result: { status: number } } }>("POST", `/v1/proposals/${proposed.body.data.id}/approve`, { token: w.pins.manager, body: {} });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data).toMatchObject({ status: "approved", result: { status: 200 } });
    expect(statuses(await snap(id))).toEqual([["soup", "pending"], ["steak", "fired"], ["cake", "pending"], ["bread", "fired"]]);
    expect(await ticketCount(id)).toBe(1);

    const now = await snap(id);
    const stale = await call<{ data: { id: string } }>("POST", `/v1/orders/${id}/fire`, { token: agent, body: { course_no: 1, expected_version: now.version } });
    expect(stale.status).toBe(202);
    await add(id, [{ product_id: ids.bread }]); // the order moves on before a person looks
    const late = await call<{ data: { status: string; result: { status: number; body?: { code?: string } } } }>("POST", `/v1/proposals/${stale.body.data.id}/approve`, { token: w.pins.manager, body: {} });
    expect(late.body.data.result.status, JSON.stringify(late.body)).toBe(409);
    expect(statuses(await snap(id)).slice(0, 1)).toEqual([["soup", "pending"]]);
    expect(await ticketCount(id)).toBe(1);
    await close(id);
  });
});

describe("the courses answer", () => {
  it("satisfies the shared contract at run time, on an order read, an order write and the compiled menu", async () => {
    const { id } = await threeCourses();
    const sent = await fire(id, { hold_later: true });
    for (const data of [sent.body.data, await snap(id), (await hold(id, 2)).body.data]) {
      const parsed = OrderCoursesFieldsSchema.safeParse(data);
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
      expect(data.courses!.length).toBeGreaterThan(0);
    }
    const menu = (await must<{ data: { courses?: unknown[] } }>("GET", `/v1/channel-links/${w.ids.posLink}/menu`, w.pins.server)).data;
    expect(menu.courses).toHaveLength(3);
    for (const c of menu.courses!) expect(MenuCourseSchema.safeParse(c).success, JSON.stringify(c)).toBe(true);
    await close(id);
  });
});

describe("shortening the course list", () => {
  it("names a waiting QR order in words staff can act on, not 'send those lines'", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    await add(id, [{ product_id: ids.bread }]);
    await waitingRound(table, [{ product_id: ids.cake }]);
    const r = await setNames(["Starters", "Mains"]);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe("Course 3 (Desserts) is on a QR order waiting for staff");
    expect(r.body.remedy).toBe("Accept or reject the waiting QR order first, or keep course 3 in the list.");
    // A stable field and reason, beside the words, so a form can place it without reading them.
    expect(r.body.details).toMatchObject({ allowed_transitions: ["rounds.accept", "rounds.reject"], field: "course_names", reason: "course_on_waiting_round" });
    await close(id);
  });

  // No lock on the course list: a line write never waits for a settings save, and a save decides on the list as it
  // reads it right before its own write. The shortening check is best-effort (see assertCanShorten).
  it("a line add, a course change and a guest round never wait for a settings save holding the settings row", async () => {
    const table = tableFor();
    const id = await openOrder("dine_in", table);
    const first = await add(id, [{ product_id: ids.soup }]);
    await db.sql.begin(async (t) => {
      // What a slow merchants.update_settings holds while it saves.
      await t`select 1 from merchant_settings where merchant_id = ${w.m.merchantId} for update`;
      const started = Date.now();
      const added = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body: { lines: [{ line_id: randomUUID(), product_id: ids.cake, quantity: 1, course_no: 3 }] } });
      const moved = await call<Res>("PATCH", `/v1/orders/${id}/lines/${first.lines[0]!.id}`, { token: w.pins.server, body: { course_no: 2 } });
      await waitingRound(table, [{ product_id: ids.steak }]);
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(Date.now() - started).toBeLessThan(2_000);
    });
    await close(id);
  });

  it("a save that sends the list it read leaves a list changed since alone: a stale form never shortens it", async () => {
    let patch!: Promise<{ status: number; body: Res }>;
    await db.sql.begin(async (t) => {
      // Another save lengthens the list and has not committed yet; this form still shows the three names.
      await t`update merchant_settings set course_names = ${[...NAMES, "Cheese"]} where merchant_id = ${w.m.merchantId}`;
      patch = call<Res>("PATCH", "/v1/merchant/settings", { token: admin(), body: { course_names: NAMES, receipt_footer: "Thank you" } });
      await new Promise((r) => setTimeout(r, 300));
    });
    const r = await patch;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [s] = await db.sql<{ names: string[] }[]>`select course_names as names from merchant_settings where merchant_id = ${w.m.merchantId}`;
    expect(s!.names).toEqual([...NAMES, "Cheese"]);
    expect((await setNames(NAMES)).status).toBe(200);
  });

  it("a change to the list decided on a list changed before its write is refused, not saved over it", async () => {
    let patch!: Promise<{ status: number; body: Res }>;
    await db.sql.begin(async (t) => {
      await t`update merchant_settings set course_names = ${[...NAMES, "Cheese"]} where merchant_id = ${w.m.merchantId}`;
      patch = setNames(["Starters", "Mains"]);
      await new Promise((r) => setTimeout(r, 300));
    });
    const r = await patch;
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.message).toBe("The course names were changed at the same time");
    const [s] = await db.sql<{ names: string[] }[]>`select course_names as names from merchant_settings where merchant_id = ${w.m.merchantId}`;
    expect(s!.names).toEqual([...NAMES, "Cheese"]);
    expect((await setNames(NAMES)).status).toBe(200);
  });
});

describe("a merchant with no course names", () => {
  it("refuses courses.hold, course_no and hold_later in words, and the plain send works as before", async () => {
    // Every order of this file is closed by now, so the list can be emptied.
    expect((await setNames([])).status).toBe(200);
    try {
      const table = tableFor();
      const id = await openOrder("dine_in", table);
      const s = await add(id, [{ product_id: ids.soup }, { product_id: ids.steak }]);
      expect(s.lines[0]).not.toHaveProperty("course_no");
      for (const r of [await hold(id, 1), await release(id, 1), await fire(id, { course_no: 1 }), await fire(id, { hold_later: true })]) {
        expect(r.status).toBe(400);
        expect(r.body.message).toBe("Courses are off: this merchant has no course names");
        expect(r.body.details).toMatchObject({ reason: "courses_off" });
      }
      const line = await call<Res>("POST", `/v1/orders/${id}/lines`, { token: w.pins.server, body: { lines: [{ line_id: randomUUID(), product_id: ids.steak, quantity: 1, course_no: 1 }] } });
      expect(line.status).toBe(400);
      expect(line.body.details).toMatchObject({ reason: "courses_off" });
      const product = await call<Res>("PATCH", `/v1/products/${ids.bread}`, { token: admin(), body: { default_course_no: 1 } });
      expect(product.status).toBe(400);
      expect(product.body.details).toMatchObject({ reason: "courses_off" });
      const roundId = await waitingRound(table, [{ product_id: ids.cake }]);
      const listed = (await must<{ data: { id: string; lines: object[] }[] }>("GET", `/v1/outlets/${w.m.outletId}/rounds?status=pending`, w.pins.server)).data.find((r) => r.id === roundId)!;
      expect(listed.lines[0]).not.toHaveProperty("course_no");
      const accept = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: { hold_later: true } });
      expect(accept.status).toBe(400);
      expect(accept.body.message).toBe("Courses are off: this merchant has no course names");
      expect(accept.body.details).toMatchObject({ reason: "courses_off" });
      expect(await ticketCount(id)).toBe(0);
      const plain = await fire(id);
      expect(plain.status).toBe(200);
      expect(Object.keys((await payloads(plain, "order.fired"))[0]!).sort()).toEqual(["line_ids", "round", "station_id"]);
      expect(statuses(plain.body.data)).toEqual([["soup", "fired"], ["steak", "fired"], ["cake", "held"]]);
      expect((await call("POST", `/v1/rounds/${roundId}/accept`, { token: w.pins.server, body: {} })).status).toBe(200);
      await close(id);
    } finally {
      expect((await setNames(NAMES)).status).toBe(200);
    }
  });
});

/** Make the kitchen step of one order's fire fail, to prove the send and its holds commit together or not at all. */
let failFireFor: string | null = null;
onFire(async ({ order }) => {
  if (order.id === failFireFor) throw new Error("printer exploded");
  return [];
});


describe("two decisions of one QR round at once", () => {
  it("two accepts, one with hold_later: one is taken, the other is refused, and one ticket is made", async () => {
    for (let i = 0; i < 3; i++) {
      const table = tableFor();
      const id = await openOrder("dine_in", table);
      const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }]);
      const [a, b] = await Promise.all([accept(roundId, { hold_later: true }), accept(roundId)]);
      expect([a.status, b.status].sort(), JSON.stringify([a.body, b.body])).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.code).toBe("state_conflict");
      expect(loser.body.message).toMatch(/^This QR order is already (accepted|fired)$/);
      expect(await ticketCount(id)).toBe(1);
      expect(await logged(id, "round.accepted")).toHaveLength(1);
      // The winner decides what is sent: with hold_later only Starters; without it the whole round.
      const after = await snap(id);
      if (a.status === 200) expect(statuses(after)).toEqual([["soup", "fired"], ["steak", "held"], ["cake", "held"]]);
      else expect(statuses(after)).toEqual([["soup", "fired"], ["steak", "fired"], ["cake", "fired"]]);
      await close(id);
    }
  });

  it("an accept racing a reject: one wins, and a line already sent is never voided", async () => {
    for (let i = 0; i < 3; i++) {
      const table = tableFor();
      const id = await openOrder("dine_in", table);
      await add(id, [{ product_id: ids.bread }]); // keeps the order open whichever wins
      const roundId = await waitingRound(table, [{ product_id: ids.soup }, { product_id: ids.steak }]);
      const [a, r] = await Promise.all([accept(roundId), reject(roundId)]);
      expect([a.status, r.status].sort(), JSON.stringify([a.body, r.body])).toEqual([200, 409]);
      expect((a.status === 409 ? a : r).body.message).toMatch(/^This QR order is already (accepted|fired|rejected)$/);
      const round = (await snap(id)).lines.filter((l) => l.product_id !== ids.bread);
      if (a.status === 200) {
        expect(round.map((l) => l.status)).toEqual(["fired", "fired"]);
        expect(await logged(id, "line.voided")).toHaveLength(0);
      } else {
        expect(round.map((l) => l.status)).toEqual(["voided", "voided"]);
        expect(await ticketCount(id)).toBe(0);
      }
      await close(id);
    }
  });
});
