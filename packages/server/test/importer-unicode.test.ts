import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { runQueuedImports } from "../src/services/importer.js";
import { parseCsv } from "../src/services/csv.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * The products CSV with names beyond ASCII, product rows with no key, and rows that would rename a product: the export
 * carries a byte-order mark, a key-less row creates a product with a made-up SKU, and a dry run lists every rename.
 */

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
});
afterAll(async () => {
  await db.drop();
});

type Report = { entities: Record<string, { creates: number; updates: number; unchanged: number; rejected: { row: number; reason: string }[] }>; warnings: string[]; renamed_products?: { row: number; old_name: string; new_name: string }[] };
type Job = { id: string; status: string; error: string | null; report: Report | null };

async function importProducts(m: SeededMerchant, csv: string, dryRun = true, columns?: Record<string, string>) {
  const cols = columns ?? Object.fromEntries(parseCsv(csv).headers.map((h) => [h, h]));
  const r = await call<{ data: Job }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping: { files: [{ name: "products.csv", entity: "products", columns: cols }] }, files: { "products.csv": csv }, dry_run: dryRun } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await runQueuedImports();
  const job = (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: m.admin.token })).body.data;
  expect(job.status, job.error ?? "").toBe(dryRun ? "dry_run_complete" : "applied");
  return job.report!;
}
async function createProduct(m: SeededMerchant, body: Record<string, unknown>) {
  const r = await call<{ data: { id: string; sku: string | null } }>("POST", "/v1/products", { token: m.admin.token, body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
}
const skus = async (m: SeededMerchant) => Object.fromEntries((await db.sql<{ name: string; sku: string }[]>`select name, sku from products where merchant_id = ${m.merchantId}`).map((p) => [p.name, p.sku]));

describe("products CSV export", () => {
  it("starts with a UTF-8 byte-order mark and round-trips accented and Chinese names unchanged", async () => {
    const m = await seedMerchant(db.sql, "Export");
    for (const name of ["Crème brûlée", "Phở bò", "牛肉麵"]) await createProduct(m, { name, price: 900 });
    const res = await app.request("/v1/exports/products.csv", { headers: { authorization: `Bearer ${m.admin.token}` } });
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    // The file as a spreadsheet hands it back: the mark and all.
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith("﻿sail_id,")).toBe(true);
    const { rows } = parseCsv(text);
    expect(rows.map((r) => r.name).sort()).toEqual(["Crème brûlée", "Phở bò", "牛肉麵"].sort());

    const report = await importProducts(m, text, false);
    expect(report.entities.products).toMatchObject({ creates: 0, updates: 0, unchanged: rows.length, rejected: [] });
    expect(report.renamed_products).toEqual([]);
    const names = (await db.sql<{ name: string }[]>`select name from products where merchant_id = ${m.merchantId} order by name`).map((p) => p.name);
    expect(names).toEqual(["Crème brûlée", "Phở bò", "牛肉麵"].sort());
  });
});

describe("product names", () => {
  it("are stored in NFC, so a decomposed accent in a file matches the composed one", async () => {
    const m = await seedMerchant(db.sql, "Nfc");
    const decomposed = "Crème brûlée";
    await importProducts(m, `sku,name,price\nCB-1,${decomposed},9.00\n`, false);
    const [p] = await db.sql<{ name: string }[]>`select name from products where merchant_id = ${m.merchantId} and sku = 'CB-1'`;
    expect(p!.name).toBe("Crème brûlée");
    expect(p!.name).toBe(decomposed.normalize("NFC"));
    // The same file again is unchanged, not a rename.
    const again = await importProducts(m, `sku,name,price\nCB-1,${decomposed},9.00\n`);
    expect(again.entities.products).toMatchObject({ unchanged: 1, updates: 0 });
    expect(again.renamed_products).toEqual([]);
  });
});

describe("product rows with no sku, legacy_id or sail_id", () => {
  it("create products with SKUs numbered after the merchant's, skipping a number the file gives", async () => {
    const m = await seedMerchant(db.sql, "Keyless");
    const first = await createProduct(m, { name: "Made by hand", price: 500 });
    expect(first.sku).toBe("0001");
    const csv = "sku,name,price\n,Laksa,16.00\n0003,Kopi,3.80\n,Teh,3.20\n,Crème brûlée,9.00\n";
    const dry = await importProducts(m, csv);
    expect(dry.entities.products).toMatchObject({ creates: 4, updates: 0, rejected: [] });
    expect(dry.warnings).toEqual(["products.csv: 3 rows have no sku, legacy_id or sail_id, so each creates a new product with a made-up SKU, on every run"]);
    expect(await skus(m)).toEqual({ "Made by hand": "0001" });

    await importProducts(m, csv, false);
    expect(await skus(m)).toEqual({ "Made by hand": "0001", Laksa: "0002", Kopi: "0003", Teh: "0004", "Crème brûlée": "0005" });
    // The register's own numbering carries on after them.
    expect((await createProduct(m, { name: "Next", price: 100 })).sku).toBe("0006");
  });

  it("a file mapping only name and price imports", async () => {
    const m = await seedMerchant(db.sql, "NamePrice");
    const report = await importProducts(m, "Item,Cost\nNasi lemak,8.50\n牛肉麵,12.00\n", false, { name: "Item", price: "Cost" });
    expect(report.entities.products).toMatchObject({ creates: 2, rejected: [] });
    expect(await skus(m)).toEqual({ "Nasi lemak": "0001", "牛肉麵": "0002" });
  });

  it("refuses rows that share a name, since nothing tells them apart", async () => {
    const m = await seedMerchant(db.sql, "Twins");
    const report = await importProducts(m, "sku,name,price\n,Laksa,16.00\nLAK-2,Laksa,17.00\n,laksa,15.00\n,Kopi,3.80\n");
    expect(report.entities.products!.creates).toBe(2);
    expect(report.entities.products!.rejected).toEqual([
      { row: 2, reason: '2 rows without a sku, legacy_id or sail_id are named "Laksa": give each a sku', data: { sku: "", name: "Laksa", price: "16.00" } },
      { row: 4, reason: '2 rows without a sku, legacy_id or sail_id are named "laksa": give each a sku', data: { sku: "", name: "laksa", price: "15.00" } },
    ]);
  });
});

describe("a dry run lists rows that would rename a product", () => {
  it("names the old and new name of every product an update renames", async () => {
    const m = await seedMerchant(db.sql, "Renames");
    // Made by hand: the register numbers them 0001 and 0002.
    await createProduct(m, { name: "Iced lemon tea", price: 400 });
    await createProduct(m, { name: "Kopi", price: 380 });
    // An old file whose SKUs are the same numbers.
    const csv = "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\n0002,Kopi,3.90\nNEW-1,Teh,3.20\n";
    const report = await importProducts(m, csv);
    expect(report.entities.products).toMatchObject({ creates: 1, updates: 2 });
    expect(report.renamed_products).toEqual([{ row: 2, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
  });

  it("leaves out a row the database refuses", async () => {
    const m = await seedMerchant(db.sql, "RenameRefused");
    await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const report = await importProducts(m, "sku,name,price,tax_class\n0001,Something else,4.00,Nope\n");
    expect(report.entities.products!.rejected).toHaveLength(1);
    expect(report.renamed_products).toEqual([]);
  });
});

describe("products list cursor", () => {
  it("pages through names that hold a |", async () => {
    const m = await seedMerchant(db.sql, "Pipes");
    const names = ["A|B", "A|B|C", "Plain", "Z|"];
    for (const name of names) await createProduct(m, { name, price: 100 });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const r: { status: number; body: { data: { name: string }[]; next_cursor: string | null } } = await call("GET", `/v1/products?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token: m.admin.token });
      expect(r.status).toBe(200);
      seen.push(...r.body.data.map((p) => p.name));
      cursor = r.body.next_cursor;
      if (!cursor) break;
    }
    const all = (await db.sql<{ name: string }[]>`select name from products where merchant_id = ${m.merchantId} and archived_at is null`).map((p) => p.name);
    expect(seen).toHaveLength(all.length);
    expect(new Set(seen)).toEqual(new Set(all));
    for (const n of names) expect(seen).toContain(n);
  });

  it("refuses a cursor it did not give with a 400", async () => {
    const m = await seedMerchant(db.sql, "BadCursor");
    const r = await call("GET", "/v1/products?cursor=not-a-cursor", { token: m.admin.token });
    expect(r.status).toBe(400);
  });
});
