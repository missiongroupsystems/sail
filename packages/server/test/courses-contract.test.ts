import { randomUUID } from "node:crypto";
import type { MenuCourse, OrderCourse } from "@sail/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * Courses, the contract later steps build on: the course list can be renamed, lengthened and (within limits) shortened;
 * a course number beyond the list reads as no course; a QR round waiting for staff is not part of any course; each
 * course says its counts; a default sent back unchanged is accepted; the menu's clients hear about new course names;
 * defaults follow the menu as it is displayed; courses show on dine-in orders only.
 */

let db: TestDb;
let call: Call;
let w: World;

const NAMES = ["Starters", "Mains", "Desserts"];
const KEYS = ["soup", "steak", "cake", "bread", "menu", "qrLink", "area", "top", "topChild", "second", "mains", "desserts", "sweet", "tree", "treeMenu", "treeLink"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tables: string[] = [];

type Line = { id: string; product_id: string; status: string; course_no?: number | null };
type Snap = { id: string; order_type: string; lines: Line[]; courses?: OrderCourse[]; totals: Record<string, unknown> };
type Err = { code: string; message: string; details?: Record<string, unknown> };
type Ev = { type: string; aggregate: { kind: string; id: string }; payload: Record<string, unknown> };

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const admin = () => w.m.admin.token;
const setNames = (names: string[]) => call<{ data: { settings: { course_names: string[] } }; events: { type: string }[] } & Err>("PATCH", "/v1/merchant/settings", { token: admin(), body: { course_names: names } });
let nextTable = 0;
async function openOrder(type: "dine_in" | "takeaway" = "dine_in"): Promise<string> {
  const body = type === "dine_in" ? { order_id: randomUUID(), order_type: "dine_in", table_id: tables[nextTable++], pax: 2 } : { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "Bag" };
  return (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, body)).data.id;
}
const add = (orderId: string, lines: Record<string, unknown>[]) => call<{ data: Snap } & Err>("POST", `/v1/orders/${orderId}/lines`, { token: w.pins.server, body: { lines: lines.map((l) => ({ line_id: randomUUID(), quantity: 1, ...l })) } });
const update = (orderId: string, lineId: string, body: Record<string, unknown>) => call<{ data: Snap } & Err>("PATCH", `/v1/orders/${orderId}/lines/${lineId}`, { token: w.pins.server, body });
const snap = async (orderId: string) => (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`, w.pins.server)).data;
const fire = (orderId: string) => must("POST", `/v1/orders/${orderId}/fire`, w.pins.server, {});
const cancel = (orderId: string) => must("POST", `/v1/orders/${orderId}/cancel`, w.pins.manager, { reason: "test" });
const close = async (orderId: string) => {
  // A waiting QR round is rejected, not voided line by line (lines.void refuses its lines).
  for (const r of await db.sql<{ id: string }[]>`select id from guest_rounds where order_id = ${orderId} and status = 'pending'`) await must("POST", `/v1/rounds/${r.id}/reject`, w.pins.server, { reason: "test" });
  const s = await snap(orderId);
  for (const l of s.lines.filter((x) => x.status !== "voided")) await must("POST", `/v1/orders/${orderId}/lines/${l.id}/void`, w.pins.manager, { reason_text: "test" });
  await cancel(orderId);
};
const ticketsOf = async (orderId: string) => (await must<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server)).data.filter((t) => t.order_id === orderId);
const outletEvents = async (outletId: string, types: string) => (await must<{ data: Ev[] }>("GET", `/v1/outlets/${outletId}/events?types=${types}&limit=1000`, admin())).data;
const menuOf = async (link: string) => (await must<{ data: { courses?: MenuCourse[]; products: Record<string, { default_course_no?: number | null }> } }>("GET", `/v1/channel-links/${link}/menu`, admin())).data;
const counts = (pending = 0, held = 0, sent = 0, ready = 0) => ({ pending, held, sent, ready });

beforeAll(async () => {
  ({ db, call, w } = await bootWorld(undefined, { GUEST_APP_URL: "https://order.example.test" }));
  const t = admin();
  expect((await setNames(NAMES)).status).toBe(200);
  await must("POST", "/v1/products", t, { id: ids.soup, name: "Soup", price: 900, tags: ["kitchen"], default_course_no: 1 });
  await must("POST", "/v1/products", t, { id: ids.steak, name: "Steak", price: 3400, tags: ["kitchen"] });
  await must("POST", "/v1/products", t, { id: ids.cake, name: "Cake", price: 800, tags: ["kitchen"], default_course_no: 3 });
  await must("POST", "/v1/products", t, { id: ids.bread, name: "Bread", price: 300, tags: ["kitchen"] });
  await must("POST", "/v1/products", t, { id: ids.tree, name: "Tree", price: 500 });
  await must("POST", "/v1/menus", t, {
    id: ids.menu,
    brand_id: w.m.brandId,
    name: "Dinner",
    sections: [
      { id: ids.mains, name: "Mains", default_course_no: 2, items: [{ product_id: ids.steak }, { product_id: ids.soup }, { product_id: ids.bread }] },
      { id: ids.desserts, name: "Desserts", default_course_no: 3, items: [] },
      { id: ids.sweet, name: "Sweet", parent_id: ids.desserts, items: [{ product_id: ids.cake }] },
    ],
  });
  await must("PATCH", `/v1/channel-links/${w.ids.posLink}`, t, { menu_id: ids.menu });
  // Guest rounds wait for staff to accept them.
  await must("POST", "/v1/channel-links", t, { id: ids.qrLink, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: ids.menu, hold_orders: true });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: w.m.outletId, name: "Main" });
  for (let i = 0; i < 24; i++) {
    const id = randomUUID();
    tables.push(id);
    await must("POST", "/v1/tables", t, { id, outlet_id: w.m.outletId, area_id: ids.area, name: String(i + 1) });
  }
  await must("POST", "/v1/display-destinations", t, { id: randomUUID(), outlet_id: w.m.outletId, name: "Hot line", is_default: true });
});

afterAll(async () => {
  await db?.drop();
});

describe("an order course's counts and state", () => {
  it("counts live lines by where they are, and the state follows from the counts", async () => {
    const order = await openOrder();
    // Sent and bumped on one ticket: two soups and a cake. Then one more of each unsent, a held steak and a bread with no course.
    const first = await add(order, [{ product_id: ids.soup }, { product_id: ids.soup }, { product_id: ids.cake }]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await fire(order);
    const [ticket] = await ticketsOf(order);
    await must("POST", `/v1/kitchen-tickets/${ticket!.id}/bump`, w.pins.server, {});
    const second = await add(order, [{ product_id: ids.soup }, { product_id: ids.steak, hold: true }, { product_id: ids.cake }, { product_id: ids.bread, course_no: null }]);
    expect(second.status).toBe(200);
    const s = await snap(order);
    const fired = first.body.data.lines;
    const voided = await add(order, [{ product_id: ids.steak, hold: true }]);
    await must("POST", `/v1/orders/${order}/lines/${voided.body.data.lines.at(-1)!.id}/void`, w.pins.manager, { reason_text: "test" });
    const courses = (await snap(order)).courses!;
    expect(courses.map(({ fired_at, ready_at, ...c }) => c)).toEqual([
      { course_no: 1, name: "Starters", state: "unsent", counts: counts(1, 0, 0, 2) },
      { course_no: 2, name: "Mains", state: "held", counts: counts(0, 1, 0, 0) },
      { course_no: 3, name: "Desserts", state: "unsent", counts: counts(1, 0, 0, 1) },
    ]);
    expect(courses[0]!.fired_at).not.toBeNull();
    expect(courses[1]!.fired_at).toBeNull();
    expect(s.lines.filter((l) => fired.some((f) => f.id === l.id)).every((l) => l.status === "fired")).toBe(true);
    await close(order);
  });

  it("is sent, not ready, while a sent line is still on the display, and ready with a held remainder beside it", async () => {
    const order = await openOrder();
    await add(order, [{ product_id: ids.steak }, { product_id: ids.steak, hold: true }]);
    await fire(order);
    expect((await snap(order)).courses!.map(({ fired_at, ready_at, ...c }) => c)).toEqual([{ course_no: 2, name: "Mains", state: "sent", counts: counts(0, 1, 1, 0) }]);
    for (const t of await ticketsOf(order)) await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
    expect((await snap(order)).courses!.map(({ fired_at, ready_at, ...c }) => c)).toEqual([{ course_no: 2, name: "Mains", state: "ready", counts: counts(0, 1, 0, 1) }]);
    await close(order);
  });

  it("goes from ready back to sent when its bumped ticket is recalled", async () => {
    const order = await openOrder();
    await add(order, [{ product_id: ids.steak }]);
    await fire(order);
    const [ticket] = await ticketsOf(order);
    await must("POST", `/v1/kitchen-tickets/${ticket!.id}/bump`, w.pins.server, {});
    expect((await snap(order)).courses!.map((c) => [c.state, c.counts])).toEqual([["ready", counts(0, 0, 0, 1)]]);
    const bumpedAt = (await db.sql<{ at: Date }[]>`select bumped_at as at from kitchen_tickets where id = ${ticket!.id}`)[0]!.at;
    expect((await snap(order)).courses![0]!.ready_at).toBe(bumpedAt.toISOString());
    const recalled = await call("POST", `/v1/kitchen-tickets/${ticket!.id}/recall`, { token: w.pins.server, body: {} });
    expect(recalled.status, JSON.stringify(recalled.body)).toBe(200);
    expect((await snap(order)).courses!.map((c) => [c.state, c.counts, c.ready_at])).toEqual([["sent", counts(0, 0, 1, 0), null]]);
    await close(order);
  });

  it("says when it became ready: the latest bump of the display tickets carrying its sent lines, and null until then", async () => {
    const order = await openOrder();
    // A Starter and two Mains sent at once; the Mains also go out a second time later, so they are on two tickets.
    await add(order, [{ product_id: ids.soup }, { product_id: ids.steak }]);
    await fire(order);
    await add(order, [{ product_id: ids.steak }]);
    await fire(order);
    const course = async (n: number) => (await snap(order)).courses!.find((c) => c.course_no === n)!;
    expect((await course(2)).ready_at).toBeNull();
    const tickets = await db.sql<{ id: string }[]>`select id from kitchen_tickets where order_id = ${order} order by round_no`;
    expect(tickets).toHaveLength(2);
    await must("POST", `/v1/kitchen-tickets/${tickets[0]!.id}/bump`, w.pins.server, {});
    // The first ticket carried the Starter: Starters is ready; Mains is still sent, with one of its tickets not bumped.
    expect(await course(1)).toMatchObject({ state: "ready" });
    expect(await course(2)).toMatchObject({ state: "sent", ready_at: null });
    const first = (await db.sql<{ at: Date }[]>`select bumped_at as at from kitchen_tickets where id = ${tickets[0]!.id}`)[0]!.at;
    expect((await course(1)).ready_at).toBe(first.toISOString());
    await new Promise((r) => setTimeout(r, 20));
    await must("POST", `/v1/kitchen-tickets/${tickets[1]!.id}/bump`, w.pins.server, {});
    const second = (await db.sql<{ at: Date }[]>`select bumped_at as at from kitchen_tickets where id = ${tickets[1]!.id}`)[0]!.at;
    expect(second.getTime()).toBeGreaterThan(first.getTime());
    expect((await course(2)).ready_at).toBe(second.toISOString());
    expect((await course(1)).ready_at).toBe(first.toISOString());
    await close(order);
  });

  it("leaves out a guest's round that is waiting for staff: a finished course stays ready", async () => {
    const table = tables[nextTable++]!;
    const url = (await must<{ data: { url: string } }>("POST", `/v1/tables/${table}/qr/rotate`, admin(), {})).data.url;
    const order = (await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 })).data.id;
    await add(order, [{ product_id: ids.soup }]);
    await fire(order);
    for (const t of await ticketsOf(order)) await must("POST", `/v1/kitchen-tickets/${t.id}/bump`, w.pins.server, {});
    expect((await snap(order)).courses!.map((c) => [c.name, c.state])).toEqual([["Starters", "ready"]]);
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: url.split("/t/")[1], device_id: "device-courses-contract-1" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const round = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.soup, quantity: 1 }, { line_id: randomUUID(), product_id: ids.steak, quantity: 1 }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const s = await snap(order);
    // The round's lines are on the order, held and waiting, but in no course: Mains does not appear at all.
    expect(s.lines.filter((l) => l.status === "held").map((l) => l.course_no)).toEqual([1, 2]);
    expect(s.courses!.map(({ fired_at, ready_at, ...c }) => c)).toEqual([{ course_no: 1, name: "Starters", state: "ready", counts: counts(0, 0, 0, 1) }]);
    await close(order);
  });
});

describe("a course number beyond the list", () => {
  it("reads as no course on the line and in the order's courses", async () => {
    const order = await openOrder();
    const s = await add(order, [{ product_id: ids.cake }, { product_id: ids.steak }]);
    await fire(order);
    // Courses 1 and 2 only; the cake was sent as course 3.
    expect((await setNames(["Starters", "Mains"])).status).toBe(200);
    const after = await snap(order);
    expect(after.lines.map((l) => l.course_no)).toEqual([null, 2]);
    expect(after.courses!.map((c) => c.course_no)).toEqual([2]);
    // Even a stored unsent line (written by an older API, say) beyond the list reads as none.
    const more = await add(order, [{ product_id: ids.steak }]);
    await db.sql`update order_lines set course_no = 3 where id = ${more.body.data.lines.at(-1)!.id}`;
    const stray = await snap(order);
    expect(stray.lines.at(-1)!.course_no).toBeNull();
    expect(stray.courses!.map((c) => c.course_no)).toEqual([2]);
    expect(s.status).toBe(200);
    await close(order);
    expect((await setNames(NAMES)).status).toBe(200);
  });
});

describe("shortening, renaming and lengthening the list", () => {
  it("refuses to shorten it below a course an open order's unsent or held line still carries, and says how many orders", async () => {
    const a = await openOrder();
    const b = await openOrder();
    await add(a, [{ product_id: ids.cake }]);
    await add(b, [{ product_id: ids.cake, hold: true }, { product_id: ids.steak }]);
    const refused = await setNames(["Starters"]);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("state_conflict");
    expect(refused.body.message).toBe("Course 3 (Desserts) is still on unsent lines of 2 open orders");
    expect((refused.body as Err).details).toMatchObject({ field: "course_names", reason: "course_in_use" });
    expect((await setNames(["Starters", "Mains"])).body.message).toBe("Course 3 (Desserts) is still on unsent lines of 2 open orders");
    expect((await must<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant", admin())).data.settings.course_names).toEqual(NAMES);
    // Renaming and lengthening are always allowed: a name is a label for a position.
    const renamed = await setNames(["Small plates", "Large plates", "Sweet"]);
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await snap(b)).courses!.map((c) => [c.course_no, c.name])).toEqual([[2, "Large plates"], [3, "Sweet"]]);
    expect((await setNames(["Small plates", "Large plates", "Sweet", "Cheese"])).status).toBe(200);
    expect((await snap(a)).courses!.map((c) => [c.course_no, c.name])).toEqual([[3, "Sweet"]]);
    // One order left: said in the singular. A takeaway's numbers never count: it shows no course.
    await close(a);
    expect((await setNames(["Starters", "Mains"])).body.message).toBe("Course 3 (Sweet) is still on unsent lines of 1 open order");
    // Once sent, the course no longer holds the list.
    await fire(b);
    await must("PATCH", `/v1/orders/${b}/lines/${(await snap(b)).lines.find((l) => l.status === "held")!.id}`, w.pins.server, { hold: false });
    await fire(b);
    expect((await setNames(["Starters", "Mains"])).status).toBe(200);
    await close(b);
    expect((await setNames(NAMES)).status).toBe(200);
  });
});

describe("a default sent back unchanged", () => {
  it("is accepted on a product after the list is shortened or courses are off; a change to an invalid one is refused", async () => {
    await must("PATCH", `/v1/products/${ids.cake}`, admin(), { default_course_no: 3 });
    expect((await setNames(["Starters", "Mains"])).status).toBe(200);
    const product = (await must<{ data: { default_course_no: number | null; name: string } }>("GET", `/v1/products/${ids.cake}`, admin())).data;
    expect(product.default_course_no).toBe(3);
    const echoed = await call<Err>("PATCH", `/v1/products/${ids.cake}`, { token: admin(), body: { name: "Cake", default_course_no: product.default_course_no } });
    expect(echoed.status, JSON.stringify(echoed.body)).toBe(200);
    const changed = await call<Err>("PATCH", `/v1/products/${ids.cake}`, { token: admin(), body: { default_course_no: 4 } });
    expect(changed.status).toBe(400);
    expect(changed.body.message).toMatch(/There is no course 4/);
    expect((await setNames([])).status).toBe(200);
    expect((await call<Err>("PATCH", `/v1/products/${ids.cake}`, { token: admin(), body: { name: "Cake", default_course_no: 3 } })).status).toBe(200);
    const off = await call<Err>("PATCH", `/v1/products/${ids.cake}`, { token: admin(), body: { default_course_no: 1 } });
    expect(off.status).toBe(400);
    expect(off.body.message).toMatch(/Courses are off/);
    expect((await setNames(NAMES)).status).toBe(200);
  });

  it("is accepted on menu sections echoed from a read; a change to an invalid one, or a new section with one, is refused", async () => {
    type Section = { id: string; name: string; parent_id: string | null; sort: number; default_course_no: number | null; items: { product_id: string; sort: number }[] };
    const read = async () => (await must<{ data: { sections: Section[] } }>("GET", `/v1/menus/${ids.menu}`, admin())).data.sections;
    expect((await setNames(["Starters", "Mains"])).status).toBe(200);
    const sections = await read();
    expect(sections.find((s) => s.id === ids.desserts)!.default_course_no).toBe(3);
    const echoed = await call<Err>("PATCH", `/v1/menus/${ids.menu}`, { token: admin(), body: { sections } });
    expect(echoed.status, JSON.stringify(echoed.body)).toBe(200);
    expect((await read()).map((s) => s.default_course_no)).toEqual(sections.map((s) => s.default_course_no));
    const moved = await call<Err>("PATCH", `/v1/menus/${ids.menu}`, { token: admin(), body: { sections: sections.map((s) => (s.id === ids.mains ? { ...s, default_course_no: 3 } : s)) } });
    expect(moved.status).toBe(400);
    expect(moved.body.message).toMatch(/There is no course 3/);
    const fresh = await call<Err>("PATCH", `/v1/menus/${ids.menu}`, { token: admin(), body: { sections: [...sections, { id: randomUUID(), name: "Late", default_course_no: 3, items: [] }] } });
    expect(fresh.status).toBe(400);
    expect((await setNames([])).status).toBe(200);
    expect((await call<Err>("PATCH", `/v1/menus/${ids.menu}`, { token: admin(), body: { sections } })).status).toBe(200);
    expect((await call<Err>("PATCH", `/v1/menus/${ids.menu}`, { token: admin(), body: { sections: sections.map((s) => (s.id === ids.desserts ? { ...s, default_course_no: 1 } : s)) } })).status).toBe(400);
    expect((await setNames(NAMES)).status).toBe(200);
    expect((await read()).map((s) => s.default_course_no)).toEqual(sections.map((s) => s.default_course_no));
  });
});

describe("new course names reach the menu's clients", () => {
  it("emit menu.updated to each of the merchant's outlets, only when the names change", async () => {
    const outlets = [w.m.outletId, w.m.outlet2Id];
    const before = await Promise.all(outlets.map((o) => outletEvents(o, "menu.updated")));
    const changed = await setNames(["Starters", "Mains", "Puddings"]);
    expect(changed.status).toBe(200);
    expect(changed.body.events.map((e) => e.type).sort()).toEqual(["menu.updated", "menu.updated", "merchant.settings_updated"]);
    const after = await Promise.all(outlets.map((o) => outletEvents(o, "menu.updated")));
    for (const [i, evs] of after.entries()) {
      expect(evs.length - before[i]!.length).toBe(1);
      expect(evs.at(-1)).toMatchObject({ type: "menu.updated", aggregate: { kind: "merchant", id: w.m.merchantId }, payload: { course_names: ["Starters", "Mains", "Puddings"] } });
    }
    // The same names again (trimmed, they are the same), or another setting: nothing for the menu.
    expect((await setNames([" Starters", "Mains", "Puddings "])).body.events.map((e) => e.type)).toEqual(["merchant.settings_updated"]);
    expect((await call<{ events: { type: string }[] }>("PATCH", "/v1/merchant/settings", { token: admin(), body: { receipt_footer: "Thank you" } })).body.events.map((e) => e.type).filter((t) => t === "menu.updated")).toEqual([]);
    expect((await Promise.all(outlets.map((o) => outletEvents(o, "menu.updated")))).map((e) => e.length)).toEqual(after.map((e) => e.length));
    expect((await setNames(NAMES)).status).toBe(200);
  });
});

describe("a product's default from its menu sections", () => {
  it("follows the menu as displayed: a parent, then its sub-sections, then the next top-level section", async () => {
    // Sort is saved per parent: the sub-section's 5 is among its siblings, so it still comes before Second (1).
    await must("POST", "/v1/menus", admin(), {
      id: ids.treeMenu,
      brand_id: w.m.brandId,
      name: "Tree",
      sections: [
        { id: ids.top, name: "Top", sort: 0, items: [] },
        { id: ids.topChild, name: "Top child", parent_id: ids.top, sort: 5, default_course_no: 2, items: [{ product_id: ids.tree }] },
        { id: ids.second, name: "Second", sort: 1, default_course_no: 1, items: [{ product_id: ids.tree }, { product_id: ids.bread }] },
      ],
    });
    await must("POST", "/v1/channel-links", admin(), { id: ids.treeLink, channel: "pos", outlet_id: w.m.outlet2Id, brand_id: w.m.brandId, menu_id: ids.treeMenu });
    const menu = await menuOf(ids.treeLink);
    expect(menu.products[ids.tree]!.default_course_no).toBe(2);
    expect(menu.products[ids.bread]!.default_course_no).toBe(1);
  });

  it("takes the first displayed of two sections that both have one, and a sub-section's own over its parent's", async () => {
    // On the dinner menu the cake is in Sweet (no default, parent Desserts 3). Give Sweet its own 1, and put the cake in Mains (2) too.
    const sections = (await must<{ data: { sections: { id: string; name: string; parent_id: string | null; sort: number; default_course_no: number | null; items: { product_id: string }[] }[] } }>("GET", `/v1/menus/${ids.menu}`, admin())).data.sections;
    const next = sections.map((s) => (s.id === ids.sweet ? { ...s, default_course_no: 1 } : s.id === ids.mains ? { ...s, items: [...s.items, { product_id: ids.cake }] } : s));
    await must("PATCH", `/v1/products/${ids.cake}`, admin(), { default_course_no: null });
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections: next });
    expect((await menuOf(w.ids.posLink)).products[ids.cake]!.default_course_no).toBe(2);
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections: sections.map((s) => (s.id === ids.sweet ? { ...s, default_course_no: 1 } : s)) });
    expect((await menuOf(w.ids.posLink)).products[ids.cake]!.default_course_no).toBe(1);
    await must("PATCH", `/v1/menus/${ids.menu}`, admin(), { sections: sections.map((s) => (s.id === ids.sweet ? { ...s, default_course_no: null } : s)) });
    await must("PATCH", `/v1/products/${ids.cake}`, admin(), { default_course_no: 3 });
  });
});

describe("courses on dine-in orders only", () => {
  it("refuses a course on lines.update on a takeaway", async () => {
    const order = await openOrder("takeaway");
    const s = await add(order, [{ product_id: ids.steak }]);
    expect(s.body.data.lines[0]!.course_no).toBeNull();
    const r = await update(order, s.body.data.lines[0]!.id, { course_no: 2 });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/dine-in/);
    expect((await update(order, s.body.data.lines[0]!.id, { course_no: null })).status).toBe(200);
    await close(order);
  });

  it("keeps the numbers through a change to takeaway and back, and shows them only while it is dine-in", async () => {
    const order = await openOrder();
    const s = await add(order, [{ product_id: ids.soup }, { product_id: ids.steak, hold: true }]);
    expect(s.body.data.lines.map((l) => l.course_no)).toEqual([1, 2]);
    const away = await call<{ data: Snap }>("POST", `/v1/orders/${order}/change-type`, { token: w.pins.server, body: { order_type: "takeaway" } });
    expect(away.status, JSON.stringify(away.body)).toBe(200);
    expect(away.body.data.lines.map((l) => l.course_no)).toEqual([null, null]);
    expect(away.body.data.courses).toEqual([]);
    expect((await db.sql<{ course_no: number }[]>`select course_no from order_lines where order_id = ${order} order by sort`).map((r) => r.course_no)).toEqual([1, 2]);
    const back = await call<{ data: Snap }>("POST", `/v1/orders/${order}/change-type`, { token: w.pins.server, body: { order_type: "dine_in", table_id: tables[nextTable++], pax: 2 } });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.data.lines.map((l) => l.course_no)).toEqual([1, 2]);
    expect(back.body.data.courses!.map((c) => [c.course_no, c.state])).toEqual([[1, "unsent"], [2, "held"]]);
    await close(order);
  });
});

describe("events and quotes carry the course", () => {
  it("line.added and line.updated payloads", async () => {
    const order = await openOrder();
    const s = await add(order, [{ product_id: ids.steak }, { product_id: ids.bread, course_no: null }]);
    const [steak, bread] = s.body.data.lines;
    await update(order, steak!.id, { course_no: 3 });
    await update(order, bread!.id, { notes: "Warm" });
    await update(order, bread!.id, { course_no: null });
    const evs = (await outletEvents(w.m.outletId, "line.added,line.updated")).filter((e) => e.aggregate.id === order);
    const added = evs.filter((e) => e.type === "line.added").map((e) => e.payload);
    expect(added[0]).toMatchObject({ line_id: steak!.id, course_no: 2 });
    expect(added[1]).toMatchObject({ line_id: bread!.id });
    expect(added[1]).not.toHaveProperty("course_no");
    const updated = evs.filter((e) => e.type === "line.updated").map((e) => e.payload);
    expect(updated[0]).toMatchObject({ line_id: steak!.id, course_no: 3 });
    expect(updated[1]).toMatchObject({ line_id: bread!.id, notes: "Warm" });
    expect(updated[1]).not.toHaveProperty("course_no");
    expect(updated[2]).toMatchObject({ line_id: bread!.id, course_no: null });
    await close(order);
  });

  it("orders.quote takes extra lines with a course, prices them as without, and refuses one beyond the list", async () => {
    const order = await openOrder();
    await add(order, [{ product_id: ids.steak }]);
    const quote = (extra: Record<string, unknown>[]) => call<{ data: { snapshot: Snap; pricing: { totals: unknown } } } & Err>("POST", `/v1/orders/${order}/quote`, { token: w.pins.server, body: { extra_lines: extra.map((l) => ({ line_id: randomUUID(), quantity: 2, ...l })) } });
    const withCourse = await quote([{ product_id: ids.soup, course_no: 3 }]);
    const without = await quote([{ product_id: ids.soup, course_no: null }]);
    expect(withCourse.status, JSON.stringify(withCourse.body)).toBe(200);
    expect(withCourse.body.data.pricing.totals).toEqual(without.body.data.pricing.totals);
    const beyond = await quote([{ product_id: ids.soup, course_no: 4 }]);
    expect(beyond.status).toBe(400);
    expect(beyond.body.details).toMatchObject({ field: "course_no" });
    await close(order);
  });
});

describe("a merchant whose settings row is missing", () => {
  it("reads its orders as with no courses instead of failing with 404", async () => {
    const order = await openOrder();
    const s = (await add(order, [{ product_id: ids.steak }])).body.data;
    const m = w.m.merchantId;
    await db.sql.unsafe(`create table settings_aside as select * from merchant_settings where merchant_id = '${m}'`);
    await db.sql`delete from merchant_settings where merchant_id = ${m}`;
    try {
      const r = await call<{ data: Snap } & Err>("GET", `/v1/orders/${order}`, { token: w.pins.server });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.data).not.toHaveProperty("courses");
      expect(r.body.data.lines[0]).not.toHaveProperty("course_no");
    } finally {
      await db.sql.unsafe(`insert into merchant_settings select * from settings_aside; drop table settings_aside`);
    }
    expect(s.lines).toHaveLength(1);
    await close(order);
  });
});
