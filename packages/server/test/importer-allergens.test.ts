import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { runQueuedImports } from "../src/services/importer.js";
import { parseCsv } from "../src/services/csv.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * The products CSV's `allergens` column: codes or names from the shared list, read as tags are; a value not in the list
 * refuses its row; a file without the column leaves allergens as stored; and the export comes back unchanged.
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

type Report = { entities: Record<string, { creates: number; updates: number; unchanged: number; rejected: { row: number; reason: string }[] }>; warnings: string[] };
type Job = { id: string; status: string; error: string | null; report: Report | null };

async function importProducts(m: SeededMerchant, csv: string, dryRun = true) {
  const columns = Object.fromEntries(parseCsv(csv).headers.map((h) => [h, h]));
  const r = await call<{ data: Job }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping: { files: [{ name: "products.csv", entity: "products", columns }] }, files: { "products.csv": csv }, dry_run: dryRun } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await runQueuedImports();
  const job = (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: m.admin.token })).body.data;
  expect(job.status, job.error ?? "").toBe(dryRun ? "dry_run_complete" : "applied");
  return job.report!;
}
async function createProduct(m: SeededMerchant, body: Record<string, unknown>) {
  const r = await call<{ data: { id: string } }>("POST", "/v1/products", { token: m.admin.token, body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id;
}
const allergens = async (m: SeededMerchant) => Object.fromEntries((await db.sql<{ sku: string; allergens: string[] }[]>`select sku, allergens from products where merchant_id = ${m.merchantId}`).map((p) => [p.sku, p.allergens]));

describe("products CSV import: allergens", () => {
  it("reads codes and names in any case, with spaces, separated by ; or |, once each in the list's order", async () => {
    const m = await seedMerchant(db.sql, "Parse");
    const csv = 'sku,name,price,allergens\nA,Satay,8.00,peanuts;soy\nB,Egg tart,4.00," Milk | EGGS ;gluten;milk "\nC,Laksa,16.00,Tree nuts|crustaceans\nD,Rice,2.00,\nE,Tea,3.00,;\n';
    const dry = await importProducts(m, csv);
    expect(dry.entities.products).toMatchObject({ creates: 5, rejected: [] });
    expect(await allergens(m)).toEqual({});
    await importProducts(m, csv, false);
    expect(await allergens(m)).toEqual({ A: ["peanuts", "soy"], B: ["gluten", "eggs", "milk"], C: ["crustaceans", "tree_nuts"], D: [], E: [] });
    // The same file again changes nothing.
    expect((await importProducts(m, csv)).entities.products).toMatchObject({ creates: 0, updates: 0, unchanged: 5 });
  });

  it("refuses a row with a value not in the list, naming it, and applies nothing of that row", async () => {
    const m = await seedMerchant(db.sql, "Unknown");
    await importProducts(m, "sku,name,price,allergens\nA,Satay,8.00,peanuts\n", false);
    const csv = "sku,name,price,allergens\nA,Satay,9.00,peanuts;nuts\nB,Mystery,5.00,Milk;shellfish;oats\nC,Kopi,3.80,milk\n";
    const report = await importProducts(m, csv);
    expect(report.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [2, expect.stringMatching(/^allergens "nuts" is not an allergen: use gluten, /)],
      [3, expect.stringMatching(/^allergens "shellfish", "oats" are not allergens: use gluten, /)],
    ]);
    expect(report.entities.products).toMatchObject({ creates: 1, updates: 0 });
    await importProducts(m, csv, false);
    const [satay] = await db.sql<{ price: number; allergens: string[] }[]>`select price, allergens from products where merchant_id = ${m.merchantId} and sku = 'A'`;
    expect(satay).toEqual({ price: 800, allergens: ["peanuts"] });
    expect(await allergens(m)).toEqual({ A: ["peanuts"], C: ["milk"] });
  });

  it("a file without the column leaves allergens as stored; a mapped column replaces them, and a blank cell clears them", async () => {
    const m = await seedMerchant(db.sql, "Replace");
    await importProducts(m, "sku,name,price,allergens\nA,Satay,8.00,peanuts;soy\nB,Egg tart,4.00,eggs;milk\n", false);

    const unmapped = await importProducts(m, "sku,name,price\nA,Satay,8.50\nB,Egg tart,4.00\n", false);
    expect(unmapped.entities.products).toMatchObject({ updates: 1, unchanged: 1 });
    expect(await allergens(m)).toEqual({ A: ["peanuts", "soy"], B: ["eggs", "milk"] });

    const csv = "sku,name,price,allergens\nA,Satay,8.50,sesame\nB,Egg tart,4.00,\n";
    const dry = await importProducts(m, csv);
    expect(dry.entities.products).toMatchObject({ updates: 2, unchanged: 0, rejected: [] });
    expect(await allergens(m)).toEqual({ A: ["peanuts", "soy"], B: ["eggs", "milk"] });
    await importProducts(m, csv, false);
    expect(await allergens(m)).toEqual({ A: ["sesame"], B: [] });
    expect((await importProducts(m, csv)).entities.products).toMatchObject({ updates: 0, unchanged: 2 });
  });

  it("an export imports back unchanged, and an edited allergens cell is an update", async () => {
    const m = await seedMerchant(db.sql, "RoundTrip");
    await createProduct(m, { name: "Prawn mee", sku: "PM", price: 1200, tags: ["kitchen"], allergens: ["crustaceans", "gluten", "soy"] });
    await createProduct(m, { name: "Kopi", price: 380, allergens: ["milk"] });
    await createProduct(m, { name: "Rice", sku: "R", price: 200 });
    const text = (await call<string>("GET", "/v1/exports/products.csv", { token: m.admin.token })).body;
    expect(parseCsv(text).headers).toContain("allergens");

    const back = await importProducts(m, text, false);
    expect(back.entities.products).toMatchObject({ creates: 0, updates: 0, unchanged: 3, rejected: [] });
    expect(await allergens(m)).toMatchObject({ PM: ["gluten", "crustaceans", "soy"], R: [] });

    const edited = text.replace("gluten;crustaceans;soy", "Gluten|Crustaceans");
    expect(edited).not.toBe(text);
    expect((await importProducts(m, edited, false)).entities.products).toMatchObject({ updates: 1, unchanged: 2 });
    expect((await allergens(m)).PM).toEqual(["gluten", "crustaceans"]);
  });

  it("never touches another business's products", async () => {
    const a = await seedMerchant(db.sql, "Own");
    const b = await seedMerchant(db.sql, "Other");
    const theirs = await createProduct(b, { name: "Satay", sku: "S-1", price: 800, allergens: ["peanuts"] });
    // The same SKU in this business is its own product; another business's Sail id names nothing here.
    const report = await importProducts(a, `sail_id,sku,name,price,allergens\n,S-1,Satay,8.00,milk\n${theirs},,Stolen,1.00,\n`, false);
    expect(report.entities.products!.creates).toBe(1);
    expect(report.entities.products!.rejected.map((r) => r.reason)).toEqual([`Sail ID ${theirs} is not a product of this business: give the row a SKU or old system ID`]);
    expect(await allergens(a)).toEqual({ "S-1": ["milk"] });
    expect(await allergens(b)).toEqual({ "S-1": ["peanuts"] });
  });
});
