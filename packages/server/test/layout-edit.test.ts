import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestDb } from "./helpers.js";
import { bootWorld, orderHelpers, type Call, type World } from "./world.js";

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
const create = (token: string, body: Record<string, unknown>) => call<Res>("POST", "/v1/layouts", { token, body: { brand_id: w.m.brandId, name: "Floor buttons", ...body } });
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
