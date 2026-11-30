import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Courses with the bill and choice rules beside them: a choice counted more than once ("2× Ondeh ondeh") reads so under
 * its course on the kitchen ticket, the printed ticket and the staff's list of QR orders, and keeps its count when the
 * line moves to another course; and the course a line is in never decides which bill it is on. Lines stay on the bill
 * they were moved to whatever course they move to or is sent, and a line added later goes on an open bill, as without
 * courses.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const KEYS = ["box", "ondeh", "pandan", "soup", "group", "menu", "link", "qrLink", "printer", "hot", "area", "t1", "t2", "t3", "pos"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
let server = "";

type Line = { id: string; course_no?: number | null; modifiers: { product_id: string; quantity: number }[] };
type Check = { id: string; status: string; allocations: { line_id: string }[] };
type Snap = { id: string; lines: Line[]; checks: Check[] };
type Ticket = { order_id: string; lines: { order_line_id: string; name: string; modifiers: string[]; course_no?: number | null; course_name?: string | null }[] };
type Job = { kind: string; text: string };

const must = async <T = unknown>(method: string, path: string, token: string, body?: unknown) => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const counted = [
  { group_id: "", product_id: "", quantity: 2 },
  { group_id: "", product_id: "", quantity: 2 },
];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Kueh");
  const t = A.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { course_names: ["Starters", "Mains", "Desserts"] });
  for (const [id, name] of [[ids.ondeh, "Ondeh ondeh"], [ids.pandan, "Pandan"]] as const) await must("POST", "/v1/products", t, { id, name, price: 0, kind: "component" });
  await must("POST", "/v1/modifier-groups", t, { id: ids.group, name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [ids.ondeh, ids.pandan].map((product_id) => ({ product_id })) });
  await must("POST", "/v1/products", t, { id: ids.box, name: "Kueh box of four", price: 800, modifier_group_ids: [ids.group], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, default_course_no: 1 });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.box }, { product_id: ids.soup }] }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/printers", t, { id: ids.printer, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", is_default_kitchen: true });
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: A.outletId, name: "Hot line", is_default: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  for (const k of ["t1", "t2", "t3"] as const) await must("POST", "/v1/tables", t, { id: ids[k], outlet_id: A.outletId, area_id: ids.area, name: k.toUpperCase() });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${ids.pos}/pairing-code`, t, {});
  const station = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
  server = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin: "222222" } })).body.data.session_token;
  counted[0] = { group_id: ids.group, product_id: ids.ondeh, quantity: 2 };
  counted[1] = { group_id: ids.group, product_id: ids.pandan, quantity: 2 };
});
afterAll(async () => {
  await db.drop();
});

const open = async (table: string) => (await must<{ data: { id: string } }>("POST", "/v1/orders", server, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 })).data.id;
const get = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, server)).data;
const billOf = (snap: Snap, lineId: string) => snap.checks.filter((c) => c.allocations.some((a) => a.line_id === lineId)).map((c) => c.id);
const tickets = async (orderId: string) => (await must<{ data: Ticket[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets?order_id=${orderId}`, server)).data;
const kitchenText = async (orderId: string) => (await must<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?order_id=${orderId}`, A.admin.token)).data.filter((j) => j.kind === "kitchen").map((j) => j.text);

describe("a choice counted twice, in a course", () => {
  it("keeps its count when its line moves to another course, and reads 2× under its course on the ticket, on screen and on paper", async () => {
    const id = await open(ids.t1);
    const [box, soup] = [randomUUID(), randomUUID()];
    await must("POST", `/v1/orders/${id}/lines`, server, { lines: [{ line_id: box, product_id: ids.box, quantity: 1, modifiers: counted }, { line_id: soup, product_id: ids.soup, quantity: 1 }] });
    expect((await get(id)).lines.find((l) => l.id === box)!.course_no).toBe(3);
    // The POS's line sheet sends only the course for a course move.
    const moved = await must<{ data: Snap }>("PATCH", `/v1/orders/${id}/lines/${box}`, server, { course_no: 2 });
    const line = moved.data.lines.find((l) => l.id === box)!;
    expect(line.course_no).toBe(2);
    expect(line.modifiers.map((m) => [m.product_id, m.quantity])).toEqual([
      [ids.ondeh, 2],
      [ids.pandan, 2],
    ]);
    await must("POST", `/v1/orders/${id}/fire`, server, {});
    const lines = (await tickets(id)).flatMap((t) => t.lines);
    expect(lines.find((l) => l.order_line_id === box)).toMatchObject({ course_no: 2, course_name: "Mains", modifiers: ["2× Ondeh ondeh", "2× Pandan"] });
    const [text] = await kitchenText(id);
    const rows = text!.split("\n");
    const at = (needle: string) => rows.findIndex((r) => r.includes(needle));
    expect(at("-- Mains --")).toBeGreaterThan(-1);
    expect(at("-- Mains --")).toBeLessThan(at("Kueh box of four"));
    expect(at("Kueh box of four")).toBeLessThan(at("2× Ondeh ondeh"));
    expect(at("2× Pandan")).toBeGreaterThan(at("Kueh box of four"));
  });

  it("a guest's round lists the line under its course with the count: 2× Ondeh ondeh", async () => {
    const id = await open(ids.t2);
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${ids.t2}/qr/rotate`, A.admin.token, {});
    const s = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1]!, device_id: "device-kueh-courses" }, idempotencyKey: null });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const round = await call("POST", "/v1/guest/rounds", { token: s.body.data.guest_token, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.box, quantity: 1, modifiers: counted }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const rounds = await must<{ data: { order_id: string; lines: { modifiers: string[]; course_no?: number }[] }[] }>("GET", `/v1/outlets/${A.outletId}/rounds?status=pending`, server);
    expect(rounds.data.find((r) => r.order_id === id)!.lines).toEqual([expect.objectContaining({ modifiers: ["2× Ondeh ondeh", "2× Pandan"], course_no: 3 })]);
  });
});

describe("courses and bills", () => {
  it("a line stays on the bill it was moved to whatever course it moves to or is sent; a later line goes on an open bill", async () => {
    const id = await open(ids.t3);
    const [box, soup] = [randomUUID(), randomUUID()];
    await must("POST", `/v1/orders/${id}/lines`, server, { lines: [{ line_id: box, product_id: ids.box, quantity: 1, modifiers: counted }, { line_id: soup, product_id: ids.soup, quantity: 1 }] });
    const split = await must<{ data: Snap }>("POST", `/v1/orders/${id}/checks/allocate`, server, { moves: [], add_checks: 1 });
    const [bill1, bill2] = split.data.checks.map((c) => c.id);
    await must("POST", `/v1/orders/${id}/checks/allocate`, server, { moves: [{ line_id: box, check_ids: [bill2!] }] });
    let snap = await get(id);
    expect([billOf(snap, box), billOf(snap, soup)]).toEqual([[bill2], [bill1]]);

    await must("PATCH", `/v1/orders/${id}/lines/${box}`, server, { course_no: 1 });
    snap = await get(id);
    expect([billOf(snap, box), billOf(snap, soup)]).toEqual([[bill2], [bill1]]);

    await must("POST", `/v1/orders/${id}/fire`, server, { course_no: 1, hold_later: true });
    snap = await get(id);
    expect([billOf(snap, box), billOf(snap, soup)]).toEqual([[bill2], [bill1]]);
    expect(snap.lines.find((l) => l.id === box)!.modifiers.map((m) => m.quantity)).toEqual([2, 2]);

    // A new Main after the split: on an open bill, in its course, and the others where they were.
    const later = randomUUID();
    await must("POST", `/v1/orders/${id}/lines`, server, { lines: [{ line_id: later, product_id: ids.soup, quantity: 1, course_no: 2 }] });
    snap = await get(id);
    expect(snap.lines.find((l) => l.id === later)!.course_no).toBe(2);
    const onto = billOf(snap, later);
    expect(onto).toHaveLength(1);
    expect(snap.checks.find((c) => c.id === onto[0])!.status).toBe("open");
    expect([billOf(snap, box), billOf(snap, soup)]).toEqual([[bill2], [bill1]]);
  });
});
