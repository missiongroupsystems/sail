import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { OPERATIONS, operation } from "@sail/shared";
import { withTransaction } from "../src/db/client.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { localSubject } from "../src/auth/identity.js";
import { api, backOfficeSession, freshDb, seedMerchant, sgSeedRules, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Courses in the kitchen, the cases a review found: a void chit's course is the one this line was sent with (not
 * another line's of the same name), a rerouted ticket drops its Held footer as a reprint does, a void after courses
 * were switched off keeps the heading as sent, held courses follow ticket visibility under brand scope, a guest's send
 * copies courses, a station printer's footer, and a destination archived between the fire and the read.
 */

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["bread", "soup", "steak", "cake", "kopi", "menu", "link", "qrLink", "area", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "reason", "pos", "pos2", "kitchenPrinter", "passPrinter", "floorPrinter", "hot", "bar", "other"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tokens: Record<"server" | "manager" | "server2", string> = {} as never;

type Line = { id: string; order_line_id: string; name: string; quantity: number; course_no?: number | null; course_name?: string | null };
type Held = { course_no: number; name: string; quantity: number };
type Ticket = { id: string; destination_id: string; order_id: string; round_no: number; lines: Line[]; held_courses?: Held[] };
type Job = { id: string; kind: string; printer_id: string; text: string; status: string; created_at: string };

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
const fire = (orderId: string, token = tokens.server, body: Record<string, unknown> = {}) => must("POST", `/v1/orders/${orderId}/fire`, token, body);
const voidLine = async (orderId: string, lineId: string) => {
  const s = await must<{ data: { version: number } }>("GET", `/v1/orders/${orderId}`, tokens.server);
  await must("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, tokens.manager, { expected_version: s.data.version, reason_id: ids.reason });
};
const tickets = async (orderId: string, token = tokens.server) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets?order_id=${orderId}`, token)).data;
const board = async (token: string) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets`, token)).data;
const jobs = async (orderId: string) => (await must<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?order_id=${orderId}`, A.admin.token)).data;
/** The rows of a printed ticket between the rule under its printed time and the next rule: the items, with their headings. */
const items = (text: string) => {
  const rows = text.split("\n");
  const from = rows.findIndex((r) => /\b\d{4}, \d{1,2}[:.]\d{2}/.test(r)) + 1;
  const end = rows.findIndex((r, i) => i > from && /^-+$/.test(r.trim()));
  return rows.slice(from + 1, end).map((r) => r.trimEnd()).filter((r) => r.trim().length > 0);
};
/** Course headings on a printed ticket. */
const headings = (text: string) => text.split("\n").filter((r) => /^\s*-- .+ --\s*$/.test(r)).map((r) => r.trim());

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await setNames(NAMES);
  await must("POST", "/v1/products", t, { id: ids.bread, name: "Bread", price: 300 });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", kitchen_name: "SOUP", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.kopi, name: "Kopi", price: 180, tags: ["bar"] });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.bread, ids.soup, ids.steak, ids.cake, ids.kopi].map((product_id) => ({ product_id })) }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  // Hold orders off: the seating's first phone sends straight away, another phone's round waits for staff.
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: false });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  for (const k of ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"] as const) await must("POST", "/v1/tables", t, { id: ids[k], outlet_id: A.outletId, area_id: ids.area, name: k.toUpperCase() });
  await must("POST", "/v1/void-reasons", t, { id: ids.reason, name: "Mistake" });
  await must("POST", "/v1/printers", t, { id: ids.kitchenPrinter, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", include_tags: ["kitchen"] });
  await must("POST", "/v1/printers", t, { id: ids.passPrinter, outlet_id: A.outletId, name: "Pass", ip: "10.0.0.2", is_default_kitchen: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: A.outletId, name: "Hot line", include_tags: ["kitchen"], is_default: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.bar, outlet_id: A.outletId, name: "Bar", include_tags: ["bar"] });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  await must("POST", "/v1/stations", t, { id: ids.pos2, outlet_id: A.outletId, brand_id: A.brandId, name: "Terrace" });
  // A printer bound to the Terrace station, for its kitchen items: it prints only what is sent from there.
  await must("POST", "/v1/printers", t, { id: ids.floorPrinter, outlet_id: A.outletId, name: "Terrace printer", ip: "10.0.0.4", station_id: ids.pos2, include_tags: ["kitchen"] });
  const signIn = async (station: string, pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin } })).body.data.session_token;
  const pos = await pair(ids.pos, t);
  tokens.server = await signIn(pos, "444444");
  tokens.manager = await signIn(pos, "222222");
  tokens.server2 = await signIn(await pair(ids.pos2, t), "444444");
});
afterAll(async () => {
  await db.drop();
});

describe("a void chit shows the course this line was sent with", () => {
  let orderId: string;
  let soups: string[];

  beforeAll(async () => {
    // Three soups: one in Starters (its default), one moved to Mains, one with no course.
    orderId = await open(ids.t1);
    soups = await add(orderId, [{ product_id: ids.soup }, { product_id: ids.soup, course_no: 2 }, { product_id: ids.soup, course_no: null }]);
    await fire(orderId);
    const [hot] = await tickets(orderId);
    expect(hot!.lines.map((l) => [l.order_line_id, l.course_name])).toEqual([
      [soups[0], "Starters"],
      [soups[1], "Mains"],
      [soups[2], null],
    ]);
  });

  const chitFor = async (lineId: string) => {
    const before = new Set((await jobs(orderId)).map((j) => j.id));
    await voidLine(orderId, lineId);
    const fresh = (await jobs(orderId)).filter((j) => !before.has(j.id) && j.kind === "void");
    expect(fresh.map((j) => j.printer_id)).toEqual([ids.kitchenPrinter]);
    return fresh[0]!.text;
  };

  it("the soup moved to Mains prints under Mains, not under the other soup's Starters", async () => {
    const chit = await chitFor(soups[1]!);
    expect(headings(chit)).toEqual(["-- Mains --"]);
  });

  it("the soup with no course prints under no heading", async () => {
    const chit = await chitFor(soups[2]!);
    expect(headings(chit)).toEqual([]);
    expect(items(chit)).toEqual(["1  SOUP"]);
  });

  it("the soup in Starters prints under Starters", async () => {
    const chit = await chitFor(soups[0]!);
    expect(headings(chit)).toEqual(["-- Starters --"]);
  });

  it("with no display ticket line to copy from, a printed line counts only when it was sent in this line's own course", async () => {
    const o = await open(ids.t2);
    const [, mains, none] = await add(o, [{ product_id: ids.soup }, { product_id: ids.soup, course_no: 2 }, { product_id: ids.soup, course_no: null }]);
    await fire(o);
    // As for a line sent before display tickets kept their lines' courses: only the print knows the course.
    await db.sql`delete from kitchen_ticket_lines where order_line_id in (select id from order_lines where order_id = ${o})`;
    const before = new Set((await jobs(o)).map((j) => j.id));
    await voidLine(o, mains!);
    await voidLine(o, none!);
    const chits = (await jobs(o)).filter((j) => !before.has(j.id) && j.kind === "void").sort((a, b) => a.created_at.localeCompare(b.created_at));
    expect(chits.map((j) => headings(j.text))).toEqual([["-- Mains --"], []]);
  });
});

describe("a rerouted ticket", () => {
  it("drops its Held footer, as a reprint does, and keeps its headings", async () => {
    const o = await open(ids.t3);
    await add(o, [{ product_id: ids.soup }]);
    await add(o, [{ product_id: ids.steak, hold: true }]);
    await fire(o);
    const first = (await jobs(o)).find((j) => j.kind === "kitchen" && j.printer_id === ids.kitchenPrinter)!;
    expect(first.text).toContain("Held: Mains");
    // The Mains are sent, then the first ticket, still waiting, goes to the Pass printer.
    await fire(o, tokens.server, { include_held: true });
    const moved = await must<{ data: { id: string }[] }>("POST", "/v1/print-jobs/reroute", tokens.manager, { job_ids: [first.id], printer_id: ids.passPrinter });
    const rerouted = (await jobs(o)).find((j) => j.id === moved.data[0]!.id)!;
    expect(rerouted.printer_id).toBe(ids.passPrinter);
    expect(rerouted.text).not.toContain("Held:");
    expect(headings(rerouted.text)).toEqual(["-- Starters --"]);
    expect(items(rerouted.text)).toEqual(["-- Starters --", "1  SOUP"]);
  });
});

describe("a void after courses were switched off", () => {
  it("keeps the heading the line was sent with: the chit is a copy of the ticket", async () => {
    const o = await open(ids.t4);
    const [steak] = await add(o, [{ product_id: ids.steak }]);
    await fire(o);
    await setNames([]);
    try {
      const before = new Set((await jobs(o)).map((j) => j.id));
      await voidLine(o, steak!);
      const chit = (await jobs(o)).find((j) => !before.has(j.id) && j.kind === "void")!;
      expect(items(chit.text)).toEqual(["-- Mains --", "1  Steak"]);
    } finally {
      await setNames(NAMES);
    }
  });
});

describe("held courses follow ticket visibility under brand scope", () => {
  let orderId: string;
  let ownId: string;

  beforeAll(async () => {
    ownId = await open(ids.t9);
    await add(ownId, [{ product_id: ids.soup }]);
    await add(ownId, [{ product_id: ids.cake, hold: true }]);
    await fire(ownId);
    orderId = await open(ids.t5);
    await add(orderId, [{ product_id: ids.soup }]);
    await add(orderId, [{ product_id: ids.steak, hold: true }]);
    await fire(orderId);
    // An order of another brand on this outlet, as one left from before an outlet had one brand: the trigger that
    // keeps a new order on its outlet's brand is skipped for this one write.
    await db.sql`insert into brands (id, merchant_id, name) values (${ids.other}, ${A.merchantId}, 'Alpha Two')`;
    await db.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update orders set brand_id = ${ids.other} where id = ${orderId}`;
    });
  });

  const scopedTo = async (brandIds: string[]) => {
    const id = randomUUID();
    await db.sql`insert into staff (id, merchant_id, name, email, auth_subject, role, outlet_ids, brand_ids) values (${id}, ${A.merchantId}, ${"Scoped " + id.slice(0, 4)}, ${id + "@example.test"}, ${localSubject(id)}, 'manager', ${[A.outletId]}, ${brandIds})`;
    return backOfficeSession(db.sql, A.merchantId, id);
  };

  it("someone scoped to the outlet's brand does not see the other brand's ticket at all, so no held list reads as nothing held", async () => {
    const token = await scopedTo([A.brandId]);
    const seen = await board(token);
    expect(seen.map((t) => t.order_id)).not.toContain(orderId);
    expect(await tickets(orderId, token)).toEqual([]);
    // The brand's own tickets are there, with their held courses.
    expect(seen.filter((t) => t.order_id === ownId).map((t) => t.held_courses)).toEqual([[{ course_no: 3, name: "Desserts", quantity: 1 }]]);
  });

  it("someone who sees the ticket sees its held courses", async () => {
    for (const token of [await scopedTo([A.brandId, ids.other]), A.admin.token]) {
      const mine = (await board(token)).filter((t) => t.order_id === orderId);
      expect(mine.map((t) => [t.destination_id, t.held_courses])).toEqual([[ids.hot, [{ course_no: 2, name: "Mains", quantity: 1 }]]]);
    }
  });
});

describe("a guest's send copies courses onto the ticket lines", () => {
  const guest = async (table: string, device: string) => {
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, A.admin.token, {});
    const s = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: device }, idempotencyKey: null });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    return s.body.data.guest_token;
  };
  const submit = async (token: string, products: string[]) => {
    const roundId = randomUUID();
    const r = await call("POST", "/v1/guest/rounds", { token, body: { round_id: roundId, lines: products.map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return roundId;
  };

  it("rounds.submit on a link that sends straight away, then rounds.accept of another phone's round", async () => {
    const orderId = await open(ids.t6);
    const first = await guest(ids.t6, "device-course-fix-0001");
    await submit(first, [ids.soup, ids.steak]);
    const [sent] = await tickets(orderId);
    expect(sent!.lines.map((l) => [l.name, l.course_no, l.course_name])).toEqual([
      ["SOUP", 1, "Starters"],
      ["Steak", 2, "Mains"],
    ]);
    const second = await guest(ids.t6, "device-course-fix-0002");
    const waiting = await submit(second, [ids.cake]);
    expect((await tickets(orderId)).filter((t) => t.round_no === 2)).toEqual([]);
    await must("POST", `/v1/rounds/${waiting}/accept`, tokens.server, {});
    const accepted = (await tickets(orderId)).filter((t) => t.round_no === 2);
    expect(accepted.map((t) => t.lines.map((l) => [l.name, l.course_no, l.course_name]))).toEqual([[["Cake", 3, "Desserts"]]]);
    const print = (await jobs(orderId)).filter((j) => j.kind === "kitchen" && j.printer_id === ids.kitchenPrinter).sort((a, b) => a.created_at.localeCompare(b.created_at));
    expect(print.map((j) => headings(j.text))).toEqual([["-- Starters --", "-- Mains --"], ["-- Desserts --"]]);
  });
});

describe("a station printer's footer", () => {
  it("names the held courses that would route to it from its station", async () => {
    const o = await open(ids.t7, tokens.server2);
    await add(o, [{ product_id: ids.soup }], tokens.server2);
    await add(o, [{ product_id: ids.steak, hold: true }, { product_id: ids.bread, hold: true, course_no: 3 }], tokens.server2);
    await fire(o, tokens.server2);
    const kitchen = (await jobs(o)).filter((j) => j.kind === "kitchen");
    const footer = (printer: string) => kitchen.filter((j) => j.printer_id === printer).map((j) => j.text.split("\n").filter((r) => r.includes("Held:")).map((r) => r.trim()));
    // The steak would route to the Terrace printer (its station, the kitchen tag) and the Kitchen printer; the bread,
    // with no tag, only to the Pass printer, which got nothing now and so prints nothing.
    expect(footer(ids.floorPrinter)).toEqual([["Held: Mains 1"]]);
    expect(footer(ids.kitchenPrinter)).toEqual([["Held: Mains 1"]]);
    expect(footer(ids.passPrinter)).toEqual([]);
  });
});

describe("a destination archived between the fire and the read", () => {
  it("its ticket stays readable and hears of no held course, since nothing more will reach it; the live one is unchanged", async () => {
    const o = await open(ids.t8);
    await add(o, [{ product_id: ids.kopi }, { product_id: ids.soup }]);
    await add(o, [{ product_id: ids.kopi, hold: true, course_no: 2 }, { product_id: ids.steak, hold: true }]);
    await fire(o);
    const before = await tickets(o);
    expect(before.map((t) => [t.destination_id, t.held_courses])).toEqual(
      expect.arrayContaining([
        [ids.bar, [{ course_no: 2, name: "Mains", quantity: 1 }]],
        [ids.hot, [{ course_no: 2, name: "Mains", quantity: 1 }]],
      ]),
    );
    await must("PATCH", `/v1/display-destinations/${ids.bar}`, A.admin.token, { archived: true });
    try {
      const after = await tickets(o);
      // With the bar gone its held kopi would go to the Hot line, the default, when sent.
      expect(after.map((t) => [t.destination_id, t.held_courses]).sort()).toEqual(
        [
          [ids.bar, []],
          [ids.hot, [{ course_no: 2, name: "Mains", quantity: 2 }]],
        ].sort(),
      );
    } finally {
      await must("PATCH", `/v1/display-destinations/${ids.bar}`, A.admin.token, { archived: false });
    }
  });
});

describe("the tickets read says how held courses change", () => {
  it("held_courses is live, changes with no kitchen_ticket event, and a display refetches on order, line, round and course events", () => {
    const d = operation("kitchen_tickets.list").description;
    expect(d).toContain("`held_courses` is read live, not kept on the ticket, so it changes without any `kitchen_ticket.*` event");
    // course.held and course.released are not order.* events: a display that missed them would show a course held, or
    // not, after courses.hold or courses.release.
    expect(d).toContain("refetches on these events of the orders on its board: `course.held` and `course.released`, `order.fired` and `order.type_changed`, `line.*` and `round.*`; and on `menu.updated` (the course names)");
    for (const type of ["course.held", "course.released", "order.fired", "order.type_changed"]) expect(Object.values(OPERATIONS).some((o) => o.emits.includes(type)), type).toBe(true);
  });
});
