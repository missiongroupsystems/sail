import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A brand's background colour for the guest app: a `#rrggbb` hex or null (the default white page). Anything else is
 * refused under the field and nothing is stored; a brand that never set one, or reset it, reads null, as does the
 * menu the guest app is given.
 */
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { product: randomUUID(), menu: randomUUID(), link: randomUUID() };
type BrandBody = { data: { background_color: string | null; accent_color: string | null } };
type Refusal = { code: string; details?: { field?: string; fields?: { field: string }[] } };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  const t = A.admin.token;
  for (const [path, body] of [
    ["/v1/products", { id: ids.product, name: "Kopi", price: 180 }],
    ["/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.product }] }] }],
    ["/v1/channel-links", { id: ids.link, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu }],
  ] as const) {
    const r = await call("POST", path, { token: t, body });
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
  }
});
afterAll(async () => db.drop());

const stored = async (id: string) => (await db.sql<{ background_color: string | null }[]>`select background_color from brands where id = ${id}`)[0]!.background_color;
const menuBrand = async () => (await call<{ data: { brand: { background_color: string | null } } }>("GET", `/v1/channel-links/${ids.link}/menu`, { token: A.admin.token })).body.data.brand;

describe("a brand's background colour", () => {
  it("is null for a brand that never set one, in the brand and in the guest's menu", async () => {
    const list = await call<{ data: { id: string; background_color: string | null }[] }>("GET", "/v1/brands", { token: A.admin.token });
    expect(list.body.data.find((b) => b.id === A.brandId)).toMatchObject({ background_color: null });
    const created = await call<BrandBody>("POST", "/v1/brands", { token: A.admin.token, body: { name: "No background" } });
    expect(created.status).toBe(201);
    expect(created.body.data.background_color).toBeNull();
    expect((await menuBrand()).background_color).toBeNull();
  });

  it("refuses anything but a 6-digit hex, on create and on update, and stores nothing", async () => {
    for (const background_color of ["#fff", "white", "F6F1E7", "#F6F1E", "#F6F1E7FF", "#GGGGGG", "", "rgb(0,0,0)"]) {
      const created = await call<Refusal>("POST", "/v1/brands", { token: A.admin.token, body: { name: `Bad ${background_color}`, background_color } });
      expect(created.status, `${background_color}: ${JSON.stringify(created.body)}`).toBe(400);
      expect(JSON.stringify(created.body)).toContain("background_color");
      const patched = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: A.admin.token, body: { background_color } });
      expect(patched.status, background_color).toBe(400);
      expect(await stored(A.brandId)).toBeNull();
    }
    const [left] = await db.sql<{ n: number }[]>`select count(*)::int as n from brands where name like 'Bad %'`;
    expect(left!.n).toBe(0);
  });

  it("is set, given to the guest app with the menu, left alone by an edit that does not send it, and reset with null", async () => {
    const id = A.brandId;
    const set = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: "#14213D" } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data.background_color).toBe("#14213D");
    expect((await menuBrand()).background_color).toBe("#14213D");
    const renamed = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { accent_color: "#B4235E" } });
    expect(renamed.body.data).toMatchObject({ background_color: "#14213D", accent_color: "#B4235E" });
    const reset = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: null } });
    expect(reset.body.data.background_color).toBeNull();
    expect(await stored(id)).toBeNull();
    expect((await menuBrand()).background_color).toBeNull();
  });

  it("is taken on create", async () => {
    const r = await call<BrandBody>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Cream", background_color: "#F6F1E7" } });
    expect(r.status).toBe(201);
    expect(r.body.data.background_color).toBe("#F6F1E7");
  });
});
