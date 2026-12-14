import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** Each search that matches text a person typed leaves accents and case out, both ways, and leaves other scripts as they are. */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { cafe: randomUUID(), creme: randomUUID(), pho: randomUUID(), bao: randomUUID(), plain: randomUUID(), sauce: randomUUID(), sides: randomUUID(), zoe: randomUUID(), jose: randomUUID(), wang: randomUUID(), emile: randomUUID(), anne: randomUUID(), greek: randomUUID(), crepe: randomUUID(), lodz: randomUUID() };
const orderIds = { renee: randomUUID(), nunez: randomUUID() };
type Listed = { data: { id: string }[] };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  const t = A.admin.token;
  const products: [string, string, string | null][] = [
    [ids.cafe, "Café latte", "CAFÉ-1"],
    [ids.creme, "Crème brûlée", null],
    [ids.pho, "Phở bò đặc biệt", null],
    [ids.bao, "叉烧包", null],
    [ids.plain, "Creme caramel", null],
    [ids.greek, "Μεσογειακή σαλάτα", null],
    [ids.crepe, "Crepe", null],
    [ids.lodz, "Łódź pierogi", null],
  ];
  for (const [id, name, sku] of products) expect((await call("POST", "/v1/products", { token: t, body: { id, name, sku, price: 500 } })).status).toBe(201);
  // Stored as a letter and its accent written apart (NFD), as some imports and keyboards send it.
  await db.sql`update products set name = ${"Crêpe Suzette".normalize("NFD")} where id = ${ids.crepe}`;
  expect((await call("POST", "/v1/modifier-groups", { token: t, body: { id: ids.sauce, name: "Salsa jalapeño", min_select: 0, max_select: 1, options: [{ product_id: ids.plain }] } })).status).toBe(201);
  expect((await call("POST", "/v1/modifier-groups", { token: t, body: { id: ids.sides, name: "Sides", min_select: 0, max_select: 1, options: [{ product_id: ids.plain }] } })).status).toBe(201);
  for (const [id, name] of [[ids.zoe, "Zoë Müller"], [ids.jose, "Jose Garcia"], [ids.wang, "王小明"], [ids.emile, "Émile Zola"], [ids.anne, "Anne Emery"]] as const) expect((await call("PUT", "/v1/customers", { token: t, body: { id, name } })).status).toBeLessThan(300);
  const menuId = randomUUID();
  expect((await call("POST", "/v1/menus", { token: t, body: { id: menuId, brand_id: A.brandId, name: "All day", sections: [{ name: "Mains", items: [{ product_id: ids.plain }] }] } })).status).toBe(201);
  expect((await call("POST", "/v1/channel-links", { token: t, body: { channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: menuId } })).status).toBe(201);
  for (const [id, customer_ref] of [[orderIds.renee, { name: "Renée Façon" }], [orderIds.nunez, { name: "Ana Nunez", mobile: "+65 9123 4567" }]] as const) {
    const o = await call("POST", "/v1/orders", { token: t, body: { order_id: id, order_type: "pickup", outlet_id: A.outletId, brand_id: A.brandId, customer_ref } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
  }
});
afterAll(async () => db.drop());

const list = async (path: string, q: string) => {
  const r = await call<Listed>("GET", `${path}${path.includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}`, { token: A.admin.token });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data.map((x) => x.id).sort();
};

describe("search ignores accents and case", () => {
  it("products.list: by name and SKU, typed with or without accents", async () => {
    const find = (q: string) => list("/v1/products", q);
    expect(await find("cafe")).toEqual([ids.cafe]);
    expect(await find("CAFE-1")).toEqual([ids.cafe]);
    expect(await find("creme brulee")).toEqual([ids.creme]);
    expect(await find("crème")).toEqual([ids.creme, ids.plain].sort());
    expect(await find("pho bo dac")).toEqual([ids.pho]);
    expect(await find("叉烧")).toEqual([ids.bao]);
    expect(await find("100%")).toEqual([]);
  });

  it("products.list: a name stored decomposed (NFD), Greek, and letters with no accent to drop", async () => {
    const find = (q: string) => list("/v1/products", q);
    expect(await find("crepe suz")).toEqual([ids.crepe]);
    expect(await find("CRÊPE")).toEqual([ids.crepe]);
    expect(await find("ΜΕΣ")).toEqual([ids.greek]);
    expect(await find("μεσογειακη")).toEqual([ids.greek]);
    expect(await find("lodz")).toEqual([ids.lodz]);
    expect(await find("ŁÓDŹ")).toEqual([ids.lodz]);
  });

  it("a query of only spaces or only accent marks is no query", async () => {
    for (const path of ["/v1/products", "/v1/modifier-groups", "/v1/customers", `/v1/outlets/${A.outletId}/orders`]) {
      const all = await list(path, "");
      expect(all.length, path).toBeGreaterThan(1);
      expect(await list(path, "   "), path).toEqual(all);
      expect(await list(path, "\u0301\u0308"), path).toEqual(all);
      expect(await list(path, " \u0301 "), path).toEqual(all);
    }
  });

  it("modifier_groups.list: by name", async () => {
    expect(await list("/v1/modifier-groups", "JALAPENO")).toEqual([ids.sauce]);
    expect(await list("/v1/modifier-groups", "sídes")).toEqual([ids.sides]);
  });

  it("customers.find: by name, and a name that starts with the typed text first", async () => {
    expect(await list("/v1/customers", "zoe muller")).toEqual([ids.zoe]);
    expect(await list("/v1/customers", "José")).toEqual([ids.jose]);
    expect(await list("/v1/customers", "小明")).toEqual([ids.wang]);
    const r = await call<Listed>("GET", "/v1/customers?q=em", { token: A.admin.token });
    expect(r.body.data.map((c) => c.id)).toEqual([ids.emile, ids.anne]);
  });

  it("orders.list: by the customer's name", async () => {
    const path = `/v1/outlets/${A.outletId}/orders`;
    expect(await list(path, "renee facon")).toEqual([orderIds.renee]);
    expect(await list(path, "Núñez")).toEqual([orderIds.nunez]);
  });

  it("orders.list: by the customer's name and mobile as shown, never by the keys they are stored under", async () => {
    const path = `/v1/outlets/${A.outletId}/orders`;
    expect(await list(path, "name")).toEqual([]);
    expect(await list(path, "mobile")).toEqual([]);
    expect(await list(path, "Ana")).toEqual([orderIds.nunez]);
    expect(await list(path, "+65 9123")).toEqual([orderIds.nunez]);
  });
});
