import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { applyRls } from "../src/middleware/pipeline.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { api, freshDb, seedMerchant, sgSeedRules, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A guest's allergies flagged on an order line: codes from the shared allergen list, validated on the way in (staff and
 * guest alike), stored sorted, part of the line through every later step (send, hold and fire, a course move, a table
 * move, a split, a partial void), part of what makes two taps the same item, and copied onto the kitchen display and
 * the printed kitchen ticket, reprints included.
 */

let db: TestDb;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const KEYS = ["soup", "steak", "kopi", "menu", "link", "qrLink", "area", "pos", "printer", "hot", "reason", "bLaksa", "bMenu", "bLink", "bPos"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tokens: Record<"pos" | "server" | "manager" | "bServer", string> = {} as never;

type Line = { id: string; product_id: string; status: string; quantity: number; course_no?: number | null; allergy_flags: string[] };
type Snap = { id: string; table_id: string | null; lines: Line[]; checks: { id: string }[] };
type TicketLine = { order_line_id: string; name: string; allergy_flags: string[] };
type Ticket = { id: string; lines: TicketLine[] };
type Job = { id: string; kind: string; text: string };

const must = async <T = unknown>(method: string, path: string, token: string, body?: unknown) => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const pair = async (stationId: string, adminToken: string) => {
  const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, adminToken, {});
  return (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
};
const signIn = async (station: string, pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin } })).body.data.session_token;
/** A new table of its own, so each test's order is the only one on it. */
const newTable = async () => {
  const id = randomUUID();
  await must("POST", "/v1/tables", A.admin.token, { id, outlet_id: A.outletId, area_id: ids.area, name: `T${id.slice(0, 4)}` });
  return id;
};
const open = async (table?: string) => (await must<{ data: Snap }>("POST", "/v1/orders", tokens.server, { order_id: randomUUID(), order_type: "dine_in", table_id: table ?? (await newTable()), pax: 2 })).data.id;
const addRaw = (orderId: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}, token = tokens.server) => call<{ data: Snap; code?: string; merged?: Record<string, string> }>("POST", `/v1/orders/${orderId}/lines`, { token, body: { lines: lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l })), ...extra } });
const add = async (orderId: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
  const r = await addRaw(orderId, lines, extra);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const snap = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, tokens.server)).data;
const flagsOf = async (orderId: string) => (await snap(orderId)).lines.filter((l) => l.status !== "voided").map((l) => [l.product_id, l.allergy_flags]);
const fire = (orderId: string, body: Record<string, unknown> = {}) => must("POST", `/v1/orders/${orderId}/fire`, tokens.server, body);
const tickets = async (orderId: string) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets?order_id=${orderId}`, tokens.server)).data;
const jobs = async (orderId: string) => (await must<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?order_id=${orderId}`, A.admin.token)).data;
/** Each ticket line's name and flags, across every ticket of the order. */
const ticketFlags = async (orderId: string) => (await tickets(orderId)).flatMap((t) => t.lines.map((l) => [l.name, l.allergy_flags]));

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { course_names: ["Starters", "Mains"] });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"], default_course_no: 2 });
  await must("POST", "/v1/products", t, { id: ids.kopi, name: "Kopi", price: 180, tags: ["kitchen"] });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [ids.soup, ids.steak, ids.kopi].map((product_id) => ({ product_id })) }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  await must("POST", "/v1/void-reasons", t, { id: ids.reason, name: "Mistake" });
  await must("POST", "/v1/printers", t, { id: ids.printer, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", is_default_kitchen: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: A.outletId, name: "Hot line", is_default: true });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  tokens.pos = await pair(ids.pos, t);
  tokens.server = await signIn(tokens.pos, "444444");
  tokens.manager = await signIn(tokens.pos, "222222");
  const bt = B.admin.token;
  await must("POST", "/v1/products", bt, { id: ids.bLaksa, name: "Laksa", price: 1600 });
  await must("POST", "/v1/menus", bt, { id: ids.bMenu, brand_id: B.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.bLaksa }] }] });
  await must("POST", "/v1/channel-links", bt, { id: ids.bLink, channel: "pos", outlet_id: B.outletId, brand_id: B.brandId, menu_id: ids.bMenu });
  await must("POST", "/v1/stations", bt, { id: ids.bPos, outlet_id: B.outletId, brand_id: B.brandId, name: "Floor" });
  tokens.bServer = await signIn(await pair(ids.bPos, bt), "444444");
});
afterAll(async () => {
  await db.drop();
});

describe("validation", () => {
  it("a line has none unless flagged; flags are stored once each, in the list's order", async () => {
    const o = await open();
    await add(o, [{ product_id: ids.kopi }, { product_id: ids.soup, allergy_flags: ["milk", "peanuts", "milk", "gluten"] }]);
    expect(await flagsOf(o)).toEqual([
      [ids.kopi, []],
      [ids.soup, ["gluten", "peanuts", "milk"]],
    ]);
  });

  it("refuses a code that is not on the list, on add and update, and changes nothing", async () => {
    const o = await open();
    for (const bad of [["nuts"], ["Peanuts"], [""], ["milk", "shellfish"]]) {
      const r = await addRaw(o, [{ product_id: ids.kopi, allergy_flags: bad }]);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.code).toBe("validation");
    }
    // More codes than the list has is refused too.
    expect((await addRaw(o, [{ product_id: ids.kopi, allergy_flags: Array(15).fill("milk") }])).status).toBe(400);
    expect((await snap(o)).lines).toEqual([]);
    const [line] = (await add(o, [{ product_id: ids.kopi, allergy_flags: ["sesame"] }])).data.lines;
    const upd = await call<{ code: string }>("PATCH", `/v1/orders/${o}/lines/${line!.id}`, { token: tokens.server, body: { allergy_flags: ["sesame", "chilli"] } });
    expect(upd.status).toBe(400);
    expect(upd.body.code).toBe("validation");
    expect(await flagsOf(o)).toEqual([[ids.kopi, ["sesame"]]]);
  });

  it("lines.update replaces the flags, keeps them when left out, clears them with an empty list, and emits them", async () => {
    const o = await open();
    const [line] = (await add(o, [{ product_id: ids.kopi }])).data.lines;
    const set = await must<{ events: { type: string }[] }>("PATCH", `/v1/orders/${o}/lines/${line!.id}`, tokens.server, { allergy_flags: ["milk", "eggs"] });
    expect(set.events.map((e) => e.type)).toContain("line.updated");
    const [ev] = await db.sql<{ payload: { allergy_flags: string[] } }[]>`select payload from events where aggregate_id = ${o} and type = 'line.updated' order by seq desc limit 1`;
    expect(ev!.payload.allergy_flags).toEqual(["eggs", "milk"]);
    expect(await flagsOf(o)).toEqual([[ids.kopi, ["eggs", "milk"]]]);
    await must("PATCH", `/v1/orders/${o}/lines/${line!.id}`, tokens.server, { notes: "hot", quantity: 2 });
    expect(await flagsOf(o)).toEqual([[ids.kopi, ["eggs", "milk"]]]);
    await must("PATCH", `/v1/orders/${o}/lines/${line!.id}`, tokens.server, { allergy_flags: [] });
    expect(await flagsOf(o)).toEqual([[ids.kopi, []]]);
  });

  it("a sent line's flags cannot be changed", async () => {
    const o = await open();
    const [line] = (await add(o, [{ product_id: ids.kopi, allergy_flags: ["soy"] }])).data.lines;
    await fire(o);
    const r = await call<{ code: string }>("PATCH", `/v1/orders/${o}/lines/${line!.id}`, { token: tokens.server, body: { allergy_flags: [] } });
    expect(r.status).toBe(409);
    expect(await flagsOf(o)).toEqual([[ids.kopi, ["soy"]]]);
  });
});

describe("tenancy", () => {
  it("another merchant neither reads nor writes a line's flags; row-level security keeps the column to its merchant", async () => {
    const o = await open();
    const [line] = (await add(o, [{ product_id: ids.kopi, allergy_flags: ["lupin"] }])).data.lines;
    expect((await call("GET", `/v1/orders/${o}`, { token: tokens.bServer })).status).toBe(404);
    expect((await call("PATCH", `/v1/orders/${o}/lines/${line!.id}`, { token: tokens.bServer, body: { allergy_flags: [] } })).status).toBe(404);
    // B's own order is unaffected by A's flags and takes its own.
    const bo = (await must<{ data: Snap }>("POST", "/v1/orders", tokens.bServer, { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "B" })).data.id;
    await must("POST", `/v1/orders/${bo}/lines`, tokens.bServer, { lines: [{ line_id: randomUUID(), product_id: ids.bLaksa, quantity: 1, allergy_flags: ["fish"] }] });
    const read = (merchantId: string) =>
      withTransaction(async (ctx) => {
        await applyRls(ctx, { type: "staff", id: randomUUID(), merchantId, role: "manager", name: "Reader", outletIds: [], brandIds: [], riskCeiling: null, via: "backoffice" } as never);
        return (await ctx.sql<{ flags: string[] }[]>`select allergy_flags as flags from order_lines where allergy_flags <> '{}' order by allergy_flags`).map((r) => r.flags);
      });
    const asB = await read(B.merchantId);
    expect(asB).toEqual([["fish"]]);
    expect((await read(A.merchantId)).flat()).toContain("lupin");
    expect((await read(A.merchantId)).flat()).not.toContain("fish");
    const priv = async (role: string, table: string, kind: string) => (await db.sql<{ ok: boolean }[]>`select has_column_privilege(${role}, ${table}, 'allergy_flags', ${kind}) as ok`)[0]!.ok;
    expect(await priv("app_authenticated", "order_lines", "SELECT")).toBe(true);
    expect(await priv("app_authenticated", "kitchen_ticket_lines", "SELECT")).toBe(true);
    expect(await priv("app_guest", "order_lines", "SELECT")).toBe(true);
    expect(await priv("app_guest", "kitchen_ticket_lines", "SELECT")).toBe(false);
    expect(await priv("app_relay", "order_lines", "SELECT")).toBe(false);
  });
});

describe("the kitchen sees them", () => {
  it("a plain send: the display ticket line and the printed ticket carry the flags; a line with none shows nothing; a reprint keeps them", async () => {
    const o = await open();
    await add(o, [{ product_id: ids.kopi, allergy_flags: ["peanuts", "milk"] }, { product_id: ids.kopi, notes: "kosong" }]);
    await fire(o);
    expect(await ticketFlags(o)).toEqual([
      ["Kopi", ["peanuts", "milk"]],
      ["Kopi", []],
    ]);
    const [kitchen] = (await jobs(o)).filter((j) => j.kind === "kitchen");
    const rows = kitchen!.text.split("\n");
    const at = rows.findIndex((r) => r.includes("ALLERGY: PEANUTS, MILK"));
    expect(at).toBeGreaterThan(0);
    expect(rows[at - 1]).toContain("Kopi");
    expect(kitchen!.text.match(/ALLERGY:/g)).toHaveLength(1);
    const re = await must<{ data: { id: string }[] }>("POST", `/v1/print-jobs/${kitchen!.id}/reprint`, tokens.manager, {});
    const reprint = (await jobs(o)).find((j) => j.id === re.data[0]!.id)!;
    expect(reprint.text).toContain("REPRINT");
    expect(reprint.text).toContain("ALLERGY: PEANUTS, MILK");
    // Still on the line once sent.
    expect(await flagsOf(o)).toEqual([
      [ids.kopi, ["peanuts", "milk"]],
      [ids.kopi, []],
    ]);
  });

  it("a held course fired later, after a course move: its ticket and print carry the flags", async () => {
    const o = await open();
    const added = await add(o, [{ product_id: ids.soup }, { product_id: ids.steak, allergy_flags: ["celery"] }, { product_id: ids.soup, allergy_flags: ["mustard"] }]);
    const movedId = added.data.lines.find((l) => l.allergy_flags.includes("mustard"))!.id;
    // A course move: the mustard soup goes to the mains, with its flags.
    await must("PATCH", `/v1/orders/${o}/lines/${movedId}`, tokens.server, { course_no: 2 });
    await must("POST", `/v1/orders/${o}/courses/2/hold`, tokens.server, {});
    const held = await snap(o);
    expect(held.lines.filter((l) => l.status === "held").map((l) => [l.course_no, l.allergy_flags])).toEqual([
      [2, ["celery"]],
      [2, ["mustard"]],
    ]);
    await fire(o);
    expect(await ticketFlags(o)).toEqual([["Soup", []]]);
    await fire(o, { course_no: 2 });
    expect(await ticketFlags(o)).toEqual([
      ["Soup", []],
      ["Steak", ["celery"]],
      ["Soup", ["mustard"]],
    ]);
    const prints = (await jobs(o)).filter((j) => j.kind === "kitchen").map((j) => j.text);
    const mains = prints.find((t) => t.includes("Steak"))!;
    expect(mains).toContain("ALLERGY: CELERY");
    expect(mains).toContain("ALLERGY: MUSTARD");
  });

  it("a partial void keeps the flags on the line that stays and on the voided part", async () => {
    const o = await open();
    const [line] = (await add(o, [{ product_id: ids.kopi, quantity: 3, allergy_flags: ["sulphites"] }])).data.lines;
    await fire(o);
    await must("POST", `/v1/orders/${o}/lines/${line!.id}/void`, tokens.manager, { quantity: 1, reason_id: ids.reason });
    expect((await snap(o)).lines.map((l) => [l.status, l.quantity, l.allergy_flags])).toEqual(expect.arrayContaining([
      ["fired", 2, ["sulphites"]],
      ["voided", 1, ["sulphites"]],
    ]));
  });
});

describe("the flags stay with the line", () => {
  it("through a table move and the send", async () => {
    const o = await open();
    await add(o, [{ product_id: ids.kopi, allergy_flags: ["molluscs", "crustaceans"] }, { product_id: ids.steak }]);
    const before = await flagsOf(o);
    expect(before).toEqual([
      [ids.kopi, ["crustaceans", "molluscs"]],
      [ids.steak, []],
    ]);
    const to = await newTable();
    await must("POST", `/v1/orders/${o}/move-table`, tokens.server, { table_id: to });
    expect((await snap(o)).table_id).toBe(to);
    expect(await flagsOf(o)).toEqual(before);
    await fire(o);
    expect(await flagsOf(o)).toEqual(before);
    expect(await ticketFlags(o)).toEqual(expect.arrayContaining([["Kopi", ["crustaceans", "molluscs"]]]));
  });
});

describe("merging the same item", () => {
  it("the same flags (in any order) merge; other flags, or none, are another line", async () => {
    const o = await open();
    await add(o, [{ product_id: ids.kopi, allergy_flags: ["milk", "soy"] }], { merge: true });
    const same = await add(o, [{ product_id: ids.kopi, allergy_flags: ["soy", "milk"] }], { merge: true });
    expect(Object.keys(same.merged ?? {})).toHaveLength(1);
    const other = await add(o, [{ product_id: ids.kopi, allergy_flags: ["milk"] }], { merge: true });
    expect(other.merged).toEqual({});
    const none = await add(o, [{ product_id: ids.kopi }], { merge: true });
    expect(none.merged).toEqual({});
    expect((await snap(o)).lines.map((l) => [l.quantity, l.allergy_flags])).toEqual([
      [2, ["soy", "milk"]],
      [1, ["milk"]],
      [1, []],
    ]);
  });

  it("a repeated add (same line_id) with other flags is refused, not answered as the first; the same flags in another order are a repeat", async () => {
    const o = await open();
    const line_id = randomUUID();
    await add(o, [{ line_id, product_id: ids.kopi, allergy_flags: ["milk", "soy"] }], { merge: true });
    const again = await add(o, [{ line_id, product_id: ids.kopi, allergy_flags: ["soy", "milk"] }], { merge: true });
    expect(again.data.lines).toHaveLength(1);
    for (const flags of [["milk"], [], ["milk", "soy", "eggs"]]) {
      const r = await addRaw(o, [{ line_id, product_id: ids.kopi, allergy_flags: flags }], { merge: true });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: "state_conflict", details: { reason: "lines_already_added", line_ids: [line_id] } });
    }
    // A line merged into another is checked against the flags it was added with.
    const joined = randomUUID();
    const m = await add(o, [{ line_id: joined, product_id: ids.kopi, allergy_flags: ["soy", "milk"] }], { merge: true });
    expect(Object.keys(m.merged ?? {})).toEqual([joined]);
    expect((await add(o, [{ line_id: joined, product_id: ids.kopi, allergy_flags: ["milk", "soy"] }], { merge: true })).merged).toEqual(m.merged);
    expect((await addRaw(o, [{ line_id: joined, product_id: ids.kopi }], { merge: true })).status).toBe(409);
    expect((await snap(o)).lines.map((l) => [l.quantity, l.allergy_flags])).toEqual([[2, ["soy", "milk"]]]);
  });

  it("lines of one request with other flags stay apart", async () => {
    const o = await open();
    const r = await add(o, [{ product_id: ids.kopi }, { product_id: ids.kopi, allergy_flags: ["eggs"] }, { product_id: ids.kopi }], { merge: true });
    expect(r.data.lines.map((l) => [l.quantity, l.allergy_flags])).toEqual([
      [2, []],
      [1, ["eggs"]],
    ]);
  });
});

describe("a guest's round", () => {
  it("validates the flags as staff's are, and the accepted round reaches the kitchen with them", async () => {
    const table = await newTable();
    const o = await open(table);
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, A.admin.token, {});
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: "device-allergy-flags-01" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const g = session.body.data.guest_token;
    const bad = await call<{ code: string }>("POST", "/v1/guest/rounds", { token: g, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 1, allergy_flags: ["nuts"] }] } });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation");
    const quote = await call("POST", "/v1/guest/rounds/quote", { token: g, body: { lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 1, allergy_flags: ["nuts"] }] } });
    expect(quote.status).toBe(400);
    const roundId = randomUUID();
    const round = await call<{ data: { lines: { name: string; allergy_flags: string[] }[] } }>("POST", "/v1/guest/rounds", { token: g, body: { round_id: roundId, lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 1, allergy_flags: ["tree_nuts", "gluten"] }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    expect(round.body.data.lines.map((l) => l.allergy_flags)).toContainEqual(["gluten", "tree_nuts"]);
    // Staff see the flags on the waiting round, then accept it.
    const waiting = await must<{ data: { id: string; lines: { allergy_flags: string[] }[] }[] }>("GET", `/v1/outlets/${A.outletId}/rounds?status=pending`, tokens.server);
    expect(waiting.data.find((r) => r.id === roundId)!.lines.map((l) => l.allergy_flags)).toEqual([["gluten", "tree_nuts"]]);
    await must("POST", `/v1/rounds/${roundId}/accept`, tokens.server, {});
    if ((await tickets(o)).length === 0) await fire(o);
    expect(await ticketFlags(o)).toEqual([["Kopi", ["gluten", "tree_nuts"]]]);
    expect((await jobs(o)).find((j) => j.kind === "kitchen")!.text).toContain("ALLERGY: GLUTEN, TREE NUTS");
  });
});
