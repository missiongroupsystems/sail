import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** A new category goes to the bottom of its siblings; many products archive in one call. */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
});
afterAll(async () => {
  await db.drop();
});

type Category = { id: string; name: string; sort: number };
const category = async (m: SeededMerchant, body: Record<string, unknown>) => {
  const r = await call<{ data: Category }>("POST", "/v1/categories", { token: m.admin.token, body });
  expect(r.status).toBe(201);
  return r.body.data;
};

describe("categories.create without a sort", () => {
  it("puts a top-level category after the others", async () => {
    expect((await category(A, { name: "Drinks" })).sort).toBe(0);
    expect((await category(A, { name: "Mains" })).sort).toBe(1);
    expect((await category(A, { name: "Desserts" })).sort).toBe(2);
    // Another merchant's categories do not count.
    expect((await category(B, { name: "Drinks" })).sort).toBe(0);
    const list = await call<{ data: Category[] }>("GET", "/v1/categories", { token: A.admin.token });
    expect(list.body.data.map((c) => c.name)).toEqual(["Drinks", "Mains", "Desserts"]);
  });

  it("puts a sub-category after its own siblings only", async () => {
    const food = await category(A, { name: "Food" });
    expect((await category(A, { name: "Noodles", parent_id: food.id })).sort).toBe(0);
    expect((await category(A, { name: "Rice", parent_id: food.id })).sort).toBe(1);
    // An archived sibling holds no place.
    const soup = await category(A, { name: "Soup", parent_id: food.id });
    expect(soup.sort).toBe(2);
    expect((await call("PATCH", `/v1/categories/${soup.id}`, { token: A.admin.token, body: { archived: true } })).status).toBe(200);
    expect((await category(A, { name: "Salad", parent_id: food.id })).sort).toBe(2);
  });

  it("keeps a sort that is sent", async () => {
    expect((await category(A, { name: "Specials", sort: 0 })).sort).toBe(0);
    expect((await category(A, { name: "Sides", sort: 7 })).sort).toBe(7);
  });

  it("never places a new category past the highest sort allowed", async () => {
    const top = await category(B, { name: "Top", sort: 1_000_000 });
    expect(top.sort).toBe(1_000_000);
    expect((await category(B, { name: "After top" })).sort).toBe(1_000_000);
  });
});

describe("products.bulk_archive", () => {
  const product = async (m: SeededMerchant, name: string) => {
    const r = await call<{ data: { id: string } }>("POST", "/v1/products", { token: m.admin.token, body: { name, price: 100 } });
    expect(r.status).toBe(201);
    return r.body.data.id;
  };
  const archived = async (id: string) => (await call<{ data: { archived: boolean } }>("GET", `/v1/products/${id}`, { token: A.admin.token })).body.data.archived;
  const audits = async () => (await call<{ data: { action: string; details: Record<string, unknown> }[] }>("GET", "/v1/audit?limit=200", { token: A.admin.token })).body.data.filter((e) => e.action === "products.bulk_archive");

  it("archives every product sent, with one audit entry", async () => {
    const [tea, cake, bun] = [await product(A, "Tea"), await product(A, "Cake"), await product(A, "Bun")];
    const r = await call<{ data: { archived: number }; events: { type: string }[] }>("POST", "/v1/products/bulk-archive", { token: A.admin.token, body: { product_ids: [tea, cake] } });
    expect(r.status).toBe(200);
    expect(r.body.data.archived).toBe(2);
    expect(r.body.events.map((e) => e.type)).toEqual(["product.updated"]);
    expect([await archived(tea), await archived(cake), await archived(bun)]).toEqual([true, true, false]);
    const entries = await audits();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toEqual({ count: 2, product_ids: expect.arrayContaining([tea, cake]) });
    expect(entries[0]!.details["product_ids"]).toHaveLength(2);
    const list = await call<{ data: { id: string }[] }>("GET", "/v1/products?limit=500", { token: A.server.token });
    expect(list.body.data.map((p) => p.id)).not.toContain(tea);

    // Sent again, nothing changes and nothing more is recorded.
    const again = await call<{ data: { archived: number } }>("POST", "/v1/products/bulk-archive", { token: A.admin.token, body: { product_ids: [tea, cake] } });
    expect(again.status).toBe(200);
    expect(again.body.data.archived).toBe(0);
    expect(await audits()).toHaveLength(1);
  });

  it("refuses the whole call for one unknown or another merchant's product", async () => {
    const jam = await product(A, "Jam");
    const theirs = await product(B, "Toast");
    for (const other of [randomUUID(), theirs]) {
      const r = await call("POST", "/v1/products/bulk-archive", { token: A.admin.token, body: { product_ids: [jam, other] } });
      expect(r.status).toBe(404);
    }
    expect(await archived(jam)).toBe(false);
    expect((await call<{ data: { archived: boolean } }>("GET", `/v1/products/${theirs}`, { token: B.admin.token })).body.data.archived).toBe(false);
  });

  it("needs the role that archives one product", async () => {
    const pie = await product(A, "Pie");
    for (const token of [A.manager.token, A.server.token]) {
      expect((await call("POST", "/v1/products/bulk-archive", { token, body: { product_ids: [pie] } })).status).toBe(403);
      expect((await call("PATCH", `/v1/products/${pie}`, { token, body: { archived: true } })).status).toBe(403);
    }
    expect(await archived(pie)).toBe(false);
  });
});
