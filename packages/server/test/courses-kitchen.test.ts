import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { applyRls } from "../src/middleware/pipeline.js";
import { heldForBoard } from "../src/services/course-tickets.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { api, freshDb, seedMerchant, sgSeedRules, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Courses in the kitchen: a sent line's course and its name then are copied onto the kitchen ticket line, so a later
 * rename never changes a ticket under the cook; the ticket read carries each line's course and the order's held courses
 * routed per destination (a bar never hears of the kitchen's held mains); the printed ticket groups lines under course
 * headings and names the held courses in a footer. Dine-in only. A merchant with no course names reads and prints
 * exactly as before (the golden files in golden-reads.test.ts), with none of the new fields.
 */

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["bread", "soup", "steak", "cake", "kopi", "port", "menu", "link", "qrLink", "area", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "reason", "pos", "kitchenPrinter", "barPrinter", "passPrinter", "hot", "bar", "dBar", "relay", "bLaksa", "bMenu", "bLink", "bHot", "bArea", "bTable", "bPos"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tokens: Record<"pos" | "server" | "manager" | "dBar" | "relay" | "agent" | "bServer", string> = {} as never;

type Line = { id: string; order_line_id: string; name: string; quantity: number; voided_quantity: number; course_no?: number | null; course_name?: string | null };
type Held = { course_no: number; name: string; quantity: number };
type Ticket = { id: string; destination_id: string; order_id: string; round_no: number; status: string; changed: boolean; lines: Line[]; held_courses?: Held[] };
type Job = { id: string; kind: string; printer_id: string; text: string; round_no: number | null };

const must = async <T = unknown>(method: string, path: string, token: string, body?: unknown) => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const pair = async (stationId: string, adminToken: string) => {
  const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, adminToken, {});
  return (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "Screen" }, idempotencyKey: null })).body.data.station_token;
};
const setNames = (names: string[]) => must("PATCH", "/v1/merchant/settings", A.admin.token, { course_names: names });
const open = async (table: string, token = tokens.server) => (await must<{ data: { id: string } }>("POST", "/v1/orders", token, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 })).data.id;
const add = async (orderId: string, lines: Record<string, unknown>[], token = tokens.server) => {
  const lineIds = lines.map(() => randomUUID());
  await must("POST", `/v1/orders/${orderId}/lines`, token, { lines: lines.map((l, i) => ({ line_id: lineIds[i], quantity: 1, ...l })) });
  return lineIds;
};
const fire = (orderId: string, token = tokens.server) => must("POST", `/v1/orders/${orderId}/fire`, token, {});
const tickets = async (orderId: string, token = tokens.server, outletId = A.outletId) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${outletId}/kitchen-tickets?order_id=${orderId}`, token)).data;
const board = async (token = tokens.server, query = "") => (await must<{ data: Ticket[]; last_bumped: Ticket | null }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets${query}`, token));
const jobs = async (orderId: string, outletId = A.outletId, token = A.admin.token) => (await must<{ data: Job[] }>("GET", `/v1/outlets/${outletId}/print-jobs?order_id=${orderId}`, token)).data;
const at = (text: string, needle: string) => text.split("\n").findIndex((r) => r.includes(needle));
const courseOf = (t: Ticket) => t.lines.map((l) => [l.name, l.course_no, l.course_name]);

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await setNames(NAMES);
  await must("POST", "/v1/products", t, { id: ids.bread, name: "Bread", price: 300 });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", kitchen_name: "SOUP", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.kopi, name: "Kopi", price: 180, tags: ["bar"] });
  await must("POST", "/v1/products", t, { id: ids.port, name: "Port", price: 1200, tags: ["bar"], default_course_no: 3 });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.bread, ids.soup, ids.steak, ids.cake, ids.kopi, ids.port].map((product_id) => ({ product_id })) }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  for (const k of ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"] as const) await must("POST", "/v1/tables", t, { id: ids[k], outlet_id: A.outletId, area_id: ids.area, name: k.toUpperCase() });
  await must("POST", "/v1/void-reasons", t, { id: ids.reason, name: "Mistake" });
  // Printers: Kitchen takes the kitchen tag, Bar the bar tag, Pass is the default for the rest.
  await must("POST", "/v1/printers", t, { id: ids.kitchenPrinter, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", include_tags: ["kitchen"] });
  await must("POST", "/v1/printers", t, { id: ids.barPrinter, outlet_id: A.outletId, name: "Bar printer", ip: "10.0.0.3", include_tags: ["bar"], paper_width: "58mm" });
  await must("POST", "/v1/printers", t, { id: ids.passPrinter, outlet_id: A.outletId, name: "Pass", ip: "10.0.0.2", is_default_kitchen: true });
  // Displays: Hot takes the kitchen tag and the leftovers; Bar takes the bar tag.
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: A.outletId, name: "Hot line", include_tags: ["kitchen"], is_default: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.bar, outlet_id: A.outletId, name: "Bar", include_tags: ["bar"] });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  await must("POST", "/v1/stations", t, { id: ids.dBar, outlet_id: A.outletId, name: "Bar screen", kind: "display", display_destination_ids: [ids.bar] });
  tokens.pos = await pair(ids.pos, t);
  tokens.dBar = await pair(ids.dBar, t);
  const signIn = async (station: string, pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin } })).body.data.session_token;
  tokens.server = await signIn(tokens.pos, "444444");
  tokens.manager = await signIn(tokens.pos, "222222");
  await must("POST", "/v1/relays", t, { id: ids.relay, outlet_id: A.outletId, name: "Relay" });
  const rcode = await must<{ data: { code: string } }>("POST", `/v1/relays/${ids.relay}/pairing-code`, t, {});
  tokens.relay = (await call<{ data: { relay_token: string } }>("POST", "/v1/relays/pair", { body: { code: rcode.data.code }, idempotencyKey: null })).body.data.relay_token;
  const identity = await must<{ data: { credential: string } }>("POST", "/v1/agent-identities", t, { name: "Kitchen watcher", role: "manager", outlet_ids: [A.outletId], toolsets: ["kitchen", "pos.read"], risk_ceiling: "T1" });
  tokens.agent = (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.data.credential, task_id: "kds" }, idempotencyKey: null })).body.data.agent_token;
  // Merchant B never sets course names.
  const bt = B.admin.token;
  await must("POST", "/v1/products", bt, { id: ids.bLaksa, name: "Laksa", price: 1600 });
  await must("POST", "/v1/menus", bt, { id: ids.bMenu, brand_id: B.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.bLaksa }] }] });
  await must("POST", "/v1/channel-links", bt, { id: ids.bLink, channel: "pos", outlet_id: B.outletId, brand_id: B.brandId, menu_id: ids.bMenu });
  await must("POST", "/v1/printers", bt, { outlet_id: B.outletId, name: "Kitchen", ip: "10.0.1.1", is_default_kitchen: true });
  await must("POST", "/v1/display-destinations", bt, { id: ids.bHot, outlet_id: B.outletId, name: "Hot line", is_default: true });
  await must("POST", "/v1/areas", bt, { id: ids.bArea, outlet_id: B.outletId, name: "Main" });
  await must("POST", "/v1/tables", bt, { id: ids.bTable, outlet_id: B.outletId, area_id: ids.bArea, name: "1" });
  await must("POST", "/v1/stations", bt, { id: ids.bPos, outlet_id: B.outletId, brand_id: B.brandId, name: "Floor" });
  tokens.bServer = await signIn(await pair(ids.bPos, bt), "444444");
});
afterAll(async () => {
  await db.drop();
});

describe("the course on a ticket line is copied when the line is sent", () => {
  let orderId: string;

  it("a plain Send of everything: each line keeps its course and the course's name then; no course is null", async () => {
    orderId = await open(ids.t1);
    await add(orderId, [{ product_id: ids.steak }, { product_id: ids.bread }, { product_id: ids.soup, quantity: 2 }]);
    await fire(orderId);
    const [hot] = await tickets(orderId);
    expect(courseOf(hot!)).toEqual([
      ["Steak", 2, "Mains"],
      ["Bread", null, null],
      ["SOUP", 1, "Starters"],
    ]);
  });

  it("the printed ticket shows the lines with no course first, then each course under its heading", async () => {
    const kitchen = (await jobs(orderId)).filter((j) => j.kind === "kitchen");
    const k = kitchen.find((j) => j.printer_id === ids.kitchenPrinter)!.text;
    expect(at(k, "-- Starters --")).toBeLessThan(at(k, "SOUP"));
    expect(at(k, "SOUP")).toBeLessThan(at(k, "-- Mains --"));
    expect(at(k, "-- Mains --")).toBeLessThan(at(k, "Steak"));
    // Bread has no tag: it goes to the Pass printer, alone, with no heading at all.
    const pass = kitchen.find((j) => j.printer_id === ids.passPrinter)!.text;
    const rows = pass.split("\n").map((r) => r.trimEnd());
    // The row after the printed time (a kitchen ticket prints no job id).
    const from = rows.findIndex((r) => /\b\d{4}, \d{1,2}[:.]\d{2}/.test(r)) + 1;
    expect(rows.slice(from, rows.findIndex((r, i) => i > from && /^-+$/.test(r)) + 1)).toEqual(["-".repeat(48), "1  Bread", "-".repeat(48)]);
  });

  it("a rename later does not change the ticket under the cook; the stored copy is shown", async () => {
    await setNames(["Small plates", "Mains", "Desserts"]);
    try {
      const [hot] = await tickets(orderId);
      expect(courseOf(hot!)).toContainEqual(["SOUP", 1, "Starters"]);
    } finally {
      await setNames(NAMES);
    }
  });

  it("a stored number beyond the list is no course on the ticket and on the print", async () => {
    const o = await open(ids.t2);
    const [cake] = await add(o, [{ product_id: ids.cake }]);
    // A number left from a longer list (the writes refuse to shorten past it, so it is put there directly).
    await db.sql`update order_lines set course_no = 5 where id = ${cake!}`;
    await fire(o);
    const [hot] = await tickets(o);
    expect(courseOf(hot!)).toEqual([["Cake", null, null]]);
    const k = (await jobs(o)).find((j) => j.kind === "kitchen")!.text;
    expect(k).not.toMatch(/-- \w+ --/);
  });
});

describe("takeaway, pickup and delivery show no course anywhere", () => {
  it("an order changed to takeaway keeps its numbers but the ticket, its held courses and its print show none", async () => {
    const o = await open(ids.t3);
    await add(o, [{ product_id: ids.soup }]);
    await add(o, [{ product_id: ids.steak, hold: true }]);
    const s = await must<{ data: { version: number } }>("GET", `/v1/orders/${o}`, tokens.server);
    await must("POST", `/v1/orders/${o}/change-type`, tokens.server, { order_type: "takeaway", expected_version: s.data.version });
    await fire(o);
    const [hot] = await tickets(o);
    expect(courseOf(hot!)).toEqual([["SOUP", null, null]]);
    expect(hot!.held_courses).toEqual([]);
    const k = (await jobs(o)).find((j) => j.kind === "kitchen")!.text;
    expect(k).not.toMatch(/-- \w+ --/);
    expect(k).not.toContain("Held:");
    // The stored number is kept on the order line itself.
    expect((await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where order_id = ${o} order by sort`).map((r) => r.course_no)).toEqual([1, 2]);
  });
});

describe("held courses, routed per destination", () => {
  let orderId: string;

  it("each ticket hears only of held courses whose held lines route to its destination", async () => {
    orderId = await open(ids.t4);
    await add(orderId, [{ product_id: ids.soup }, { product_id: ids.kopi }]);
    await add(orderId, [{ product_id: ids.steak, hold: true }, { product_id: ids.cake, quantity: 2, hold: true }, { product_id: ids.port, hold: true }]);
    await fire(orderId);
    const list = await tickets(orderId);
    const hot = list.find((t) => t.destination_id === ids.hot)!;
    const bar = list.find((t) => t.destination_id === ids.bar)!;
    expect(hot.held_courses).toEqual([
      { course_no: 2, name: "Mains", quantity: 1 },
      { course_no: 3, name: "Desserts", quantity: 2 },
    ]);
    // The bar's only held item is the port: it never hears of the kitchen's held steak or cake.
    expect(bar.held_courses).toEqual([{ course_no: 3, name: "Desserts", quantity: 1 }]);
  });

  it("a bar display station's board shows the same, and nothing of the kitchen's", async () => {
    const mine = (await board(tokens.dBar)).data.filter((t) => t.order_id === orderId);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.held_courses).toEqual([{ course_no: 3, name: "Desserts", quantity: 1 }]);
    expect(JSON.stringify(mine)).not.toContain("Mains");
  });

  it("each printer's ticket names only its own held courses in the footer; no HOLD ticket is printed in advance", async () => {
    const all = await jobs(orderId);
    const kitchen = all.filter((j) => j.kind === "kitchen");
    expect(kitchen.map((j) => j.printer_id).sort()).toEqual([ids.kitchenPrinter, ids.barPrinter].sort());
    const k = kitchen.find((j) => j.printer_id === ids.kitchenPrinter)!.text;
    const b = kitchen.find((j) => j.printer_id === ids.barPrinter)!.text;
    // Counted as the display counts them (held_courses above): one steak, two cakes at the kitchen; the port at the bar.
    expect(k).toContain("Held: Mains 1 · Desserts 2");
    expect(b).toContain("Held: Desserts 1");
    expect(b).not.toContain("Mains");
    expect(k).not.toContain("Port");
    for (const j of kitchen) expect(j.text).not.toMatch(/Steak|Cake/);
  });

  it("held courses are the current names, and go once their lines are sent", async () => {
    await setNames(["Starters", "Mains", "Sweets"]);
    try {
      const hot = (await tickets(orderId)).find((t) => t.destination_id === ids.hot)!;
      expect(hot.held_courses?.map((h) => h.name)).toEqual(["Mains", "Sweets"]);
    } finally {
      await setNames(NAMES);
    }
    await must("POST", `/v1/orders/${orderId}/fire`, tokens.server, { include_held: true });
    const list = await tickets(orderId);
    for (const t of list) expect(t.held_courses).toEqual([]);
    // The held lines arrive as a new round: a ticket of its own with its courses as sections.
    const second = list.find((t) => t.destination_id === ids.hot && t.round_no === 2)!;
    expect(courseOf(second)).toEqual([
      ["Steak", 2, "Mains"],
      ["Cake", 3, "Desserts"],
    ]);
  });

  it("a voided held line is not held", async () => {
    const o = await open(ids.t5);
    await add(o, [{ product_id: ids.soup }]);
    const [steak] = await add(o, [{ product_id: ids.steak, hold: true }]);
    await fire(o);
    const s = await must<{ data: { version: number } }>("GET", `/v1/orders/${o}`, tokens.server);
    await must("POST", `/v1/orders/${o}/lines/${steak}/void`, tokens.manager, { expected_version: s.data.version, reason_id: ids.reason });
    const [hot] = await tickets(o);
    expect(hot!.held_courses).toEqual([]);
  });
});

describe("a guest's QR round still waiting for staff is not held", () => {
  it("its lines (held, in a pending round) are never a held course on the ticket or the print", async () => {
    const o = await open(ids.t6);
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${ids.t6}/qr/rotate`, A.admin.token, {});
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: "device-courses-kitchen-01" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const round = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.steak, quantity: 1 }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    // The guest's steak is a held line with a course, in a round staff have not accepted.
    expect(await db.sql<{ status: string; course_no: number | null }[]>`select l.status, l.course_no from order_lines l join guest_rounds r on r.id = l.round_id where l.order_id = ${o} and r.status = 'pending'`).toEqual([{ status: "held", course_no: 2 }]);
    await add(o, [{ product_id: ids.soup }]);
    await fire(o);
    const [hot] = await tickets(o);
    expect(hot!.held_courses).toEqual([]);
    const k = (await jobs(o)).find((j) => j.kind === "kitchen")!.text;
    expect(k).not.toContain("Held:");
  });
});

describe("reprints and void chits", () => {
  let orderId: string;

  it("a reprint keeps the headings but not the held footer, which may no longer be true", async () => {
    orderId = await open(ids.t7);
    await add(orderId, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    await add(orderId, [{ product_id: ids.cake, hold: true }]);
    await fire(orderId);
    const original = (await jobs(orderId)).find((j) => j.kind === "kitchen" && j.printer_id === ids.kitchenPrinter)!;
    expect(original.text).toContain("Held: Desserts");
    const re = await must<{ data: { id: string }[] }>("POST", `/v1/print-jobs/${original.id}/reprint`, tokens.manager, {});
    const reprint = (await jobs(orderId)).find((j) => j.id === re.data[0]!.id)!;
    expect(reprint.text).toContain("REPRINT");
    expect(at(reprint.text, "-- Starters --")).toBeLessThan(at(reprint.text, "-- Mains --"));
    expect(reprint.text).not.toContain("Held:");
  });

  it("a void chit shows the line under its course as it was sent, after a rename", async () => {
    await setNames(["Small plates", "Big plates", "Desserts"]);
    try {
      const [, steak] = (await db.sql<{ id: string }[]>`select id from order_lines where order_id = ${orderId} order by sort`).map((r) => r.id);
      const s = await must<{ data: { version: number } }>("GET", `/v1/orders/${orderId}`, tokens.server);
      await must("POST", `/v1/orders/${orderId}/lines/${steak}/void`, tokens.manager, { expected_version: s.data.version, reason_id: ids.reason });
      const chit = (await jobs(orderId)).find((j) => j.kind === "void")!;
      expect(chit.text).toContain("VOID");
      expect(at(chit.text, "-- Mains --")).toBeGreaterThan(-1);
      expect(at(chit.text, "-- Mains --")).toBeLessThan(at(chit.text, "Steak"));
      expect(chit.text).not.toContain("Big plates");
      expect(chit.text).not.toContain("Held:");
    } finally {
      await setNames(NAMES);
    }
  });

  it("the void flags the ticket changed and leaves its courses as they were", async () => {
    const hot = (await tickets(orderId)).find((t) => t.destination_id === ids.hot)!;
    expect(hot.changed).toBe(true);
    expect(hot.lines.map((l) => [l.name, l.voided_quantity, l.course_name])).toEqual([
      ["SOUP", 0, "Starters"],
      ["Steak", 1, "Mains"],
    ]);
  });
});

describe("bump, recall and the all-day count", () => {
  it("keep working on a ticket with several courses, and a recalled ticket keeps its courses", async () => {
    const allDay = async () => Object.fromEntries((await must<{ data: { name: string; quantity: number }[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets/all-day?destination_id=${ids.hot}`, tokens.server)).data.map((r) => [r.name, r.quantity]));
    const before = await allDay();
    const o = await open(ids.t8);
    await add(o, [{ product_id: ids.soup, quantity: 3 }, { product_id: ids.steak, quantity: 2 }]);
    await fire(o);
    // The new ticket adds exactly its own items to the count, whatever else is on the board.
    expect(await allDay()).toEqual({ ...before, SOUP: (before.SOUP ?? 0) + 3, Steak: (before.Steak ?? 0) + 2 });
    const [hot] = await tickets(o);
    const bumped = await must<{ data: Ticket }>("POST", `/v1/kitchen-tickets/${hot!.id}/bump`, tokens.server, {});
    expect(bumped.data.status).toBe("ready");
    expect(courseOf(bumped.data)).toEqual([
      ["SOUP", 1, "Starters"],
      ["Steak", 2, "Mains"],
    ]);
    expect(bumped.data.held_courses).toEqual([]);
    const done = (await board(tokens.server, `?done=true&destination_id=${ids.hot}`)).data.find((t) => t.id === hot!.id)!;
    expect(courseOf(done)).toEqual(courseOf(bumped.data));
    const recalled = await must<{ data: Ticket }>("POST", `/v1/kitchen-tickets/${hot!.id}/recall`, tokens.server, {});
    expect(recalled.data.status).toBe("recalled");
    expect(courseOf(recalled.data)).toEqual(courseOf(bumped.data));
  });
});

describe("a merchant with no course names", () => {
  it("gets none of the new fields on a ticket, and its print documents carry no course", async () => {
    const o = (await must<{ data: { id: string } }>("POST", "/v1/orders", tokens.bServer, { order_id: randomUUID(), order_type: "dine_in", table_id: ids.bTable, pax: 2 })).data.id;
    await add(o, [{ product_id: ids.bLaksa }], tokens.bServer);
    await add(o, [{ product_id: ids.bLaksa, hold: true }], tokens.bServer);
    await fire(o, tokens.bServer);
    const [t] = await tickets(o, tokens.bServer, B.outletId);
    expect(Object.keys(t!)).not.toContain("held_courses");
    for (const l of t!.lines) {
      expect(Object.keys(l)).not.toContain("course_no");
      expect(Object.keys(l)).not.toContain("course_name");
    }
    const docs = await db.sql<{ document: unknown }[]>`select document from print_jobs where order_id = ${o}`;
    expect(docs.length).toBeGreaterThan(0);
    for (const d of docs) expect(JSON.stringify(d.document)).not.toMatch(/course|held/);
  });
});

describe("relays and agents", () => {
  it("an agent reads the courses and held courses on the board, and still cannot act on a ticket", async () => {
    const r = await call<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets`, { token: tokens.agent });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const coursed = r.body.data.filter((t) => t.lines.some((l) => l.course_name));
    expect(coursed.length).toBeGreaterThan(0);
    // The only order on the board with a held course: table T7's cake, held in Desserts, for the Hot line.
    const [t7] = await db.sql<{ id: string }[]>`select id from orders where table_id = ${ids.t7}`;
    expect(r.body.data.filter((t) => (t.held_courses ?? []).length > 0).map((t) => [t.order_id, t.destination_id, t.held_courses])).toEqual([[t7!.id, ids.hot, [{ course_no: 3, name: "Desserts", quantity: 1 }]]]);
    expect((await call("POST", `/v1/kitchen-tickets/${coursed[0]!.id}/bump`, { token: tokens.agent, body: {} })).status).toBe(403);
  });

  it("a relay claims a coursed kitchen job and gets its headings, and still cannot read the tickets", async () => {
    const queued = await must<{ data: { id: string; text: string }[] }>("GET", `/v1/relays/${ids.relay}/jobs`, tokens.relay);
    const coursed = queued.data.find((j) => /-- Starters --/.test(j.text));
    expect(coursed).toBeDefined();
    const claimed = await call<{ data: { text: string; payload: string } }>("POST", `/v1/relays/${ids.relay}/jobs/${coursed!.id}/claim`, { token: tokens.relay, body: {} });
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
    expect(Buffer.from(claimed.body.data.payload, "base64").toString("latin1")).toContain("-- Starters --");
    expect((await call("GET", `/v1/outlets/${A.outletId}/kitchen-tickets`, { token: tokens.relay })).status).toBe(403);
  });

  it("in the database: the agent role may read the new columns and never write them; relay and guest roles cannot read them", async () => {
    const priv = async (role: string, column: string, kind: string) => (await db.sql<{ ok: boolean }[]>`select has_column_privilege(${role}, 'kitchen_ticket_lines', ${column}, ${kind}) as ok`)[0]!.ok;
    for (const column of ["course_no", "course_name"]) {
      expect(await priv("app_agent", column, "SELECT"), column).toBe(true);
      expect(await priv("app_agent", column, "UPDATE"), column).toBe(false);
      expect(await priv("app_agent", column, "INSERT"), column).toBe(false);
      expect(await priv("app_authenticated", column, "SELECT"), column).toBe(true);
      for (const role of ["app_relay", "app_guest"]) expect(await priv(role, column, "SELECT"), `${role} ${column}`).toBe(false);
    }
    // The held-courses read itself (with its join on orders and guest rounds), run as the agent: the database role,
    // the merchant, outlet and brand scope set as a request sets them.
    const agent = { type: "agent" as const, id: randomUUID(), merchantId: A.merchantId, role: "manager" as const, name: "Kitchen watcher", outletIds: [A.outletId], brandIds: [], identityId: randomUUID(), sessionId: randomUUID(), onBehalfOf: null, riskCeiling: "T1", toolsets: ["kitchen"] };
    const orderIds = (await db.sql<{ id: string }[]>`select distinct order_id as id from kitchen_tickets where merchant_id = ${A.merchantId}`).map((r) => r.id);
    const asAgent = await withTransaction(async (ctx) => {
      await applyRls(ctx, agent);
      const [role] = await ctx.sql<{ r: string }[]>`select current_user as r`;
      const [copied] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from kitchen_ticket_lines where course_name is not null`;
      return { role: role!.r, copied: copied!.n, ...(await heldForBoard(orderIds, [A.outletId], NAMES.length)) };
    });
    expect(asAgent.role).toBe("app_agent");
    expect(asAgent.copied).toBeGreaterThan(0);
    const [t7] = await db.sql<{ id: string }[]>`select id from orders where table_id = ${ids.t7}`;
    expect(asAgent.lines.map((l) => [l.order_id, l.course_no, l.quantity, l.tags])).toEqual([[t7!.id, 3, 1, ["kitchen"]]]);
    expect(asAgent.destinations.map((d) => d.id).sort()).toEqual([ids.hot, ids.bar].sort());
    // And the same read with no row-level security drops nothing the agent should see.
    const unscoped = await withTransaction(() => heldForBoard(orderIds, [A.outletId], NAMES.length));
    expect(asAgent.lines).toEqual(unscoped.lines);
  });
});
