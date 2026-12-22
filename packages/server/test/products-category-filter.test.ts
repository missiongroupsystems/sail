import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** GET /v1/products?category_id: a parent category stands for itself and its sub-categories; several are a union. */
let db: TestDb;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const cat = { food: randomUUID(), mains: randomUUID(), sides: randomUUID(), old: randomUUID(), drinks: randomUUID(), other: randomUUID() };
type Page = { data: { name: string; kind: string }[]; next_cursor: string | null; total: number };

const list = async (query: string, m: SeededMerchant = A) => {
  const r = await call<Page>("GET", `/v1/products?${query}`, { token: m.admin.token });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const names = (p: Page) => p.data.map((x) => x.name);

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Beta");
  const t = A.admin.token;
  const categories: [string, string, string | null][] = [
    [cat.food, "Food", null],
    [cat.mains, "Mains", cat.food],
    [cat.sides, "Sides", cat.food],
    [cat.old, "Old specials", cat.food],
    [cat.drinks, "Drinks", null],
  ];
  for (const [id, name, parent_id] of categories) expect((await call("POST", "/v1/categories", { token: t, body: { id, name, parent_id } })).status).toBe(201);
  expect((await call("POST", "/v1/categories", { token: B.admin.token, body: { id: cat.other, name: "Food" } })).status).toBe(201);
  const products: [string, string, ("product" | "component")?][] = [
    ["Food platter", cat.food],
    ["Beef rendang", cat.mains],
    ["Chicken curry", cat.mains],
    ["Curry sauce", cat.mains, "component"],
    ["Fries", cat.sides],
    ["Coleslaw", cat.sides],
    ["Retired special", cat.old],
    ["Iced tea", cat.drinks],
  ];
  for (const [name, category_id, kind] of products) expect((await call("POST", "/v1/products", { token: t, body: { name, price: 500, category_id, ...(kind ? { kind } : {}) } })).status).toBe(201);
  expect((await call("POST", "/v1/products", { token: B.admin.token, body: { name: "Other food", price: 500, category_id: cat.other } })).status).toBe(201);
  // An archived sub-category's products still belong to the parent.
  await db.sql`update report_categories set archived_at = now() where id = ${cat.old}`;
});
afterAll(async () => {
  await db.drop();
});

describe("products.list by category", () => {
  it("a parent lists its own products and every sub-category's, archived sub-categories included", async () => {
    const p = await list(`category_id=${cat.food}`);
    expect(names(p)).toEqual(["Beef rendang", "Chicken curry", "Coleslaw", "Curry sauce", "Food platter", "Fries", "Retired special"]);
    expect(p.total).toBe(7);
  });

  it("a sub-category lists only its own products", async () => {
    expect(names(await list(`category_id=${cat.sides}`))).toEqual(["Coleslaw", "Fries"]);
  });

  it("several categories list the union once, a parent with its own child counting each product once", async () => {
    const p = await list(`category_id=${cat.sides},${cat.drinks}`);
    expect(names(p)).toEqual(["Coleslaw", "Fries", "Iced tea"]);
    const overlap = await list(`category_id=${cat.food},${cat.mains},${cat.drinks}`);
    expect(names(overlap)).toEqual(["Beef rendang", "Chicken curry", "Coleslaw", "Curry sauce", "Food platter", "Fries", "Iced tea", "Retired special"]);
    expect(overlap.total).toBe(8);
  });

  it("pages through a filtered list with the right total on every page", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const p: Page = await list(`category_id=${cat.food},${cat.drinks}&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(p.total).toBe(8);
      seen.push(...names(p));
      cursor = p.next_cursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(["Beef rendang", "Chicken curry", "Coleslaw", "Curry sauce", "Food platter", "Fries", "Iced tea", "Retired special"]);
  });

  it("another merchant's category, or an unknown id, matches nothing", async () => {
    const p = await list(`category_id=${cat.other}`);
    expect(p.data).toEqual([]);
    expect(p.total).toBe(0);
    expect((await list(`category_id=${randomUUID()}`)).total).toBe(0);
    // Merchant B sees only its own product under its own category, never A's sub-categories.
    expect(names(await list(`category_id=${cat.other},${cat.food}`, B))).toEqual(["Other food"]);
  });

  it("combines with q and kind", async () => {
    expect(names(await list(`category_id=${cat.food}&q=curry`))).toEqual(["Chicken curry", "Curry sauce"]);
    expect(names(await list(`category_id=${cat.food}&q=curry&kind=component`))).toEqual(["Curry sauce"]);
    expect(names(await list(`category_id=${cat.drinks},${cat.sides}&kind=product&q=e`))).toEqual(["Coleslaw", "Fries", "Iced tea"]);
  });

  it("refuses an id that is not a uuid, as before", async () => {
    expect((await call("GET", `/v1/products?category_id=${cat.food},nope`, { token: A.admin.token })).status).toBe(400);
    expect((await call("GET", `/v1/products?category_id=nope`, { token: A.admin.token })).status).toBe(400);
  });
});
