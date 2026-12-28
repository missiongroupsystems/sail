import { randomUUID } from "node:crypto";
import { HeldCourseSchema } from "@sail/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { api, freshDb, seedMerchant, sgSeedRules, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Courses end to end: the register's send by course (`orders.fire` with `hold_later` or `course_no`, `courses.release`,
 * `rounds.accept` with `hold_later`) and the kitchen's tickets and prints (course headings, the `Held:` footer and
 * `held_courses` per destination) working together. Starters, Mains and Desserts go to the Kitchen printer and the Hot
 * line; a kopi with no course goes to the Bar printer and the Bar display; the Pass printer takes anything else.
 */

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["soup", "steak", "cake", "kopi", "menu", "link", "qrLink", "area", "t1", "t2", "t3", "t4", "reason", "pos", "kitchenPrinter", "barPrinter", "passPrinter", "hot", "bar"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tokens: Record<"server" | "manager", string> = {} as never;

type Held = { course_no: number; name: string; quantity: number };
type Ticket = { id: string; destination_id: string; round_no: number; lines: { name: string; course_name?: string | null }[]; held_courses?: Held[] };
type Job = { id: string; kind: string; printer_id: string; text: string };
type Line = { id: string; product_id: string; status: string };
type Res = { data: { id: string; version: number; lines: Line[] }; code?: string; message?: string; details?: Record<string, unknown> };

const must = async <T = unknown>(method: string, path: string, token: string, body?: unknown) => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const open = async (table: string) => (await must<{ data: { id: string } }>("POST", "/v1/orders", tokens.server, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 })).data.id;
const add = async (orderId: string, products: string[]) => {
  const lineIds = products.map(() => randomUUID());
  await must("POST", `/v1/orders/${orderId}/lines`, tokens.server, { lines: products.map((product_id, i) => ({ line_id: lineIds[i], product_id, quantity: 1 })) });
  return lineIds;
};
const fire = (orderId: string, body: Record<string, unknown> = {}) => call<Res>("POST", `/v1/orders/${orderId}/fire`, { token: tokens.server, body });
const tickets = async (orderId: string) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets?order_id=${orderId}`, tokens.server)).data;
/** Each ticket's `held_courses` at a destination, checked against the shared contract (`HeldCourseSchema`). */
const heldAt = async (orderId: string, destination: string) => (await tickets(orderId)).filter((t) => t.destination_id === destination).map((t) => z.array(HeldCourseSchema).parse(t.held_courses));
const statusOf = async (orderId: string) => (await must<Res>("GET", `/v1/orders/${orderId}`, tokens.server)).data.lines.map((l) => [l.product_id, l.status]);
const version = async (orderId: string) => (await must<Res>("GET", `/v1/orders/${orderId}`, tokens.server)).data.version;

/** The print jobs of an order made since the last call for it, in the order they were made. */
const seen = new Map<string, Set<string>>();
async function printed(orderId: string): Promise<Job[]> {
  const all = (await must<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?order_id=${orderId}`, A.admin.token)).data;
  const before = seen.get(orderId) ?? new Set<string>();
  const fresh = all.filter((j) => !before.has(j.id)).reverse();
  seen.set(orderId, new Set(all.map((j) => j.id)));
  return fresh;
}
/** A printed ticket's body: the rows after the header's printed time, trimmed, rules left out. */
const body = (text: string) => {
  const rows = text.split("\n").map((r) => r.trim());
  const from = rows.findIndex((r) => /\b\d{4}, \d{1,2}[:.]\d{2}/.test(r)) + 1;
  return rows.slice(from).filter((r) => r !== "" && !/^[-=]+$/.test(r) && !/^Copy \d+ of \d+$/.test(r));
};
/** Which printer got which ticket: `[printer, kind, body rows]` for each new job, by printer name. */
const where = (jobs: Job[]) => jobs.map((j) => [{ [ids.kitchenPrinter]: "Kitchen", [ids.barPrinter]: "Bar", [ids.passPrinter]: "Pass" }[j.printer_id] ?? j.printer_id, j.kind, body(j.text)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

/** A guest's QR round on the table, waiting for staff (the QR link holds orders). */
async function waitingRound(table: string, products: string[]): Promise<{ roundId: string; lineIds: string[] }> {
  const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, A.admin.token, {});
  const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: `device-${randomUUID()}` }, idempotencyKey: null });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const roundId = randomUUID();
  const lineIds = products.map(() => randomUUID());
  const r = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: roundId, lines: products.map((product_id, i) => ({ line_id: lineIds[i], product_id, quantity: 1 })) } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { roundId, lineIds };
}

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { course_names: NAMES });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", kitchen_name: "SOUP", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.kopi, name: "Kopi", price: 180, tags: ["bar"] });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.soup, ids.steak, ids.cake, ids.kopi].map((product_id) => ({ product_id })) }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  for (const k of ["t1", "t2", "t3", "t4"] as const) await must("POST", "/v1/tables", t, { id: ids[k], outlet_id: A.outletId, area_id: ids.area, name: k.toUpperCase() });
  await must("POST", "/v1/void-reasons", t, { id: ids.reason, name: "Mistake" });
  await must("POST", "/v1/printers", t, { id: ids.kitchenPrinter, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", include_tags: ["kitchen"] });
  await must("POST", "/v1/printers", t, { id: ids.barPrinter, outlet_id: A.outletId, name: "Bar printer", ip: "10.0.0.3", include_tags: ["bar"] });
  await must("POST", "/v1/printers", t, { id: ids.passPrinter, outlet_id: A.outletId, name: "Pass", ip: "10.0.0.2", is_default_kitchen: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: A.outletId, name: "Hot line", include_tags: ["kitchen"], is_default: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.bar, outlet_id: A.outletId, name: "Bar", include_tags: ["bar"] });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${ids.pos}/pairing-code`, t, {});
  const station = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "Screen" }, idempotencyKey: null })).body.data.station_token;
  const signIn = async (pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin } })).body.data.session_token;
  tokens.server = await signIn("444444");
  tokens.manager = await signIn("222222");
});
afterAll(async () => {
  await db.drop();
});

describe("a dine-in order sent course by course", () => {
  let orderId: string;
  let lines: string[];

  it("hold_later prints Starters with 'Held: Mains 1 · Desserts 1' at the Kitchen printer only, and the Hot line's ticket lists them held", async () => {
    orderId = await open(ids.t1);
    lines = await add(orderId, [ids.soup, ids.steak, ids.cake, ids.kopi]);
    const r = await fire(orderId, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([
      ["Bar", "kitchen", ["1  Kopi"]],
      ["Kitchen", "kitchen", ["-- Starters --", "1  SOUP", "Held: Mains 1 · Desserts 1"]],
    ]);
    expect(await heldAt(orderId, ids.hot)).toEqual([[{ course_no: 2, name: "Mains", quantity: 1 }, { course_no: 3, name: "Desserts", quantity: 1 }]]);
    // The bar holds nothing of its own, so it hears of none of the kitchen's held courses.
    expect(await heldAt(orderId, ids.bar)).toEqual([[]]);
  });

  it("orders.fire course_no 2 then prints Mains with 'Held: Desserts 1', and every Hot line ticket now lists Desserts alone", async () => {
    const r = await fire(orderId, { course_no: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Mains --", "1  Steak", "Held: Desserts 1"]]]);
    expect(await heldAt(orderId, ids.hot)).toEqual([[{ course_no: 3, name: "Desserts", quantity: 1 }], [{ course_no: 3, name: "Desserts", quantity: 1 }]]);
  });

  it("a void chit after a send by course shows the line under the course it was sent in", async () => {
    await must("POST", `/v1/orders/${orderId}/lines/${lines[1]}/void`, tokens.manager, { expected_version: await version(orderId), reason_id: ids.reason });
    const [chit, ...rest] = await printed(orderId);
    expect(rest).toEqual([]);
    expect(chit!.kind).toBe("void");
    expect(chit!.printer_id).toBe(ids.kitchenPrinter);
    expect(body(chit!.text)).toEqual(["-- Mains --", "1  Steak"]);
    expect(chit!.text).not.toContain("Held:");
  });

  it("courses.release then a plain Send prints Desserts with no footer, and nothing is held anywhere", async () => {
    const rel = await call<Res>("POST", `/v1/orders/${orderId}/courses/3/release`, { token: tokens.server, body: {} });
    expect(rel.status, JSON.stringify(rel.body)).toBe(200);
    expect(await printed(orderId)).toEqual([]);
    const r = await fire(orderId);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Desserts --", "1  Cake"]]]);
    for (const t of await tickets(orderId)) expect(t.held_courses).toEqual([]);
  });
});

describe("a guest's round accepted with hold_later", () => {
  it("prints the same: Starters with 'Held: Mains 1 · Desserts 1' at the Kitchen printer, Mains next with 'Held: Desserts 1'", async () => {
    const orderId = await open(ids.t2);
    const { roundId } = await waitingRound(ids.t2, [ids.soup, ids.steak, ids.cake, ids.kopi]);
    // Waiting, the round prints nothing and is held nowhere.
    expect(await printed(orderId)).toEqual([]);
    const r = await call<Res>("POST", `/v1/rounds/${roundId}/accept`, { token: tokens.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([
      ["Bar", "kitchen", ["1  Kopi"]],
      ["Kitchen", "kitchen", ["-- Starters --", "1  SOUP", "Held: Mains 1 · Desserts 1"]],
    ]);
    expect(await heldAt(orderId, ids.hot)).toEqual([[{ course_no: 2, name: "Mains", quantity: 1 }, { course_no: 3, name: "Desserts", quantity: 1 }]]);
    expect(await heldAt(orderId, ids.bar)).toEqual([[]]);
    expect((await fire(orderId, { course_no: 2 })).status).toBe(200);
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Mains --", "1  Steak", "Held: Desserts 1"]]]);
  });
});

describe("a guest's round still waiting for staff beside a coursed order", () => {
  let orderId: string;
  let waiting: { roundId: string; lineIds: string[] };

  it("is in no footer and no held_courses: staff Starters go with 'Held: Mains 1' only, counting staff items alone", async () => {
    orderId = await open(ids.t3);
    await add(orderId, [ids.soup, ids.steak]);
    // The guest wants another steak and a cake: held lines of Mains and Desserts in a round staff have not accepted.
    waiting = await waitingRound(ids.t3, [ids.steak, ids.cake]);
    const r = await fire(orderId, { hold_later: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Starters --", "1  SOUP", "Held: Mains 1"]]]);
    expect(await heldAt(orderId, ids.hot)).toEqual([[{ course_no: 2, name: "Mains", quantity: 1 }]]);
  });

  it("cannot be sent by any staff operation: no ticket, no print, and its lines stay held in the waiting round", async () => {
    const [guestSteak, guestCake] = waiting.lineIds;
    const refused = (r: { status: number; body: Res }, reason?: string) => {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      if (reason) expect(r.body.details?.reason).toBe(reason);
      else expect(r.body.details?.waiting_round).toBe(true);
    };
    refused(await fire(orderId, { course_no: 3 }), "nothing_to_send");
    refused(await fire(orderId, { line_ids: [guestCake] }));
    refused(await call<Res>("PATCH", `/v1/orders/${orderId}/lines/${guestCake}`, { token: tokens.server, body: { hold: false } }));
    // Releasing Desserts finds nothing of the order's own to release, and the plain sends leave the round out.
    expect((await call<Res>("POST", `/v1/orders/${orderId}/courses/3/release`, { token: tokens.server, body: {} })).status).toBe(200);
    expect((await fire(orderId, { course_no: 2 })).status).toBe(200);
    refused(await fire(orderId), "nothing_to_send");
    refused(await fire(orderId, { hold_later: true }), "nothing_to_send");
    refused(await fire(orderId, { include_held: true }), "nothing_to_send");
    // Mains went with the staff steak only, and nothing is held for the waiting round's cake.
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Mains --", "1  Steak"]]]);
    for (const t of await tickets(orderId)) expect(t.held_courses).toEqual([]);
    const sent = await db.sql<{ id: string }[]>`select l.order_line_id as id from kitchen_ticket_lines l join kitchen_tickets t on t.id = l.ticket_id where t.order_id = ${orderId}`;
    expect(sent.map((s) => s.id)).not.toContain(guestSteak);
    expect(sent.map((s) => s.id)).not.toContain(guestCake);
    expect(await db.sql<{ status: string; round: string }[]>`select l.status, r.status as round from order_lines l join guest_rounds r on r.id = l.round_id where l.order_id = ${orderId} order by l.sort`).toEqual([
      { status: "held", round: "pending" },
      { status: "held", round: "pending" },
    ]);
    expect((await statusOf(orderId)).filter(([, s]) => s === "fired")).toHaveLength(2);
  });

  it("once accepted with hold_later, its steak goes (Mains is next for the round) and its cake is held, named in the footer", async () => {
    const r = await call<Res>("POST", `/v1/rounds/${waiting.roundId}/accept`, { token: tokens.server, body: { hold_later: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(where(await printed(orderId))).toEqual([["Kitchen", "kitchen", ["-- Mains --", "1  Steak", "Held: Desserts 1"]]]);
    expect((await heldAt(orderId, ids.hot)).at(-1)).toEqual([{ course_no: 3, name: "Desserts", quantity: 1 }]);
  });
});

describe("a void chit of a line sent by hold_later", () => {
  it("shows Starters, the course it went in, with no footer (the ticket it voids had 'Held: Mains')", async () => {
    const orderId = await open(ids.t4);
    const [soup] = await add(orderId, [ids.soup, ids.steak]);
    expect((await fire(orderId, { hold_later: true })).status).toBe(200);
    await printed(orderId);
    await must("POST", `/v1/orders/${orderId}/lines/${soup}/void`, tokens.manager, { expected_version: await version(orderId), reason_id: ids.reason });
    expect(where(await printed(orderId))).toEqual([["Kitchen", "void", ["-- Starters --", "1  SOUP"]]]);
  });
});
