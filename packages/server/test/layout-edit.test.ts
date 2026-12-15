import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestDb } from "./helpers.js";
import { bootWorld, orderHelpers, type Call, type World } from "./world.js";
import { MAX_LAYOUT_PAGES, MAX_LAYOUT_TILES, MAX_TILES_PER_PAGE } from "../src/routes/floor.js";

/**
 * Managers edit a station's menu buttons on the POS (colour, label, order, duplicates) through layouts.create and
 * layouts.update, gated by `layouts.edit`: Manager and above, or a lower role with a Manager's PIN for that station.
 * A stale save is refused, never written over another's.
 */
let db: TestDb;
let call: Call;
let w: World;
let h: ReturnType<typeof orderHelpers>;

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
  h = orderHelpers(call, w);
});
afterAll(async () => db.drop());

type Layout = { id: string; version: number; pages: { id: string; name: string; tiles: { id: string; label: string; color: string; product_id?: string }[] }[] };
type Res = { data: Layout; code?: string; message?: string; details?: Record<string, unknown> };

const tile = (id: string, productId: string, label: string, color = "stone") => ({ id, kind: "product", product_id: productId, label, color, access_level: "everyone" });
const pages = (tiles: ReturnType<typeof tile>[]) => [{ id: "all", name: "All", tiles }];
const create = (token: string, body: Record<string, unknown>) => call<Res>("POST", "/v1/layouts", { token, body: { brand_id: w.m.brandId, ...body } });
const update = (token: string, id: string, body: Record<string, unknown>) => call<Res>("PATCH", `/v1/layouts/${id}`, { token, body });
const grant = (token: string, pin: string) => call<{ data: { override_id: string }; code?: string }>("POST", "/v1/overrides", { token, body: { action: "layouts.edit", target_kind: "station", target_id: w.ids.station, approver_pin: pin, args: {} } });
const stationLayout = async (stationId: string) => (await db.sql<{ layout_id: string | null }[]>`select layout_id::text from stations where id = ${stationId}`)[0]!.layout_id;

describe("editing the menu buttons on the POS", () => {
  let layoutId = "";

  it("a Cashier needs a Manager's PIN; a Manager's first save becomes the station's layout, once", async () => {
    const first = pages([tile("a", w.ids.laksa, "Laksa", "amber"), tile("b", w.ids.kopi, "Kopi", "teal")]);
    const byCashier = await create(w.pins.cashier, { station_id: w.ids.station, pages: first });
    expect(byCashier.status).toBe(403);
    expect(byCashier.body).toMatchObject({ code: "permission_denied", details: { required_role: "manager", override_allowed: true } });
    // A Manager may not make a layout that no station of theirs shows.
    expect((await create(w.pins.manager, { pages: first })).status).toBe(403);
    expect((await create(w.pins.manager, { station_id: w.ids.station2, pages: first })).status).toBe(403);

    const made = await create(w.pins.manager, { station_id: w.ids.station, pages: first });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    layoutId = made.body.data.id;
    expect(await stationLayout(w.ids.station)).toBe(layoutId);
    // Another Manager's first save, started from the same menu buttons, is told the first one won.
    const second = await create(w.pins.admin, { station_id: w.ids.station, pages: first });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("version_conflict");
    expect(await stationLayout(w.ids.station)).toBe(layoutId);
    // The refused save leaves no layout behind.
    expect((await db.sql<{ n: number }[]>`select count(*)::int as n from pos_layouts where merchant_id = ${w.m.merchantId}`)[0]!.n).toBe(1);
  });

  it("a Cashier's save goes through with a Manager's PIN for this station, and the audit trail names the Manager", async () => {
    const save = { pages: pages([tile("b", w.ids.kopi, "Kopi", "teal"), tile("a", w.ids.laksa, "Laksa", "amber")]), expected_version: 1 };
    expect((await update(w.pins.cashier, layoutId, save)).status).toBe(403);
    // A Cashier's PIN approves nothing here.
    expect((await grant(w.pins.cashier, "333333")).status).toBe(403);
    const g = await grant(w.pins.cashier, "222222");
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    // The approval is for station 1's buttons: the Cashier on station 2 cannot use it.
    expect((await update(w.pins.cashierStation2, layoutId, { ...save, override_id: g.body.data.override_id })).status).toBe(403);
    const ok = await update(w.pins.cashier, layoutId, { ...save, override_id: g.body.data.override_id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.version).toBe(2);
    const audit = await db.sql<{ approver_id: string | null; actor_id: string }[]>`select approver_id::text, actor_id::text from audit_log where action = 'layouts.update' and target_id = ${layoutId}`;
    expect(audit).toEqual([{ approver_id: w.m.manager.id, actor_id: w.m.cashier.id }]);
  });

  it("the new order persists, and a stale save is refused with nothing written over", async () => {
    const read = await call<Res>("GET", `/v1/layouts/${layoutId}`, { token: w.pins.server });
    expect(read.body.data.pages[0]!.tiles.map((t) => t.id)).toEqual(["b", "a"]);
    const mine = await update(w.pins.manager, layoutId, { pages: pages([tile("a", w.ids.laksa, "Laksa", "rose"), tile("b", w.ids.kopi, "Kopi", "teal")]), expected_version: 2 });
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const theirs = await update(w.pins.admin, layoutId, { pages: pages([tile("b", w.ids.kopi, "Kopi", "sky")]), expected_version: 2 });
    expect(theirs.status).toBe(409);
    expect(theirs.body).toMatchObject({ code: "version_conflict", message: "Someone else changed these buttons", details: { current_version: 3, expected_version: 2 } });
    const now = await call<Res>("GET", `/v1/layouts/${layoutId}`, { token: w.pins.server });
    expect(now.body.data.version).toBe(3);
    expect(now.body.data.pages[0]!.tiles.map((t) => `${t.id}:${t.color}`)).toEqual(["a:rose", "b:teal"]);
  });

  it("a colour is one of the 12; a Manager edits buttons but neither renames nor archives the layout", async () => {
    expect((await update(w.pins.manager, layoutId, { pages: pages([tile("a", w.ids.laksa, "Laksa", "neon")]), expected_version: 3 })).status).toBe(400);
    expect((await update(w.pins.manager, layoutId, { name: "Mine" })).status).toBe(403);
    expect((await update(w.pins.manager, layoutId, { archived: true })).status).toBe(403);
    expect((await update(w.pins.admin, layoutId, { name: "Floor" })).status).toBe(200);
  });

  it("a renamed button and a duplicate leave the product, the bill and the kitchen ticket as they were", async () => {
    const before = (await db.sql<{ n: number }[]>`select count(*)::int as n from products where merchant_id = ${w.m.merchantId}`)[0]!.n;
    const cur = (await call<Res>("GET", `/v1/layouts/${layoutId}`, { token: w.pins.server })).body.data;
    const renamed = await update(w.pins.manager, layoutId, { pages: [...pages([tile("a", w.ids.laksa, "Big bowl", "rose"), tile("b", w.ids.kopi, "Kopi", "teal")]), { id: "more", name: "More", tiles: [tile("a2", w.ids.laksa, "Big bowl", "rose")] }], expected_version: cur.version });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await db.sql<{ n: number }[]>`select count(*)::int as n from products where merchant_id = ${w.m.merchantId}`)[0]!.n).toBe(before);
    expect((await db.sql<{ name: string }[]>`select name from products where id = ${w.ids.laksa}`)[0]!.name).toBe("Laksa");

    const s = await h.orderWith(w.pins.server, [{ product_id: w.ids.laksa }]);
    expect((s.lines[0] as unknown as { name: string }).name).toBe("Laksa");
    await h.fire(w.pins.server, s.id);
    const jobs = await db.sql<{ payload: string }[]>`select payload from print_jobs where merchant_id = ${w.m.merchantId} and order_id = ${s.id}`;
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) {
      const ticket = Buffer.from(j.payload, "base64").toString("latin1");
      expect(ticket).toContain("Laksa");
      expect(ticket).not.toContain("Big bowl");
    }
  });

  it("a price stays with the product's own rule: a Manager cannot change it from the buttons", async () => {
    expect((await call("PATCH", `/v1/products/${w.ids.laksa}`, { token: w.pins.manager, body: { price: 1700 } })).status).toBe(403);
    const byAdmin = await call<{ data: { price: number } }>("PATCH", `/v1/products/${w.ids.laksa}`, { token: w.pins.admin, body: { price: 1700 } });
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body.data.price).toBe(1700);
  });
});

/** Review pass 1: below Admin, only the layout the caller's own station shows, one station's alone. */
describe("whose buttons a Manager may edit", () => {
  let managerStation2 = "";
  let layout1 = "";
  let layout2 = "";
  const current = async (id: string) => (await call<Res>("GET", `/v1/layouts/${id}`, { token: w.pins.server })).body.data;
  const raw = (token: string, body: Record<string, unknown>) => call<Res>("POST", "/v1/layouts", { token, body: { brand_id: w.m.brandId, ...body } });
  const grantFor = (token: string, stationId: string) => call<{ data: { override_id: string }; code?: string }>("POST", "/v1/overrides", { token, body: { action: "layouts.edit", target_kind: "station", target_id: stationId, approver_pin: "222222", args: {} } });

  beforeAll(async () => {
    const r = await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: w.station2Token, body: { pin: "222222" } });
    managerStation2 = r.body.data.session_token;
    layout1 = (await stationLayout(w.ids.station))!;
  });

  it("below Admin, a first layout is the pages only: the name, id and legacy id are an Admin's", async () => {
    const body = { station_id: w.ids.station2, pages: pages([tile("k", w.ids.kopi, "Kopi")]) };
    expect((await raw(managerStation2, { ...body, name: "Mine" })).status).toBe(403);
    expect((await raw(managerStation2, { ...body, id: "00000000-0000-4000-8000-000000000001" })).status).toBe(403);
    expect((await raw(managerStation2, { ...body, legacy_id: "L1" })).status).toBe(403);
    const made = await raw(managerStation2, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    layout2 = made.body.data.id;
    expect((made.body.data as unknown as { name: string }).name).toBe("Bar");
    expect(await stationLayout(w.ids.station2)).toBe(layout2);
  });

  it("a Manager on station 1 cannot rewrite station 2's buttons, nor from a back-office session", async () => {
    const save = { pages: pages([tile("k", w.ids.kopi, "Mine", "rose")]), expected_version: 1 };
    const other = await update(w.pins.manager, layout2, save);
    expect(other.status).toBe(403);
    expect(other.body.code).toBe("permission_denied");
    const cur = await current(layout1);
    expect((await update(w.m.manager.token, layout1, { pages: cur.pages, expected_version: cur.version })).status).toBe(403);
    expect((await current(layout2)).version).toBe(1);
  });

  it("a Cashier with a valid approval from station 1 cannot use it on a layout station 1 does not show", async () => {
    const g = await grantFor(w.pins.cashier, w.ids.station);
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    const r = await update(w.pins.cashier, layout2, { pages: pages([tile("k", w.ids.kopi, "Mine", "rose")]), expected_version: 1, override_id: g.body.data.override_id });
    expect(r.status).toBe(403);
    expect((await current(layout2)).version).toBe(1);
  });

  it("an approval is asked for the requester's own station only", async () => {
    const g = await grantFor(w.pins.cashier, w.ids.station2);
    expect(g.status).toBe(403);
    expect(g.body.code).toBe("permission_denied");
  });

  it("pages are saved only from the version they were read at, for every role", async () => {
    const cur = await current(layout1);
    expect((await update(w.pins.manager, layout1, { pages: cur.pages })).status).toBe(400);
    expect((await update(w.pins.admin, layout1, { pages: cur.pages })).status).toBe(400);
    expect((await update(w.pins.admin, layout1, { pages: cur.pages, expected_version: cur.version - 1 })).status).toBe(409);
  });

  it("a label is 1 to 40 characters, trimmed", async () => {
    const cur = await current(layout1);
    const at = (label: string) => update(w.pins.manager, layout1, { pages: pages([tile("a", w.ids.laksa, label), tile("b", w.ids.kopi, "Kopi")]), expected_version: cur.version });
    expect((await at("x".repeat(41))).status).toBe(400);
    expect((await at("   ")).status).toBe(400);
    const ok = await at(`  ${"y".repeat(40)}  `);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.pages[0]!.tiles[0]!.label).toBe("y".repeat(40));
  });

  it("below Admin a button's access level stays as stored; a new one takes the default, or its product's stored level", async () => {
    let cur = await current(layout1);
    const restricted = { ...tile("a", w.ids.laksa, "Laksa"), access_level: "manager" };
    const byAdmin = await update(w.pins.admin, layout1, { pages: pages([restricted, tile("b", w.ids.kopi, "Kopi")]), expected_version: cur.version });
    expect(byAdmin.status, JSON.stringify(byAdmin.body)).toBe(200);
    cur = byAdmin.body.data;
    // Lowered, raised, or a new button with a level of its own: refused.
    expect((await update(w.pins.manager, layout1, { pages: pages([{ ...restricted, access_level: "everyone" }, tile("b", w.ids.kopi, "Kopi")]), expected_version: cur.version })).status).toBe(403);
    expect((await update(w.pins.manager, layout1, { pages: pages([restricted, { ...tile("b", w.ids.kopi, "Kopi"), access_level: "manager" }]), expected_version: cur.version })).status).toBe(403);
    expect((await update(w.pins.manager, layout1, { pages: pages([restricted, tile("b", w.ids.kopi, "Kopi"), { ...tile("w", w.ids.wine, "Wine"), access_level: "cashier" }]), expected_version: cur.version })).status).toBe(403);
    // A duplicate keeps its product's level, and a new product's button is for everyone.
    const ok = await update(w.pins.manager, layout1, { pages: pages([restricted, { ...restricted, id: "a2" }, tile("b", w.ids.kopi, "Kopi"), tile("w", w.ids.wine, "Wine")]), expected_version: cur.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it("below Admin the access level is the product's: no swap, re-point, remove-and-re-add or editor duplicate leaks or blocks", async () => {
    const at = (id: string, productId: string, label: string, level: string) => ({ ...tile(id, productId, label), access_level: level });
    const admin = async (ts: ReturnType<typeof tile>[]) => {
      const r = await update(w.pins.admin, layout1, { pages: pages(ts), expected_version: (await current(layout1)).version });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data.version;
    };
    const manager = async (ts: ReturnType<typeof tile>[], version: number) => (await update(w.pins.manager, layout1, { pages: pages(ts), expected_version: version })).status;
    let v = await admin([at("a", w.ids.laksa, "Laksa", "admin"), tile("b", w.ids.kopi, "Kopi")]);
    // (1) An everyone button re-pointed at the Admin-only product.
    expect(await manager([tile("b", w.ids.laksa, "Laksa")], v)).toBe(403);
    // (2) Two buttons swap products and keep their levels.
    expect(await manager([at("a", w.ids.kopi, "Kopi", "admin"), tile("b", w.ids.laksa, "Laksa")], v)).toBe(403);
    // (3) Every Laksa button removed (to add one back at everyone in a second save): the first save is refused already.
    expect(await manager([tile("b", w.ids.kopi, "Kopi")], v)).toBe(403);
    expect(await manager([tile("a-new", w.ids.laksa, "Laksa"), tile("b", w.ids.kopi, "Kopi")], v)).toBe(403);
    // (4) An Admin gave one product two levels: the editor's duplicate of the everyone one is accepted.
    v = await admin([at("a", w.ids.laksa, "Laksa", "admin"), tile("a2", w.ids.laksa, "Laksa"), tile("b", w.ids.kopi, "Kopi")]);
    expect(await manager([at("a", w.ids.laksa, "Laksa", "admin"), tile("a2", w.ids.laksa, "Laksa"), tile("a3", w.ids.laksa, "Laksa"), tile("b", w.ids.kopi, "Kopi")], v)).toBe(200);
    // Put back as the next test expects it.
    await admin([tile("a", w.ids.laksa, "Laksa"), tile("b", w.ids.kopi, "Kopi")]);
  });

  it("below Admin a layout is bounded: pages, buttons per page and buttons in all", async () => {
    const cur = await current(layout1);
    const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => tile(`${prefix}${i}`, w.ids.kopi, "Kopi"));
    const page = (id: string, n: number) => ({ id, name: id, tiles: many(n, `${id}-`) });
    const save = (token: string, ps: unknown[]) => update(token, layout1, { pages: ps, expected_version: cur.version });
    const tooManyPages = Array.from({ length: MAX_LAYOUT_PAGES + 1 }, (_, i) => page(`p${i}`, 1));
    const tooManyOnPage = [page("p", MAX_TILES_PER_PAGE + 1)];
    const tooManyInAll = Array.from({ length: Math.ceil((MAX_LAYOUT_TILES + 1) / MAX_TILES_PER_PAGE) }, (_, i) => page(`p${i}`, MAX_TILES_PER_PAGE));
    for (const ps of [tooManyPages, tooManyOnPage, tooManyInAll]) {
      const r = await save(w.pins.manager, ps);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("validation");
    }
    // A folder's buttons count too.
    const folder = { id: "f", kind: "folder", label: "Drinks", color: "teal", access_level: "everyone", tiles: many(MAX_TILES_PER_PAGE, "c") };
    expect((await save(w.pins.manager, [{ id: "p", name: "p", tiles: [folder] }])).status).toBe(400);
    expect((await current(layout1)).version).toBe(cur.version);
    // At the limits, and an Admin past them: saved.
    expect((await save(w.pins.manager, [page("p", MAX_TILES_PER_PAGE)])).status).toBe(200);
    const r = await update(w.pins.admin, layout1, { pages: tooManyPages, expected_version: cur.version + 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await update(w.pins.admin, layout1, { pages: pages([tile("a", w.ids.laksa, "Laksa"), tile("b", w.ids.kopi, "Kopi")]), expected_version: cur.version + 2 })).status).toBe(200);
  });

  it("a layout more than one station shows is an Admin's to edit", async () => {
    expect((await call("PATCH", `/v1/stations/${w.ids.station2}`, { token: w.pins.admin, body: { layout_id: layout1 } })).status).toBe(200);
    const cur = await current(layout1);
    const byManager = await update(w.pins.manager, layout1, { pages: cur.pages, expected_version: cur.version });
    expect(byManager.status).toBe(403);
    expect(byManager.body.message).toMatch(/other stations/i);
    expect((await update(w.pins.admin, layout1, { pages: cur.pages, expected_version: cur.version })).status).toBe(200);
    expect((await call("PATCH", `/v1/stations/${w.ids.station2}`, { token: w.pins.admin, body: { layout_id: layout2 } })).status).toBe(200);
  });
});

/** Photos on the POS buttons: a per-layout switch, off by default, saved by the editor with the pages. */
describe("photos on the menu buttons", () => {
  type Shown = Layout & { show_photos: boolean };
  const read = async (id: string) => (await call<{ data: Shown }>("GET", `/v1/layouts/${id}`, { token: w.pins.server })).body.data;
  let layout1 = "";
  let layout2 = "";
  beforeAll(async () => {
    layout1 = (await stationLayout(w.ids.station))!;
    layout2 = (await stationLayout(w.ids.station2))!;
  });

  it("is off for every existing layout, and for a row written without it", async () => {
    expect((await read(layout1)).show_photos).toBe(false);
    expect((await read(layout2)).show_photos).toBe(false);
    const [row] = await db.sql<{ show_photos: boolean }[]>`insert into pos_layouts (merchant_id, brand_id, name) values (${w.m.merchantId}, ${w.m.brandId}, 'Old') returning show_photos`;
    expect(row!.show_photos).toBe(false);
    const list = await call<{ data: { id: string; show_photos: boolean }[] }>("GET", `/v1/layouts?brand_id=${w.m.brandId}`, { token: w.pins.server });
    expect(list.body.data.every((l) => l.show_photos === false)).toBe(true);
  });

  it("a Manager turns it on for their own station with the pages, over the version read; a stale save is refused", async () => {
    const cur = await read(layout1);
    // Like the pages, the switch needs the version the edit started from.
    expect((await update(w.pins.manager, layout1, { show_photos: true })).status).toBe(400);
    const on = await update(w.pins.manager, layout1, { pages: cur.pages, show_photos: true, expected_version: cur.version });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect((on.body.data as Shown).show_photos).toBe(true);
    expect((await read(layout1)).show_photos).toBe(true);
    const stale = await update(w.pins.manager, layout1, { pages: cur.pages, show_photos: false, expected_version: cur.version });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
    expect((await read(layout1)).show_photos).toBe(true);
    const audit = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'layouts.update' and target_id = ${layout1} order by occurred_at desc limit 1`;
    expect(audit[0]!.details).toMatchObject({ show_photos: true });
    // Pages left out: only the switch changes.
    const now = await read(layout1);
    const off = await update(w.pins.manager, layout1, { show_photos: false, expected_version: now.version });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await read(layout1)).pages).toEqual(now.pages);
    expect((await read(layout1)).show_photos).toBe(false);
  });

  it("a Cashier cannot change it without a Manager's approval, and nobody below Admin changes another station's", async () => {
    const cur = await read(layout1);
    const byCashier = await update(w.pins.cashier, layout1, { show_photos: true, expected_version: cur.version });
    expect(byCashier.status).toBe(403);
    expect(byCashier.body.code).toBe("permission_denied");
    const other = await read(layout2);
    const byManager = await update(w.pins.manager, layout2, { show_photos: true, expected_version: other.version });
    expect(byManager.status).toBe(403);
    expect((await read(layout1)).show_photos).toBe(false);
    expect((await read(layout2)).show_photos).toBe(false);
  });

  it("an older client that saves the pages without show_photos leaves it on", async () => {
    const cur = await read(layout1);
    expect((await update(w.pins.manager, layout1, { show_photos: true, expected_version: cur.version })).status).toBe(200);
    const on = await read(layout1);
    // The body an editor from before the switch sends: pages and the version, nothing else.
    const old = await update(w.pins.manager, layout1, { pages: on.pages, expected_version: on.version });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect((old.body.data as Shown).show_photos).toBe(true);
    expect((await read(layout1)).show_photos).toBe(true);
    expect((await read(layout1)).version).toBe(on.version + 1);
  });

  it("a save of show_photos alone moves the version on and emits layout.updated carrying it", async () => {
    const cur = await read(layout1);
    const off = await update(w.pins.manager, layout1, { show_photos: false, expected_version: cur.version });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.data.version).toBe(cur.version + 1);
    expect((await read(layout1)).version).toBe(cur.version + 1);
    const [ev] = await db.sql<{ payload: Record<string, unknown>; aggregate_version: number | null }[]>`select payload, aggregate_version from events where type = 'layout.updated' and aggregate_id = ${layout1} order by seq desc limit 1`;
    expect(ev!.payload).toMatchObject({ show_photos: false, pages_replaced: false });
    expect(Number(ev!.aggregate_version)).toBe(cur.version + 1);
  });
});

describe("a Manager changes a price from the POS button editor", () => {
  const reprice = (token: string, productId: string, body: Record<string, unknown>) => call<{ data: { price: number }; code?: string }>("PATCH", `/v1/products/${productId}/pos-price`, { token, body });
  const priceOf = async (id: string) => (await db.sql<{ price: number }[]>`select price from products where id = ${id}`)[0]!.price;

  it("a Manager signed in on the station changes the price of a product on its menu, audited with the old and new price", async () => {
    const before = await priceOf(w.ids.kopi);
    const r = await reprice(w.pins.manager, w.ids.kopi, { price: before + 20 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.price).toBe(before + 20);
    const audit = await db.sql<{ actor_id: string; details: Record<string, unknown> }[]>`select actor_id::text, details from audit_log where action = 'products.set_pos_price' and target_id = ${w.ids.kopi}`;
    expect(audit).toEqual([{ actor_id: w.m.manager.id, details: { old_price: before, new_price: before + 20, station_id: w.ids.station } }]);
  });

  it("each audit row's old price is the price that change replaced, sequential or racing", async () => {
    const start = await priceOf(w.ids.kopi);
    const audits = async () => (await db.sql<{ details: { old_price: number; new_price: number } }[]>`select details from audit_log where action = 'products.set_pos_price' and target_id = ${w.ids.kopi} order by occurred_at`).map((r) => r.details);
    const seen = (await audits()).length;
    expect((await reprice(w.pins.manager, w.ids.kopi, { price: start + 1 })).status).toBe(200);
    expect((await reprice(w.pins.manager, w.ids.kopi, { price: start + 2 })).status).toBe(200);
    expect((await audits()).slice(seen)).toEqual([{ old_price: start, new_price: start + 1 }, { old_price: start + 1, new_price: start + 2 }].map((d) => expect.objectContaining(d)));
    // Two at once: one replaced the price before, the other the first one's price, never both the same.
    const both = await Promise.all([reprice(w.pins.manager, w.ids.kopi, { price: start + 3 }), reprice(w.pins.manager, w.ids.kopi, { price: start + 4 })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const raced = (await audits()).slice(seen + 2);
    expect(raced).toHaveLength(2);
    const [first, second] = raced[0]!.old_price === start + 2 ? [raced[0]!, raced[1]!] : [raced[1]!, raced[0]!];
    expect(first.old_price).toBe(start + 2);
    expect(second.old_price).toBe(first.new_price);
    expect(await priceOf(w.ids.kopi)).toBe(second.new_price);
  });

  it("the price only, of a product on this station's menu, from a PIN session", async () => {
    const before = await priceOf(w.ids.kopi);
    expect((await reprice(w.pins.manager, w.ids.kopi, { price: 300, name: "Coffee" })).status).toBe(400);
    expect((await reprice(w.m.manager.token, w.ids.kopi, { price: 300 })).status).toBe(403);
    const off = await call<{ data: { id: string } }>("POST", "/v1/products", { token: w.pins.admin, body: { name: "Off menu", price: 500 } });
    expect((await reprice(w.pins.manager, off.body.data.id, { price: 600 })).status).toBe(403);
    expect(await priceOf(off.body.data.id)).toBe(500);
    expect(await priceOf(w.ids.kopi)).toBe(before);
  });

  it("a Cashier cannot, not even with a Manager's approval to edit the buttons; products.update stays an Admin's", async () => {
    const before = await priceOf(w.ids.kopi);
    expect((await reprice(w.pins.cashier, w.ids.kopi, { price: 300 })).status).toBe(403);
    const g = await call<{ data: { override_id: string } }>("POST", "/v1/overrides", { token: w.pins.cashier, body: { action: "layouts.edit", target_kind: "station", target_id: w.ids.station, approver_pin: "222222", args: {} } });
    expect(g.status).toBe(201);
    expect((await call("PATCH", `/v1/products/${w.ids.kopi}/pos-price`, { token: w.pins.cashier, body: { price: 300 }, headers: { "x-override-id": g.body.data.override_id } })).status).toBe(403);
    expect((await call("PATCH", `/v1/products/${w.ids.kopi}`, { token: w.pins.manager, body: { price: 300 } })).status).toBe(403);
    expect(await priceOf(w.ids.kopi)).toBe(before);
  });
});
