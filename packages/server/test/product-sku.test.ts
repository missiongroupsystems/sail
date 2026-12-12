import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { runQueuedImports } from "../src/services/importer.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** A product created without a SKU gets the next free number; a typed one is kept. */

let C: SeededMerchant;

let db: TestDb;
let app: App;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  // Enough transactions at once for the parallel creates below to really run in parallel.
  db = await freshDb({ TX_MAX: "30", QUEUE_MAX: "64", DB_POOL_MAX: "40" });
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
  C = await seedMerchant(db.sql, "Charlie");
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

  it("gives 25 parallel creates 25 numbers, and every one succeeds", async () => {
    const skus = await Promise.all(Array.from({ length: 25 }, (_, i) => create(C, { name: `Rush ${i}` })));
    expect([...skus].sort()).toEqual(Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(4, "0")));
  });

  it("is not steered by a barcode used as a SKU: numbers longer than 6 digits are left out, 8-digit ones too", async () => {
    const D = await seedMerchant(db.sql, "Delta");
    expect(await create(D, { name: "Water", sku: "4006381333931" })).toBe("4006381333931");
    expect(await create(D, { name: "Tea" })).toBe("0001");
    await create(D, { name: "Crate", sku: "12345678" });
    expect(await create(D, { name: "Coffee" })).toBe("0002");
  });

  it("past 999999 asks for a typed SKU instead of making up a number it would not count", async () => {
    const D = await seedMerchant(db.sql, "Golf");
    await create(D, { name: "Last", sku: "999999" });
    const r = await call<{ code: string; remedy: string; details: { field: string } }>("POST", "/v1/products", { token: D.admin.token, body: { price: 100, name: "Tea" } });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "state_conflict", remedy: "Type a SKU for this product.", details: { field: "sku" } });
    expect(await create(D, { name: "Tea", sku: "T-1" })).toBe("T-1");
  });

  it("a taken SKU it did not make up is still refused with 409", async () => {
    const D = await seedMerchant(db.sql, "Echo");
    await create(D, { name: "Tea", sku: "0001" });
    const r = await call<{ code: string }>("POST", "/v1/products", { token: D.admin.token, body: { price: 100, name: "Coffee", sku: "0001" } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("state_conflict");
  });
});

describe("a CSV import after a made-up SKU", () => {
  // Documents today's behaviour, not a decision: a row with a SKU and no legacy id is matched by SKU (services/importer.ts).
  // It renames the product, so the import says so with confirm_renames.
  it("a row with the same SKU and another name updates the hand-made product instead of adding one", async () => {
    const M = await seedMerchant(db.sql, "Foxtrot");
    const made = await call<{ data: { id: string; sku: string } }>("POST", "/v1/products", { token: M.admin.token, body: { price: 100, name: "Tea" } });
    expect(made.body.data.sku).toBe("0001");
    const files = [{ name: "products.csv", entity: "products", columns: { sku: "SKU", name: "Name", price: "Price" } }];
    const q = await call<{ data: { id: string } }>("POST", "/v1/imports", { token: M.admin.token, body: { mapping: { files }, files: { "products.csv": "SKU,Name,Price\n0001,Green tea,2.50\n" }, dry_run: false, confirm_renames: true } });
    expect(q.status, JSON.stringify(q.body)).toBe(201);
    await runQueuedImports();
    const job = (await call<{ data: { status: string; error: string | null; report: { entities: Record<string, { creates: number; updates: number }> } } }>("GET", `/v1/imports/${q.body.data.id}`, { token: M.admin.token })).body.data;
    expect(job.status, job.error ?? "").toBe("applied");
    expect(job.report.entities.products).toMatchObject({ creates: 0, updates: 1 });
    const rows = await db.sql<{ id: string; name: string; sku: string; price: number }[]>`select id, name, sku, price from products where merchant_id = ${M.merchantId}`;
    expect(rows).toEqual([{ id: made.body.data.id, name: "Green tea", sku: "0001", price: 250 }]);
  });
});
