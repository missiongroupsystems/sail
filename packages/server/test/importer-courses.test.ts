import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { runQueuedImports } from "../src/services/importer.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * The products file's `course` column sets a product's default course: a course name (any case) or its number. A blank
 * cell is no course; a file without the column keeps what is stored. A course the merchant does not have refuses the row.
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

type Entities = Record<string, { creates: number; updates: number; unchanged: number; rejected: { reason: string }[] }>;
type Job = { id: string; status: string; error: string | null; report: { entities: Entities; warnings: string[] } | null };

const withCourse = { name: "items.csv", entity: "products", columns: { sku: "SKU", name: "Name", price: "Price", course: "Course" } };
const without = { name: "items.csv", entity: "products", columns: { sku: "SKU", name: "Name", price: "Price" } };

async function run(m: SeededMerchant, file: typeof without, csv: string, dryRun = false) {
  const r = await call<{ data: Job }>("POST", "/v1/imports", { token: m.admin.token, body: { mapping: { files: [file] }, files: { "items.csv": csv }, dry_run: dryRun } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await runQueuedImports();
  const j = (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: m.admin.token })).body.data;
  expect(j.status, j.error ?? "").toBe(dryRun ? "dry_run_complete" : "applied");
  return j.report!.entities.products!;
}
const defaults = async (m: SeededMerchant) =>
  Object.fromEntries((await db.sql<{ sku: string; default_course_no: number | null }[]>`select sku, default_course_no from products where merchant_id = ${m.merchantId} and sku like 'C%' order by sku`).map((r) => [r.sku, r.default_course_no]));
async function setNames(m: SeededMerchant, names: string[]) {
  const r = await call("PATCH", "/v1/merchant/settings", { token: m.admin.token, body: { course_names: names } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

describe("the products file's course column", () => {
  it("reads a course name in any case or its number; a blank cell is no course", async () => {
    const M = await seedMerchant(db.sql, "Courses import");
    await setNames(M, ["Starters", "Mains", "Desserts"]);
    const created = await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,starters\nC2,Hake,26.00, Mains \nC3,Tart,8.00,3\nC4,Bread,3.00,\n");
    expect(created).toMatchObject({ creates: 4, rejected: [] });
    expect(await defaults(M)).toEqual({ C1: 1, C2: 2, C3: 3, C4: null });

    // The same file again changes nothing.
    expect(await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,Starters\nC2,Hake,26.00,Mains\nC3,Tart,8.00,Desserts\nC4,Bread,3.00,\n")).toMatchObject({ unchanged: 4, updates: 0 });
    // A blank cell clears it; a file without the column keeps it.
    expect(await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,\n")).toMatchObject({ updates: 1 });
    expect(await run(M, without, "SKU,Name,Price\nC2,Hake,27.00\n")).toMatchObject({ updates: 1 });
    expect(await defaults(M)).toEqual({ C1: null, C2: 2, C3: 3, C4: null });
  });

  it("refuses a course the merchant does not have, and any course while courses are off", async () => {
    const M = await seedMerchant(db.sql, "Courses import refused");
    await setNames(M, ["Starters", "Mains"]);
    const r = await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,Desserts\nC2,Hake,26.00,3\nC3,Tart,8.00,Mains\n");
    expect(r.creates).toBe(1);
    expect(r.rejected.map((x) => x.reason)).toEqual([expect.stringContaining('course "Desserts" is not one of the courses: Starters, Mains'), expect.stringContaining('course "3" is not one of the courses: Starters, Mains')]);

    const Off = await seedMerchant(db.sql, "Courses import off");
    const off = await run(Off, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,Starters\nC2,Bread,3.00,\n");
    expect(off.creates).toBe(1);
    expect(off.rejected.map((x) => x.reason)).toEqual([expect.stringContaining('course "Starters": courses are off, so add course names in Settings > Merchant first')]);
    expect(await defaults(Off)).toEqual({ C2: null });
  });

  it("a dry run reads the course column as the import would, and writes nothing", async () => {
    const M = await seedMerchant(db.sql, "Courses import dry run");
    await setNames(M, ["Starters", "Mains"]);
    await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,Starters\n");
    const preview = await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,mains\nC2,Hake,26.00,2\nC3,Tart,8.00,Desserts\n", true);
    expect(preview).toMatchObject({ creates: 1, updates: 1 });
    expect(preview.rejected.map((x) => x.reason)).toEqual([expect.stringContaining('course "Desserts" is not one of the courses: Starters, Mains')]);
    expect(await defaults(M)).toEqual({ C1: 1 });
  });

  it("a blank cell in a mapped course column clears a stored default, with courses on and with courses off", async () => {
    const M = await seedMerchant(db.sql, "Courses import clear");
    await setNames(M, ["Starters", "Mains"]);
    await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,Mains\nC2,Hake,26.00,Mains\nC3,Tart,8.00,Mains\n");
    expect(await run(M, withCourse, "SKU,Name,Price,Course\nC1,Soup,5.00,\n")).toMatchObject({ updates: 1, rejected: [] });
    expect(await defaults(M)).toEqual({ C1: null, C2: 2, C3: 2 });

    // Courses off: the stored defaults stay until cleared, a blank cell still clears one, and a file without the column
    // keeps what is stored.
    await setNames(M, []);
    expect(await run(M, withCourse, "SKU,Name,Price,Course\nC2,Hake,26.00,\n")).toMatchObject({ updates: 1, rejected: [] });
    expect(await run(M, without, "SKU,Name,Price\nC3,Tart,9.00\n")).toMatchObject({ updates: 1, rejected: [] });
    expect(await defaults(M)).toEqual({ C1: null, C2: null, C3: 2 });
  });
});
