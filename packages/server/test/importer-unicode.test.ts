import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { importInto, runQueuedImports } from "../src/services/importer.js";
import { withTransaction } from "../src/db/client.js";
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

type Report = { entities: Record<string, { creates: number; updates: number; unchanged: number; rejected: { row: number; reason: string }[] }>; warnings: string[]; renamed_products?: { file?: string; row: number; product_id?: string; old_name: string; new_name: string }[] };
type Job = { id: string; status: string; error: string | null; error_code: string | null; refused_renames: Report["renamed_products"] | null; report: Report | null };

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
    expect(dry.warnings).toEqual(["products.csv: 3 rows have no SKU, old system ID or Sail ID, so each creates a new product with a made-up SKU"]);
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
      { row: 2, reason: '2 rows without a SKU, old system ID or Sail ID are named "Laksa": give each a SKU', data: { sku: "", name: "Laksa", price: "16.00" } },
      { row: 4, reason: '2 rows without a SKU, old system ID or Sail ID are named "laksa": give each a SKU', data: { sku: "", name: "laksa", price: "15.00" } },
    ]);
  });
});

describe("a dry run lists rows that would rename a product", () => {
  it("names the old and new name of every product an update renames", async () => {
    const m = await seedMerchant(db.sql, "Renames");
    // Made by hand: the register numbers them 0001 and 0002.
    const tea = await createProduct(m, { name: "Iced lemon tea", price: 400 });
    await createProduct(m, { name: "Kopi", price: 380 });
    // An old file whose SKUs are the same numbers.
    const csv = "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\n0002,Kopi,3.90\nNEW-1,Teh,3.20\n";
    const report = await importProducts(m, csv);
    expect(report.entities.products).toMatchObject({ creates: 1, updates: 2 });
    expect(report.renamed_products).toEqual([{ file: "products.csv", row: 2, product_id: tea.id, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
  });

  it("names the file of each rename, so two products files in one import are told apart", async () => {
    const m = await seedMerchant(db.sql, "RenamesTwoFiles");
    const tea = await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const kopi = await createProduct(m, { name: "Kopi", price: 380 });
    const job = await runFiles(m, [
      { name: "a.csv", entity: "products", csv: "sku,name,price\n0001,Teh,4.00\n" },
      { name: "b.csv", entity: "products", csv: "sku,name,price\n0002,Kopi O,3.80\n" },
    ]);
    expect(job.report!.renamed_products).toEqual([
      { file: "a.csv", row: 2, product_id: tea.id, old_name: "Iced lemon tea", new_name: "Teh" },
      { file: "b.csv", row: 2, product_id: kopi.id, old_name: "Kopi", new_name: "Kopi O" },
    ]);
    const refused = await applyJob(m, job.id);
    expect(refused.error).toContain('a.csv row 2: "Iced lemon tea" → "Teh"; b.csv row 2: "Kopi" → "Kopi O"');
  });

  it("compares names trimmed and in NFC on both sides: a stored trailing space or another Unicode form is not a rename", async () => {
    const m = await seedMerchant(db.sql, "RenameSpace");
    await createProduct(m, { name: "Laksa", price: 1600 });
    await createProduct(m, { name: "Crème", price: 900 });
    // As older data stored them.
    await db.sql`update products set name = 'Laksa ' where merchant_id = ${m.merchantId} and sku = '0001'`;
    await db.sql`update products set name = ${"Crème".normalize("NFD")} where merchant_id = ${m.merchantId} and sku = '0002'`;
    const report = await importProducts(m, "sku,name,price\n0001,Laksa,16.00\n0002,Crème,9.00\n");
    expect(report.renamed_products).toEqual([]);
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

type FileMap = { name: string; entity: string; columns: Record<string, string> };
const columnsOf = (csv: string) => Object.fromEntries(parseCsv(csv).headers.map((h) => [h, h]));
/** Queue and run an import of several files; returns the finished job, whatever its status. */
async function runFiles(m: SeededMerchant, files: { name: string; entity: string; csv: string }[], body: { dry_run?: boolean; confirm_renames?: boolean } = {}) {
  const mapping: { files: FileMap[] } = { files: files.map((f) => ({ name: f.name, entity: f.entity, columns: columnsOf(f.csv) })) };
  const r = await call<{ data: Job }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping, files: Object.fromEntries(files.map((f) => [f.name, f.csv])), dry_run: body.dry_run ?? true, ...(body.confirm_renames != null ? { confirm_renames: body.confirm_renames } : {}) } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await runQueuedImports();
  return (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: m.admin.token })).body.data;
}
/** Apply a finished dry run through imports.apply; returns the apply job once it has run. */
async function applyJob(m: SeededMerchant, dryRunId: string, body: Record<string, unknown> = {}) {
  const r = await call<{ data: Job }>("POST", `/v1/imports/${dryRunId}/apply`, { token: m.admin.token, body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await runQueuedImports();
  return (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: m.admin.token })).body.data;
}

const CREME = "Crème"; // composed
const CREME_D = CREME.normalize("NFD"); // the same name, decomposed (as macOS writes it)
const ZOE = "Zoë-1";
const ZOE_D = ZOE.normalize("NFD");

describe("keys made from names match in any Unicode form", () => {
  it("a file imported before names were read in NFC, imported again in either form, duplicates nothing and keeps the stored keys", async () => {
    const m = await seedMerchant(db.sql, "NfcReimport");
    const categories = (name: string) => ({ name: "categories.csv", entity: "categories", csv: `name\n${name}\n` });
    const products = (lid: string, cat: string) => ({ name: "products.csv", entity: "products", csv: `legacy_id,name,price,category_legacy_id\n${lid}-1,Crème brûlée,9.00,${cat}\n` });
    expect((await runFiles(m, [categories(CREME), products(CREME, CREME)], { dry_run: false })).status).toBe("applied");
    // As an import before names were read in NFC stored them: the keys exactly as the file had them.
    await db.sql`update report_categories set legacy_id = ${CREME_D}, name = ${CREME_D} where merchant_id = ${m.merchantId}`;
    await db.sql`update products set legacy_id = ${`${CREME_D}-1`} where merchant_id = ${m.merchantId}`;
    for (const form of [CREME_D, CREME]) {
      const job = await runFiles(m, [categories(form), products(form, form)], { dry_run: false });
      expect(job.status, job.error ?? "").toBe("applied");
      expect(job.report!.entities.categories).toMatchObject({ creates: 0, rejected: [] });
      expect(job.report!.entities.products).toMatchObject({ creates: 0, rejected: [] });
    }
    const cats = await db.sql<{ id: string; legacy_id: string }[]>`select id, legacy_id from report_categories where merchant_id = ${m.merchantId}`;
    expect(cats).toHaveLength(1);
    expect(cats[0]!.legacy_id).toBe(CREME_D);
    const prods = await db.sql<{ legacy_id: string; category_id: string }[]>`select legacy_id, category_id from products where merchant_id = ${m.merchantId}`;
    expect(prods).toEqual([{ legacy_id: `${CREME_D}-1`, category_id: cats[0]!.id }]);
  });

  it("within one import, a reference in another form finds the key a row just made", async () => {
    const m = await seedMerchant(db.sql, "NfcRefs");
    const job = await runFiles(
      m,
      [
        { name: "categories.csv", entity: "categories", csv: `name,parent_legacy_id\n${CREME},\nTarts,${CREME_D}\n` },
        { name: "products.csv", entity: "products", csv: `sku,name,price,category_legacy_id\nP-1,Crème brûlée,9.00,${CREME_D}\n` },
      ],
      { dry_run: false },
    );
    expect(job.status, job.error ?? "").toBe("applied");
    expect(job.report!.entities.categories).toMatchObject({ creates: 2, rejected: [] });
    expect(job.report!.entities.products).toMatchObject({ creates: 1, rejected: [] });
    const [p] = await db.sql<{ category: string }[]>`select c.name as category from products p join report_categories c on c.id = p.category_id where p.merchant_id = ${m.merchantId}`;
    expect(p!.category).toBe(CREME);
    const [sub] = await db.sql<{ parent: string }[]>`select p.name as parent from report_categories c join report_categories p on p.id = c.parent_id where c.merchant_id = ${m.merchantId} and c.name = 'Tarts'`;
    expect(sub!.parent).toBe(CREME);
  });

  it("customers: a stored decomposed legacy_id matches either form, and two forms in one file are one customer", async () => {
    const m = await seedMerchant(db.sql, "NfcCustomers");
    const file = (lid: string) => ({ name: "customers.csv", entity: "customers", csv: `legacy_id,name\n${lid},Zoë\n` });
    expect((await runFiles(m, [file(ZOE)], { dry_run: false })).status).toBe("applied");
    await db.sql`update customers set legacy_id = ${ZOE_D} where merchant_id = ${m.merchantId}`;
    for (const form of [ZOE, ZOE_D]) {
      const job = await runFiles(m, [file(form)], { dry_run: false });
      expect(job.report!.entities.customers).toMatchObject({ creates: 0, updates: 0, unchanged: 1, rejected: [] });
    }
    expect((await db.sql<{ legacy_id: string }[]>`select legacy_id from customers where merchant_id = ${m.merchantId}`).map((c) => c.legacy_id)).toEqual([ZOE_D]);

    const fresh = await seedMerchant(db.sql, "NfcCustomersOneFile");
    const job = await runFiles(fresh, [{ name: "customers.csv", entity: "customers", csv: `legacy_id,name\n${ZOE},Zoë\n${ZOE_D},Zoë B\n` }], { dry_run: false });
    expect(job.report!.entities.customers).toMatchObject({ creates: 1, updates: 1, rejected: [] });
    expect(await db.sql`select 1 from customers where merchant_id = ${fresh.merchantId}`).toHaveLength(1);
  });
});

describe("an apply that renames a product", () => {
  const renaming = { name: "products.csv", entity: "products", csv: "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\nNEW-1,Teh,3.20\n" };

  it("is refused whole, with the renames listed, unless confirm_renames is true", async () => {
    const m = await seedMerchant(db.sql, "ConfirmRenames");
    const tea = await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const dry = await runFiles(m, [renaming]);
    expect(dry.report!.renamed_products).toEqual([{ file: "products.csv", row: 2, product_id: tea.id, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
    expect(dry.error_code).toBeNull();

    const refused = await applyJob(m, dry.id);
    expect(refused.status).toBe("failed");
    // A client tells this refusal by its code, not by the words of its message.
    expect(refused.error_code).toBe("renames_not_confirmed");
    expect(refused.report).not.toHaveProperty("error_code");
    // The renames come as data too, beside the message and not in the report.
    expect(refused.refused_renames).toEqual(dry.report!.renamed_products);
    expect(refused.report).not.toHaveProperty("refused_renames");
    expect(dry.refused_renames).toBeNull();
    expect(refused.error).toContain('products.csv row 2: "Iced lemon tea" → "Beef noodle 牛肉麵"');
    expect(refused.error).toMatch(/^Nothing was applied: the import would rename a product and the renames were not confirmed/);
    expect(refused.report!.renamed_products).toEqual(dry.report!.renamed_products);
    expect(await skus(m)).toEqual({ "Iced lemon tea": "0001" });

    const applied = await applyJob(m, dry.id, { confirm_renames: true });
    expect(applied.status, applied.error ?? "").toBe("applied");
    expect(await skus(m)).toEqual({ "Beef noodle 牛肉麵": "0001", Teh: "NEW-1" });
  });

  it("is refused when the rename appears only on the live data, after a dry run that had none", async () => {
    const m = await seedMerchant(db.sql, "RenameLater");
    const dry = await runFiles(m, [renaming]);
    expect(dry.report!.renamed_products).toEqual([]);
    // Made by hand after the dry run: the register numbers it 0001.
    await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const refused = await applyJob(m, dry.id);
    expect(refused.status).toBe("failed");
    expect(await skus(m)).toEqual({ "Iced lemon tea": "0001" });
  });

  it("with the tick, is refused and rolled back when it would rename a product the dry run did not list", async () => {
    const m = await seedMerchant(db.sql, "RenameUnlisted");
    const tea = await createProduct(m, { name: "Iced lemon tea", price: 400 });
    await createProduct(m, { name: "Kopi", price: 380 });
    const file = { name: "products.csv", entity: "products", csv: "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\n0002,Kopi,3.90\nNEW-1,Teh,3.20\n" };
    const dry = await runFiles(m, [file]);
    expect(dry.report!.renamed_products).toEqual([{ file: "products.csv", row: 2, product_id: tea.id, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
    // Renamed by hand after the dry run: the file now renames it back, which the Admin never saw.
    await db.sql`update products set name = 'Kopi O' where merchant_id = ${m.merchantId} and sku = '0002'`;
    const refused = await applyJob(m, dry.id, { confirm_renames: true });
    expect(refused.status).toBe("failed");
    expect(refused.error).toMatch(/^Nothing was applied: the import would rename a product the dry run did not list/);
    expect(refused.error_code).toBe("renames_not_confirmed");
    expect(refused.error).toContain('products.csv row 3: "Kopi O" → "Kopi"');
    expect(refused.error).not.toContain("Iced lemon tea");
    // Only the rename that refused it, not the one the dry run listed.
    expect(refused.refused_renames).toMatchObject([{ file: "products.csv", row: 3, old_name: "Kopi O", new_name: "Kopi" }]);
    expect(await skus(m)).toEqual({ "Iced lemon tea": "0001", "Kopi O": "0002" });
    const prices = await db.sql<{ price: number }[]>`select price from products where merchant_id = ${m.merchantId} and sku = '0002'`;
    expect(prices[0]!.price).toBe(380);
  });

  it("with the tick, is refused when the SKU moved to another product with the same name since the dry run", async () => {
    const m = await seedMerchant(db.sql, "RenameMovedSku");
    const tea = await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const other = await createProduct(m, { name: "Iced lemon tea", price: 450 });
    const dry = await runFiles(m, [renaming]);
    expect(dry.report!.renamed_products).toEqual([{ file: "products.csv", row: 2, product_id: tea.id, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
    // The same row, the same names, but now another product: not the rename the Admin saw.
    await db.sql`update products set sku = '0009' where id = ${tea.id}`;
    await db.sql`update products set sku = '0001' where id = ${other.id}`;
    const refused = await applyJob(m, dry.id, { confirm_renames: true });
    expect(refused.status).toBe("failed");
    expect(refused.error).toMatch(/^Nothing was applied: the import would rename a product the dry run did not list/);
    expect(await db.sql`select name from products where merchant_id = ${m.merchantId} and name <> 'Iced lemon tea'`).toEqual([]);
  });

  it("with the tick, applies a dry run stored before renames named their file and product", async () => {
    const m = await seedMerchant(db.sql, "RenameOldDryRun");
    await createProduct(m, { name: "Iced lemon tea", price: 400 });
    const dry = await runFiles(m, [renaming]);
    // As a dry run stored before this change has them: no file and no product.
    await db.sql`update import_jobs set report = jsonb_set(report, '{renamed_products}', (select jsonb_agg(r - 'file' - 'product_id') from jsonb_array_elements(report->'renamed_products') r)) where id = ${dry.id}`;
    const stored = await db.sql<{ report: Report }[]>`select report from import_jobs where id = ${dry.id}`;
    expect(stored[0]!.report.renamed_products).toEqual([{ row: 2, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }]);
    const applied = await applyJob(m, dry.id, { confirm_renames: true });
    expect(applied.status, applied.error ?? "").toBe("applied");
    expect(await skus(m)).toEqual({ "Beef noodle 牛肉麵": "0001", Teh: "NEW-1" });
  });

  it("a SKU given twice in one file under two names is not a rename of the product its first row creates", async () => {
    const m = await seedMerchant(db.sql, "SkuTwice");
    const file = { name: "products.csv", entity: "products", csv: "sku,name,price\nS-1,Laksa,16.00\nS-1,Laksa special,18.00\n" };
    const dry = await runFiles(m, [file]);
    expect(dry.report!.renamed_products).toEqual([]);
    const applied = await applyJob(m, dry.id);
    expect(applied.status, applied.error ?? "").toBe("applied");
    expect(await skus(m)).toEqual({ "Laksa special": "S-1" });
  });
});

describe("a product row with no key named as a live product", () => {
  it("is refused with the product's SKU to add, so running a key-less file again creates nothing", async () => {
    const m = await seedMerchant(db.sql, "KeylessAgain");
    const csv = "name,price\nLaksa,16.00\nCrème brûlée,9.00\n";
    await importProducts(m, csv, false);
    expect(await skus(m)).toEqual({ Laksa: "0001", "Crème brûlée": "0002" });
    // The same file again, the name in another Unicode form and with spaces around it.
    const again = await importProducts(m, `name,price\nLaksa,16.00\n  ${"Crème brûlée".normalize("NFD")} ,9.00\nKopi,3.80\n`);
    expect(again.entities.products!.creates).toBe(1);
    expect(again.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [2, 'a product named "Laksa" is already there: add its SKU 0001 to this row to update it'],
      [3, 'a product named "Crème brûlée" is already there: add its SKU 0002 to this row to update it'],
    ]);
    // The warning counts only the row that creates.
    expect(again.warnings).toEqual(["products.csv: 1 row has no SKU, old system ID or Sail ID, so it creates a new product with a made-up SKU"]);
  });

  it("matches the live name in any case, as rows in the file match each other", async () => {
    const m = await seedMerchant(db.sql, "KeylessCase");
    await importProducts(m, "name,price\nLaksa,16.00\nCrème brûlée,9.00\n", false);
    const again = await importProducts(m, "name,price\nLAKSA,16.00\ncrème BRÛLÉE,9.00\n");
    expect(again.entities.products!.creates).toBe(0);
    expect(again.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [2, 'a product named "LAKSA" is already there: add its SKU 0001 to this row to update it'],
      [3, 'a product named "crème BRÛLÉE" is already there: add its SKU 0002 to this row to update it'],
    ]);
  });
});

describe("made-up SKUs", () => {
  it("a dry run does not hold the SKU lock; an apply does", async () => {
    const m = await seedMerchant(db.sql, "SkuLock");
    const mapping = { files: [{ name: "products.csv", entity: "products" as const, columns: { name: "name", price: "price" } }] };
    const free = () => db.sql<{ ok: boolean }[]>`select pg_try_advisory_xact_lock(hashtextextended(${`products.sku:${m.merchantId}`}, 0)) as ok`.then((r) => r[0]!.ok);
    for (const dryRun of [true, false]) {
      const seen = await withTransaction(async (t) => {
        const report = await importInto(t, m.merchantId, mapping, { "products.csv": "name,price\nLaksa,16.00\n" }, { dryRun });
        expect(report.entities.products).toMatchObject({ creates: 1, rejected: [] });
        const ok = await free();
        throw Object.assign(new Error("rollback"), { ok });
      }).catch((e: { ok?: boolean }) => e.ok);
      expect(seen, dryRun ? "dry run" : "apply").toBe(dryRun);
    }
  });

  it("a number made up for one products file is never a SKU another products file gives", async () => {
    const m = await seedMerchant(db.sql, "TwoFiles");
    const job = await runFiles(
      m,
      [
        { name: "a.csv", entity: "products", csv: "name,price\nLaksa,16.00\n" },
        { name: "b.csv", entity: "products", csv: "sku,name,price\n0001,Kopi,3.80\n" },
      ],
      { dry_run: false },
    );
    expect(job.status, job.error ?? "").toBe("applied");
    expect(await skus(m)).toEqual({ Laksa: "0002", Kopi: "0001" });
  });
});

describe("a file with replacement characters", () => {
  it("is refused on upload, naming the character and the first rows that have it", async () => {
    const m = await seedMerchant(db.sql, "Fffd");
    const csv = `name,price\nCr\uFFFDme,9.00\nLaksa,16.00\n${Array.from({ length: 6 }, (_, i) => `Caf\uFFFD ${i},3.00`).join("\n")}\n`;
    const r = await call<{ message: string; remedy?: string }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping: { files: [{ name: "products.csv", entity: "products", columns: { name: "name", price: "price" } }] }, files: { "products.csv": csv }, dry_run: true } });
    expect(r.status).toBe(400);
    const body = JSON.stringify(r.body);
    expect(body).toContain("products.csv has the unreadable character \uFFFD (U+FFFD) in rows 2, 4, 5, 6, 7 and 2 more.");
    expect(body).not.toContain("is not UTF-8");
  });

  it("in a cell beyond the header's columns, names the line it is on", async () => {
    const m = await seedMerchant(db.sql, "FffdExtra");
    const csv = "name,price\nLaksa,16.00\nKopi,3.80,Cr\uFFFDme\n";
    const r = await call<{ message: string }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping: { files: [{ name: "products.csv", entity: "products", columns: { name: "name", price: "price" } }] }, files: { "products.csv": csv }, dry_run: true } });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("products.csv has the unreadable character \uFFFD (U+FFFD) in line 3.");
  });
});
