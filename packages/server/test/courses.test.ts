import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { backOfficeSession, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";
import { pdfStrings } from "./pdf-strings.js";
import { bootWorld, type Call, type World } from "./world.js";

/**
 * Courses, data only: the merchant's course names, a default course on products and menu sections, and the course of
 * each line, chosen or resolved when it is added (chosen > product > section > none). Holding, releasing and sending a
 * course, and courses on kitchen tickets, come later. A course is a kitchen fact: it never changes a price and never
 * reaches a bill, a receipt or an invoice.
 */

let db: TestDb;
let call: Call;
let w: World;
let B: SeededMerchant;

const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["soup", "steak", "bread", "cake", "special", "menu", "link", "qrLink", "area", "table", "table2", "table3", "table4", "mains", "breadSection", "desserts", "sweet", "specials", "hot"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;

type Line = { id: string; product_id: string; status: string; course_no?: number | null; amounts: Record<string, number>; taxes: unknown[] };
type Course = { course_no: number; name: string; state: string; fired_at: string | null; counts: Record<string, number> };
type Snap = { id: string; version: number; lines: Line[]; courses?: Course[]; adjustments: { rule_key: string; total: number; tax_total: number; lines: { amount: number; tax_amount: number }[] }[]; totals: Record<string, unknown>; checks: { id: string }[]; balance: number };
type Err = { code: string; message: string; details?: Record<string, unknown> };

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const admin = () => w.m.admin.token;
const setNames = (names: string[], token = admin()) => call<{ data: { settings: { course_names: string[] } } } & Err>("PATCH", "/v1/merchant/settings", { token, body: { course_names: names } });

/** A dine-in order at a table of its own (or a takeaway). */
async function openOrder(table: string | null = null): Promise<string> {
  const body = table ? { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 } : { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "Bag" };
  return (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, body)).data.id;
}
const add = (orderId: string, lines: Record<string, unknown>[], key?: string) => call<{ data: Snap } & Err>("POST", `/v1/orders/${orderId}/lines`, { token: w.pins.server, body: { lines: lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l })) }, idempotencyKey: key });
const update = (orderId: string, lineId: string, body: Record<string, unknown>) => call<{ data: Snap } & Err>("PATCH", `/v1/orders/${orderId}/lines/${lineId}`, { token: w.pins.server, body });
const snap = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;
const courseOf = (s: Snap, productId: string) => s.lines.filter((l) => l.product_id === productId).map((l) => l.course_no);
const cancel = (orderId: string) => must("POST", `/v1/orders/${orderId}/cancel`, w.pins.manager, { reason: "test" });

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  B = await seedMerchant(db.sql, "Bravo");
  const t = admin();
  // Course names first: a default course is refused while courses are off (tested below on merchant B).
  expect((await setNames(NAMES)).status).toBe(200);
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"] });
  await must("POST", "/v1/products", t, { id: ids.bread, name: "Bread", price: 300 });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800 });
  await must("POST", "/v1/products", t, { id: ids.special, name: "Special", price: 2000 });
  await must("POST", "/v1/menus", t, {
    id: ids.menu,
    brand_id: w.m.brandId,
    name: "Dinner",
    sections: [
      // Specials holds the special first, with no default: the special takes the Mains section's course.
      { id: ids.specials, name: "Specials", items: [{ product_id: ids.special }] },
      { id: ids.mains, name: "Mains", default_course_no: 2, items: [{ product_id: ids.steak }, { product_id: ids.soup }, { product_id: ids.special }] },
      { id: ids.breadSection, name: "Bread", items: [{ product_id: ids.bread }] },
      { id: ids.desserts, name: "Desserts", default_course_no: 3, items: [] },
      { id: ids.sweet, name: "Sweet", parent_id: ids.desserts, items: [{ product_id: ids.cake }] },
    ],
  });
  // The outlet's one POS link sells the dinner menu.
  ids.link = w.ids.posLink;
  await must("PATCH", `/v1/channel-links/${ids.link}`, t, { menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: ids.menu, hold_orders: false });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  for (const [k, name] of [["table", "1"], ["table2", "2"], ["table3", "3"], ["table4", "4"]] as const) await must("POST", "/v1/tables", t, { id: ids[k], outlet_id: w.m.outletId, area_id: ids.area, name });
  await must("POST", "/v1/display-destinations", t, { id: ids.hot, outlet_id: w.m.outletId, name: "Hot line", is_default: true });
});

afterAll(async () => {
  await db?.drop();
});

describe("course names", () => {
  it("are saved trimmed and in order, and shown in the merchant settings", async () => {
    const r = await setNames(["  Starters ", "Mains", "Desserts"]);
    expect(r.status).toBe(200);
    expect(r.body.data.settings.course_names).toEqual(NAMES);
    expect((await must<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant", admin())).data.settings.course_names).toEqual(NAMES);
  });

  it("refuse more than six, an empty name and the same name twice, and change nothing", async () => {
    for (const bad of [["1", "2", "3", "4", "5", "6", "7"], ["Starters", " "], ["Mains", "mains"]]) {
      const r = await setNames(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.code).toBe("validation");
    }
    expect((await must<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant", admin())).data.settings.course_names).toEqual(NAMES);
  });

  it("are one list per merchant: another merchant's settings and reads never show them", async () => {
    expect((await must<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant", B.admin.token)).data.settings.course_names).toEqual([]);
  });
});

describe("the database holds the course rules too", () => {
  it("refuses a course number outside 1 to 6 and a seventh course name, and checks new rows only (NOT VALID)", async () => {
    const order = await openOrder(ids.table4);
    const s = await add(order, [{ product_id: ids.bread }]);
    const lineId = s.body.data.lines[0]!.id;
    await expect(db.sql`update order_lines set course_no = 7 where id = ${lineId}`).rejects.toThrow(/order_lines_course_no_range/);
    await expect(db.sql`update order_lines set course_no = 0 where id = ${lineId}`).rejects.toThrow(/order_lines_course_no_range/);
    await expect(db.sql`update products set default_course_no = 7 where id = ${ids.bread}`).rejects.toThrow(/products_default_course_no_range/);
    await expect(db.sql`update menu_sections set default_course_no = 0 where id = ${ids.breadSection}`).rejects.toThrow(/menu_sections_default_course_no_range/);
    await expect(db.sql`update merchant_settings set course_names = '{a,b,c,d,e,f,g}' where merchant_id = ${w.m.merchantId}`).rejects.toThrow(/merchant_settings_course_names_max/);
    const checks = await db.sql<{ conname: string; convalidated: boolean }[]>`select conname, convalidated from pg_constraint where conname in ('order_lines_course_no_range', 'products_default_course_no_range', 'menu_sections_default_course_no_range', 'merchant_settings_course_names_max') order by conname`;
    expect(checks).toEqual(["menu_sections_default_course_no_range", "merchant_settings_course_names_max", "order_lines_course_no_range", "products_default_course_no_range"].map((conname) => ({ conname, convalidated: false })));
    await cancel(order);
  });
});

describe("a new line's course", () => {
  it("is the one chosen, else the product's default, else its menu section's, else none", async () => {
    const order = await openOrder(ids.table);
    const r = await add(order, [
      { product_id: ids.soup }, // product default 1 beats its Mains section's 2
      { product_id: ids.soup, course_no: 3 }, // chosen beats the product
      { product_id: ids.soup, course_no: null }, // null chooses no course
      { product_id: ids.steak }, // no product default: the Mains section's 2
      { product_id: ids.special }, // the first section that holds it with a default (Mains, not Specials)
      { product_id: ids.cake }, // a sub-section with none takes its parent's (Desserts, 3)
      { product_id: ids.bread }, // nothing anywhere: no course
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.lines.map((l) => l.course_no)).toEqual([1, 3, null, 2, 2, 3, null]);
    const stored = await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where order_id = ${order} order by sort`;
    expect(stored.map((x) => x.course_no)).toEqual([1, 3, null, 2, 2, 3, null]);
    await cancel(order);
  });

  it("ignores a default no longer in the list, and falls through to the next one", async () => {
    // Soup's own default is 1; give it 3, then shorten the list to two names: it falls back to its section's 2.
    await must("PATCH", `/v1/products/${ids.soup}`, admin(), { default_course_no: 3 });
    expect((await setNames(["Starters", "Mains"])).status).toBe(200);
    const order = await openOrder(ids.table);
    const r = await add(order, [{ product_id: ids.soup }, { product_id: ids.cake }]);
    expect(r.body.data.lines.map((l) => l.course_no)).toEqual([2, null]);
    await cancel(order);
    expect((await setNames(NAMES)).status).toBe(200);
    await must("PATCH", `/v1/products/${ids.soup}`, admin(), { default_course_no: 1 });
  });

  it("is never resolved on a takeaway, and a chosen course is refused there", async () => {
    const order = await openOrder();
    const r = await add(order, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    expect(r.body.data.lines.map((l) => l.course_no)).toEqual([null, null]);
    const refused = await add(order, [{ product_id: ids.soup, course_no: 1 }]);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/dine-in/);
    await cancel(order);
  });

  it("refuses a course beyond the merchant's list, and adds none of the lines", async () => {
    const order = await openOrder(ids.table);
    const r = await add(order, [{ product_id: ids.steak, course_no: 2 }, { product_id: ids.soup, course_no: 4 }]);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "validation", details: { field: "course_no", course_count: 3 } });
    expect((await snap(order)).lines).toHaveLength(0);
    // 7 is outside what any merchant may have: refused by the request schema.
    expect((await add(order, [{ product_id: ids.soup, course_no: 7 }])).status).toBe(400);
    await cancel(order);
  });

  it("replays an add with a course from its idempotency key: one line, the same course, the same answer", async () => {
    const order = await openOrder(ids.table);
    const key = randomUUID();
    const lineId = randomUUID();
    const first = await add(order, [{ line_id: lineId, product_id: ids.steak, course_no: 1 }], key);
    const again = await add(order, [{ line_id: lineId, product_id: ids.steak, course_no: 1 }], key);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    const rows = await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where order_id = ${order}`;
    expect(rows).toEqual([{ course_no: 1 }]);
    await cancel(order);
  });

  it("on a guest's round is the default: a guest cannot choose one", async () => {
    const url = (await must<{ data: { url: string } }>("POST", `/v1/tables/${ids.table3}/qr/rotate`, admin(), {})).data.url;
    const order = await openOrder(ids.table3);
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: url.split("/t/")[1], device_id: "device-courses-0001" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const g = session.body.data.guest_token;
    const round = await call("POST", "/v1/guest/rounds", { token: g, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.soup, quantity: 1, course_no: 3 }, { line_id: randomUUID(), product_id: ids.bread, quantity: 1, course_no: 2 }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const s = await snap(order);
    expect(s.lines.map((l) => [l.product_id, l.course_no])).toEqual([[ids.soup, 1], [ids.bread, null]]);
  });
});

describe("changing a line's course", () => {
  it("keeps it when course_no is left out, clears it with null and sets a course in the list", async () => {
    const order = await openOrder(ids.table);
    const s = await add(order, [{ product_id: ids.steak }]);
    const lineId = s.body.data.lines[0]!.id;
    expect(courseOf(s.body.data, ids.steak)).toEqual([2]);
    const kept = await update(order, lineId, { notes: "Rare" });
    expect(kept.status).toBe(200);
    expect(courseOf(kept.body.data, ids.steak)).toEqual([2]);
    const moved = await update(order, lineId, { course_no: 3 });
    expect(courseOf(moved.body.data, ids.steak)).toEqual([3]);
    const held = await update(order, lineId, { hold: true });
    expect(courseOf(held.body.data, ids.steak)).toEqual([3]);
    const onHeld = await update(order, lineId, { course_no: 1 });
    expect(onHeld.status).toBe(200);
    const cleared = await update(order, lineId, { course_no: null });
    expect(cleared.status).toBe(200);
    expect(courseOf(cleared.body.data, ids.steak)).toEqual([null]);
    const [row] = await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where id = ${lineId}`;
    expect(row!.course_no).toBeNull();
    await cancel(order);
  });

  it("refuses a course beyond the list, and on a sent line", async () => {
    const order = await openOrder(ids.table);
    const s = await add(order, [{ product_id: ids.steak }]);
    const lineId = s.body.data.lines[0]!.id;
    const beyond = await update(order, lineId, { course_no: 4 });
    expect(beyond.status).toBe(400);
    expect(beyond.body.code).toBe("validation");
    await must("POST", `/v1/orders/${order}/fire`, w.pins.server, {});
    const sent = await update(order, lineId, { course_no: 1 });
    expect(sent.status).toBe(409);
    expect(sent.body.code).toBe("state_conflict");
    const [row] = await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where id = ${lineId}`;
    expect(row!.course_no).toBe(2);
    await must("POST", `/v1/orders/${order}/lines/${lineId}/void`, w.pins.manager, { reason_text: "test" });
    await cancel(order);
  });
});

describe("the order's courses", () => {
  it("say which are unsent, held, sent and ready, worked out by the register", async () => {
    const order = await openOrder(ids.table2);
    const s = await add(order, [{ product_id: ids.soup }, { product_id: ids.steak, hold: true }, { product_id: ids.bread }]);
    expect(s.body.data.courses).toEqual([
      { course_no: 1, name: "Starters", state: "unsent", fired_at: null, ready_at: null, counts: { pending: 1, held: 0, sent: 0, ready: 0 } },
      { course_no: 2, name: "Mains", state: "held", fired_at: null, ready_at: null, counts: { pending: 0, held: 1, sent: 0, ready: 0 } },
    ]);
    await must("POST", `/v1/orders/${order}/fire`, w.pins.server, {});
    const sent = await snap(order);
    expect(sent.courses!.map((c) => [c.name, c.state])).toEqual([["Starters", "sent"], ["Mains", "held"]]);
    expect(sent.courses![0]!.fired_at).not.toBeNull();
    const tickets = await must<{ data: { id: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server);
    for (const t of tickets.data) await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
    expect((await snap(order)).courses!.map((c) => [c.name, c.state])).toEqual([["Starters", "ready"], ["Mains", "held"]]);
    for (const l of sent.lines) await must("POST", `/v1/orders/${order}/lines/${l.id}/void`, w.pins.manager, { reason_text: "test" });
    expect((await snap(order)).courses).toEqual([]);
    await cancel(order);
  });
});

describe("the compiled menu", () => {
  it("lists the courses and each product's default course", async () => {
    const menu = (await must<{ data: { courses: unknown; products: Record<string, { default_course_no: number | null }> } }>("GET", `/v1/channel-links/${ids.link}/menu`, w.pins.server)).data;
    expect(menu.courses).toEqual([
      { course_no: 1, name: "Starters" },
      { course_no: 2, name: "Mains" },
      { course_no: 3, name: "Desserts" },
    ]);
    expect([ids.soup, ids.steak, ids.special, ids.cake, ids.bread].map((id) => menu.products[id]!.default_course_no)).toEqual([1, 2, 2, 3, null]);
  });

  it("keeps a section's default course when a save leaves it out, and clears it with null", async () => {
    const read = async () => (await must<{ data: { sections: { id: string; default_course_no: number | null }[] } }>("GET", `/v1/menus/${ids.menu}`, admin())).data.sections;
    const before = await read();
    // A reorder that knows nothing of courses: every section's id, name, parent and items, no default_course_no.
    const sections = (await must<{ data: { sections: { id: string; name: string; parent_id: string | null; items: { product_id: string }[] }[] } }>("GET", `/v1/menus/${ids.menu}`, admin())).data.sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parent_id, items: s.items.map((i) => ({ product_id: i.product_id })) }));
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections });
    expect((await read()).map((s) => s.default_course_no)).toEqual(before.map((s) => s.default_course_no));
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections: sections.map((s) => (s.id === ids.desserts ? { ...s, default_course_no: null } : s)) });
    expect((await read()).find((s) => s.id === ids.desserts)!.default_course_no).toBeNull();
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections: sections.map((s) => (s.id === ids.desserts ? { ...s, default_course_no: 3 } : s)) });
  });

  it("refuses a default course beyond the list on a product or a section", async () => {
    const p = await call<Err>("PATCH", `/v1/products/${ids.bread}`, { token: admin(), body: { default_course_no: 4 } });
    expect(p.status).toBe(400);
    expect(p.body.details).toMatchObject({ field: "default_course_no" });
    const s = await call<Err>("POST", "/v1/menus", { token: admin(), body: { brand_id: w.m.brandId, name: "Late", sections: [{ name: "Late", default_course_no: 5 }] } });
    expect(s.status).toBe(400);
  });
});

describe("a merchant with courses off", () => {
  it("refuses a course on a line, on a line update and as a product or section default", async () => {
    const t = B.admin.token;
    const product = randomUUID();
    const menu = randomUUID();
    const link = randomUUID();
    const area = randomUUID();
    const table = randomUUID();
    await must("POST", "/v1/products", t, { id: product, name: "Soup", price: 900 });
    await must("POST", "/v1/menus", t, { id: menu, brand_id: B.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: product }] }] });
    await must("POST", "/v1/channel-links", t, { id: link, channel: "pos", outlet_id: B.outletId, brand_id: B.brandId, menu_id: menu });
    await must("POST", "/v1/areas", t, { id: area, outlet_id: B.outletId, name: "Main" });
    await must("POST", "/v1/tables", t, { id: table, outlet_id: B.outletId, area_id: area, name: "1" });
    const asDefault = await call<Err>("PATCH", `/v1/products/${product}`, { token: t, body: { default_course_no: 1 } });
    expect(asDefault.status).toBe(400);
    expect(asDefault.body.message).toMatch(/Courses are off/);
    expect((await call("POST", "/v1/menus", { token: t, body: { brand_id: B.brandId, name: "N", sections: [{ name: "S", default_course_no: 1 }] } })).status).toBe(400);
    const order = (await must<{ data: { id: string } }>("POST", "/v1/orders", B.server.token, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2, outlet_id: B.outletId })).data.id;
    const refused = await call<Err>("POST", `/v1/orders/${order}/lines`, { token: B.server.token, body: { lines: [{ line_id: randomUUID(), product_id: product, quantity: 1, course_no: 1 }] } });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Courses are off/);
    // No course at all is fine, and the read has no course field.
    const ok = await call<{ data: Snap }>("POST", `/v1/orders/${order}/lines`, { token: B.server.token, body: { lines: [{ line_id: randomUUID(), product_id: product, quantity: 1, course_no: null }] } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.lines[0]).not.toHaveProperty("course_no");
    expect(ok.body.data).not.toHaveProperty("courses");
    const lineId = ok.body.data.lines[0]!.id;
    expect((await call("PATCH", `/v1/orders/${order}/lines/${lineId}`, { token: B.server.token, body: { course_no: 1 } })).status).toBe(400);
    expect((await call("PATCH", `/v1/orders/${order}/lines/${lineId}`, { token: B.server.token, body: { course_no: null } })).status).toBe(200);
    const menuRead = (await must<{ data: { products: Record<string, object> } }>("GET", `/v1/channel-links/${link}/menu`, B.server.token)).data;
    expect(menuRead).not.toHaveProperty("courses");
    expect(menuRead.products[product]).not.toHaveProperty("default_course_no");
  });

  it("cannot reach another merchant's products or sections to set a course", async () => {
    // Clearing (null) needs no course names, so the only thing between B and A's rows is the merchant scope.
    const r = await call("PATCH", `/v1/products/${ids.soup}`, { token: B.admin.token, body: { default_course_no: null } });
    expect(r.status).toBe(404);
    expect((await call("PATCH", `/v1/menus/${ids.menu}`, { token: B.admin.token, body: { sections: [{ id: ids.mains, name: "Mains", default_course_no: null }] } })).status).toBe(404);
    const [p] = await db.sql<{ default_course_no: number | null }[]>`select default_course_no from products where id = ${ids.soup}`;
    expect(p!.default_course_no).toBe(1);
    const [s] = await db.sql<{ default_course_no: number | null }[]>`select default_course_no from menu_sections where id = ${ids.mains}`;
    expect(s!.default_course_no).toBe(2);
  });

  it("row-level security keeps the new columns to their merchant", async () => {
    // As the app's role under B's merchant, A's course names, defaults and line courses are not there to read.
    const rows = await db.sql.begin(async (tx) => {
      await tx`select set_config('app.current_merchant', ${B.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_principal', ${B.admin.id}, true), set_config('app.current_principal_type', 'staff', true), set_config('app.current_brands', '*', true)`;
      await tx.unsafe("set local role app_authenticated");
      const settings = await tx<{ course_names: string[] }[]>`select course_names from merchant_settings`;
      const products = await tx`select default_course_no from products where id = ${ids.soup}`;
      const sections = await tx`select default_course_no from menu_sections where id = ${ids.mains}`;
      const lines = await tx`select course_no from order_lines where course_no is not null`;
      return { settings, products: products.length, sections: sections.length, lines: lines.length };
    });
    expect(rows).toEqual({ settings: [{ course_names: [] }], products: 0, sections: 0, lines: 0 });
  });

  it("a merchant that turns courses off sees no course anywhere, though lines keep their numbers", async () => {
    const order = await openOrder(ids.table);
    const s = await add(order, [{ product_id: ids.steak }]);
    expect(courseOf(s.body.data, ids.steak)).toEqual([2]);
    // Courses cannot go off under an unsent line that has one; once it is sent they can.
    const refused = await setNames([]);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe("Course 2 (Mains) is still on unsent lines of 1 open order");
    await must("POST", `/v1/orders/${order}/fire`, w.pins.server, {});
    const turnedOff = await setNames([]);
    expect(turnedOff.status, JSON.stringify(turnedOff.body)).toBe(200);
    const off = await snap(order);
    expect(off.lines[0]).not.toHaveProperty("course_no");
    expect(off).not.toHaveProperty("courses");
    const menu = (await must<{ data: object }>("GET", `/v1/channel-links/${ids.link}/menu`, w.pins.server)).data;
    expect(menu).not.toHaveProperty("courses");
    const [row] = await db.sql<{ course_no: number | null }[]>`select course_no from order_lines where order_id = ${order}`;
    expect(row!.course_no).toBe(2);
    expect((await setNames(NAMES)).status).toBe(200);
    const on = await snap(order);
    expect(courseOf(on, ids.steak)).toEqual([2]);
    for (const l of on.lines) await must("POST", `/v1/orders/${order}/lines/${l.id}/void`, w.pins.manager, { reason_text: "test" });
    await cancel(order);
  });
});

describe("money", () => {
  /** What the register charged: every line's amounts and taxes, every adjustment and the totals, without ids. */
  const money = (s: Snap) => ({ lines: s.lines.map((l) => ({ amounts: l.amounts, taxes: l.taxes })), adjustments: s.adjustments.map((a) => ({ rule_key: a.rule_key, total: a.total, tax_total: a.tax_total, lines: a.lines.map((x) => ({ amount: x.amount, tax_amount: x.tax_amount })) })), totals: s.totals, balance: s.balance });

  it("an order priced with courses and without them gives the same lines, adjustments and totals", async () => {
    const basket = [{ product_id: ids.soup, quantity: 2 }, { product_id: ids.steak, quantity: 3 }, { product_id: ids.bread, quantity: 1 }, { product_id: ids.cake, quantity: 4 }];
    const withCourses = await openOrder(ids.table);
    const a = await add(withCourses, basket.map((l, i) => ({ ...l, course_no: (i % 3) + 1 })));
    const withoutCourses = await openOrder(ids.table2);
    const b = await add(withoutCourses, basket.map((l) => ({ ...l, course_no: null })));
    expect(a.body.data.lines.map((l) => l.course_no)).toEqual([1, 2, 3, 1]);
    expect(b.body.data.lines.map((l) => l.course_no)).toEqual([null, null, null, null]);
    expect(a.body.data.adjustments.length).toBeGreaterThan(0);
    expect(money(a.body.data)).toEqual(money(b.body.data));
    // Moving a line to another course re-prices to the same amounts.
    const moved = await update(withCourses, a.body.data.lines[1]!.id, { course_no: 1 });
    expect(money(moved.body.data)).toEqual(money(b.body.data));
    await cancel(withCourses);
    await cancel(withoutCourses);
  });

  it("the course never reaches the bill, the receipt or the invoice", async () => {
    const order = await openOrder(ids.table);
    const s = await add(order, [{ product_id: ids.soup }, { product_id: ids.steak }, { product_id: ids.cake }]);
    expect(s.body.data.lines.map((l) => l.course_no)).toEqual([1, 2, 3]);
    await must("POST", `/v1/orders/${order}/fire`, w.pins.server, {});
    const checkId = s.body.data.checks[0]!.id;
    await must("POST", `/v1/orders/${order}/prebill`, w.pins.server, { check_id: checkId });
    await must("POST", `/v1/checks/${checkId}/payments`, w.pins.cashier, { payment_id: randomUUID(), tender_type_id: w.ids.card, amount: (await snap(order)).balance });
    await must("POST", `/v1/checks/${checkId}/receipt/print`, w.pins.cashier, {});
    const jobs = await must<{ data: { kind: string; text: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/print-jobs?order_id=${order}`, w.pins.server);
    const bills = jobs.data.filter((j) => j.kind === "prebill" || j.kind === "receipt");
    expect(bills.map((j) => j.kind).sort()).toEqual(["prebill", "receipt"]);
    const sent = await must<{ data: { token: string } }>("POST", `/v1/checks/${checkId}/receipt/send`, w.pins.cashier, { channel: "link" });
    const receipt = await must<{ data: { document: unknown } }>("GET", `/v1/receipts/${sent.data.token}`, "");
    const owner = await backOfficeSession(db.sql, w.m.merchantId, w.m.admin.id);
    await must("POST", `/v1/checks/${checkId}/invoice`, owner, {});
    const pdf = await buildApp().request(`/v1/checks/${checkId}/invoice.pdf`, { headers: { authorization: `Bearer ${owner}` } });
    expect(pdf.status).toBe(200);
    const invoiceText = (await pdfStrings(new Uint8Array(await pdf.arrayBuffer()))).join("\n");
    expect(invoiceText).toContain("Steak");
    for (const text of [...bills.map((j) => j.text), JSON.stringify(receipt.data.document), invoiceText]) {
      expect(text).toContain("Steak");
      for (const name of NAMES) expect(text).not.toContain(name);
      expect(text).not.toMatch(/course/i);
    }
  });
});

