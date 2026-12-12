import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { parseCsv } from "../src/services/csv.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** A product's allergens: codes from the shared list, kept on create and update, and read by the menu and the export. */

let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => {
  await db.drop();
});

type Product = { id: string; allergens: string[] };

const create = (body: Record<string, unknown>) => call<{ data: Product; code?: string }>("POST", "/v1/products", { token: A.admin.token, body: { price: 900, ...body } });

describe("product allergens", () => {
  it("a new product has none", async () => {
    const r = await create({ name: "Plain rice" });
    expect(r.status).toBe(201);
    expect(r.body.data.allergens).toEqual([]);
  });

  it("refuses a code that is not on the list, on create and update", async () => {
    const bad = await create({ name: "Mystery", allergens: ["milk", "nuts"] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation");
    const ok = await create({ name: "Kaya toast" });
    const patch = await call<{ code: string }>("PATCH", `/v1/products/${ok.body.data.id}`, { token: A.admin.token, body: { allergens: ["Milk"] } });
    expect(patch.status).toBe(400);
    expect(patch.body.code).toBe("validation");
    const read = await call<{ data: Product }>("GET", `/v1/products/${ok.body.data.id}`, { token: A.admin.token });
    expect(read.body.data.allergens).toEqual([]);
  });

  it("keeps each code once, in the list's order, through create, update and read", async () => {
    const r = await create({ name: "Egg tart", allergens: ["milk", "eggs", "gluten", "milk"] });
    expect(r.status).toBe(201);
    expect(r.body.data.allergens).toEqual(["gluten", "eggs", "milk"]);
    const id = r.body.data.id;
    const upd = await call<{ data: Product }>("PATCH", `/v1/products/${id}`, { token: A.admin.token, body: { allergens: ["sesame", "tree_nuts"] } });
    expect(upd.status).toBe(200);
    expect(upd.body.data.allergens).toEqual(["tree_nuts", "sesame"]);
    // A change that leaves allergens out keeps them.
    await call("PATCH", `/v1/products/${id}`, { token: A.admin.token, body: { name: "Egg tarts" } });
    const read = await call<{ data: Product }>("GET", `/v1/products/${id}`, { token: A.server.token });
    expect(read.body.data.allergens).toEqual(["tree_nuts", "sesame"]);
    const cleared = await call<{ data: Product }>("PATCH", `/v1/products/${id}`, { token: A.admin.token, body: { allergens: [] } });
    expect(cleared.body.data.allergens).toEqual([]);
  });

  it("the product.updated event carries the stored list, sorted and once each", async () => {
    const id = (await create({ name: "Laksa" })).body.data.id;
    const upd = await call<{ data: Product }>("PATCH", `/v1/products/${id}`, { token: A.admin.token, body: { allergens: ["milk", "crustaceans", "milk"] } });
    expect(upd.status).toBe(200);
    const events = await db.sql<{ payload: { allergens?: string[] } }[]>`select payload from events where aggregate_id = ${id} and type = 'product.updated' order by seq`;
    expect(events.map((e) => e.payload.allergens)).toEqual([["crustaceans", "milk"]]);
  });

  it("refuses more codes than the list has", async () => {
    const r = await create({ name: "Everything", allergens: [...Array(15)].map(() => "milk") });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("validation");
  });

  it("the compiled menu the POS and guest app read lists each product's allergens", async () => {
    const satay = (await create({ name: "Satay", allergens: ["peanuts", "soy"] })).body.data.id;
    const rice = (await create({ name: "Rice" })).body.data.id;
    const menu = await call<{ data: { id: string } }>("POST", "/v1/menus", { token: A.admin.token, body: { brand_id: A.brandId, name: "All day", sections: [{ name: "Mains", items: [{ product_id: satay }, { product_id: rice }] }] } });
    expect(menu.status).toBe(201);
    const link = await call<{ data: { id: string } }>("POST", "/v1/channel-links", { token: A.admin.token, body: { channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: menu.body.data.id } });
    expect(link.status).toBe(201);
    const m = await call<{ data: { products: Record<string, { allergens: string[] }> } }>("GET", `/v1/channel-links/${link.body.data.id}/menu`, { token: A.server.token });
    expect(m.status).toBe(200);
    expect(m.body.data.products[satay]!.allergens).toEqual(["peanuts", "soy"]);
    expect(m.body.data.products[rice]!.allergens).toEqual([]);
  });

  it("the products CSV export has an allergens column", async () => {
    await create({ name: "Prawn mee", sku: "PM-1", allergens: ["crustaceans", "gluten"] });
    const r = await call<string>("GET", "/v1/exports/products.csv", { token: A.manager.token });
    expect(r.status).toBe(200);
    const { headers, rows } = parseCsv(r.body);
    expect(headers).toContain("allergens");
    expect(rows.find((x) => x.sku === "PM-1")!.allergens).toBe("gluten;crustaceans");
    expect(rows.find((x) => x.name === "Plain rice")!.allergens).toBe("");
  });
});
