import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** A product created without a SKU gets the next free number; a typed one is kept. */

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

const create = async (m: SeededMerchant, body: Record<string, unknown>) => {
  const r = await call<{ data: { sku: string | null } }>("POST", "/v1/products", { token: m.admin.token, body: { price: 100, ...body } });
  expect(r.status).toBe(201);
  return r.body.data.sku;
};

describe("products.create without a SKU", () => {
  it("gets one, and the next continues the sequence", async () => {
    expect(await create(A, { name: "Tea" })).toBe("0001");
    expect(await create(A, { name: "Coffee", sku: null })).toBe("0002");
    expect(await create(A, { name: "Juice", sku: "  " })).toBe("0003");
  });

  it("continues after the highest all-numeric SKU, past four digits, ignoring SKUs with letters", async () => {
    expect(await create(A, { name: "Cake", sku: "0099" })).toBe("0099");
    expect(await create(A, { name: "Pie", sku: "ABC-5000" })).toBe("ABC-5000");
    expect(await create(A, { name: "Bun" })).toBe("0100");
    await create(A, { name: "Big", sku: "123456" });
    expect(await create(A, { name: "Bigger" })).toBe("123457");
  });

  it("keeps a typed SKU as typed", async () => {
    expect(await create(A, { name: "Soup", sku: "S-1" })).toBe("S-1");
  });

  it("counts per merchant", async () => {
    expect(await create(B, { name: "Tea" })).toBe("0001");
  });

  it("gives parallel creates different numbers, and both succeed", async () => {
    const skus = await Promise.all(Array.from({ length: 6 }, (_, i) => create(B, { name: `Parallel ${i}` })));
    expect(new Set(skus).size).toBe(6);
    expect([...skus].sort()).toEqual(["0002", "0003", "0004", "0005", "0006", "0007"]);
  });
});
