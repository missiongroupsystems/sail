import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { importInto } from "../src/services/importer.js";
import { withTransaction, type RequestTx } from "../src/db/client.js";
import type { ImportMapping, ImportReport } from "../src/db/schema/index.js";
import { freshDb, seedMerchant, type TestDb } from "./helpers.js";

/**
 * How the importer finds a stored record by its key: through the keys it read at the start, by id, so a large file does
 * not read the whole table for every row; and never by a key two stored records share once read in NFC.
 */

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => {
  await db.drop();
});

type Sql = RequestTx["sql"];
/** The SQL text of every query the import sends, through the transaction and each row's savepoint. */
function recording(sql: Sql, seen: string[]): Sql {
  return new Proxy(sql, {
    apply(target, self, args: unknown[]) {
      const strings = args[0] as TemplateStringsArray | undefined;
      if (Array.isArray(strings) && "raw" in strings) seen.push(strings.join("$"));
      return Reflect.apply(target as never, self, args);
    },
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (prop === "unsafe") return (q: string, ...rest: unknown[]) => (seen.push(q), (v as (...a: unknown[]) => unknown).call(target, q, ...rest));
      if (prop === "savepoint") return (fn: (sp: Sql) => Promise<unknown>) => (v as (f: unknown) => Promise<unknown>).call(target, (sp: Sql) => fn(recording(sp, seen)));
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
/**
 * Run an import in a transaction that is rolled back; returns its report, the queries it sent, the records it touched
 * and what `inside` read in the transaction after the import (before the rollback).
 */
async function run<T = undefined>(merchantId: string, mapping: ImportMapping, files: Record<string, string>, inside?: (sql: Sql) => Promise<T>) {
  const seen: string[] = [];
  const touched: { entity: string; id: string; created: boolean }[] = [];
  let report: ImportReport | undefined;
  let after: T | undefined;
  await withTransaction(async (t) => {
    report = await importInto({ ...t, sql: recording(t.sql, seen) }, merchantId, mapping, files, { dryRun: true, touched });
    if (inside) after = await inside(t.sql);
    throw new Error("rollback");
  }).catch((e: Error) => {
    if (e.message !== "rollback") throw e;
  });
  return { report: report!, seen, touched, after: after as T };
}
/** A query that compares a key column in NFC: it cannot use the unique index, so it reads the merchant's whole table. */
const scans = (seen: string[]) => seen.filter((q) => /\bwhere\b[\s\S]*normalize\(\s*(legacy_id|sku|btrim\(name\))/i.test(q));
const products = (columns: string[]): ImportMapping => ({ files: [{ name: "products.csv", entity: "products", columns: Object.fromEntries(columns.map((c) => [c, c])) }] });

describe("a large products file against as many stored products", () => {
  it("finds each row's product by its key without reading the table again for every row", async () => {
    const m = await seedMerchant(db.sql, "ManyProducts");
    const n = 3000;
    // A product matched on its SKU alone has its SKU as its legacy id (as an import gives it), so the row leaves it as stored.
    await db.sql`insert into products (merchant_id, name, sku, legacy_id, price) select ${m.merchantId}, 'Dish ' || i, 'S-' || i, case when i % 2 = 1 then 'S-' || i else 'L-' || i end, 100 from generate_series(1, ${n}) i`;
    const lines = Array.from({ length: n }, (_, k) => {
      const i = k + 1;
      // Half by SKU alone, half by legacy id (which a row giving both is matched on); every tenth one a new price.
      return i % 2 ? `,S-${i},Dish ${i},${i % 10 === 0 ? "2.00" : "1.00"}` : `L-${i},S-${i},Dish ${i},${i % 10 === 0 ? "2.00" : "1.00"}`;
    });
    const { report, seen, touched } = await run(m.merchantId, products(["legacy_id", "sku", "name", "price"]), { "products.csv": `legacy_id,sku,name,price\n${lines.join("\n")}\n` });
    expect(report.entities.products).toMatchObject({ creates: 0, updates: n / 10, unchanged: n - n / 10, rejected: [] });
    expect(report.renamed_products).toEqual([]);
    expect(scans(seen)).toEqual([]);
    // Each row updated its own product: the ones with a new price, found by id, and no other.
    const repriced = await db.sql<{ id: string }[]>`select id from products where merchant_id = ${m.merchantId} and substr(sku, 3)::int % 10 = 0`;
    expect(touched.filter((x) => x.entity === "products" && !x.created).map((x) => x.id).sort()).toEqual(repriced.map((p) => p.id).sort());
  }, 120_000);

  it("and new rows, rows with no key and references to products, other entities and layouts, likewise", async () => {
    const m = await seedMerchant(db.sql, "ManyOther");
    await db.sql`insert into products (merchant_id, name, sku, legacy_id, price) select ${m.merchantId}, 'Dish ' || i, 'S-' || i, 'L-' || i, 100 from generate_series(1, 200) i`;
    await db.sql`update brands set legacy_id = 'B-1' where merchant_id = ${m.merchantId}`;
    const mapping: ImportMapping = {
      options: { brand_legacy_id: "B-1" },
      files: [
        { name: "products.csv", entity: "products", columns: { sku: "sku", name: "name", price: "price" } },
        { name: "groups.csv", entity: "modifier_groups", columns: { legacy_id: "legacy_id", name: "name" } },
        { name: "options.csv", entity: "modifier_options", columns: { group_legacy_id: "group", product_sku: "sku" } },
        { name: "tenders.csv", entity: "tender_types", columns: { legacy_id: "legacy_id", name: "name" } },
        { name: "staff.csv", entity: "staff", columns: { legacy_id: "legacy_id", name: "name", role: "role", email: "email" } },
        { name: "layouts.csv", entity: "layouts", columns: { layout_legacy_id: "layout", product_sku: "sku", label: "label" } },
      ],
    };
    const files = {
      "products.csv": `sku,name,price\n${Array.from({ length: 200 }, (_, k) => `S-${k + 1},Dish ${k + 1},1.00`).join("\n")}\nNEW-1,New,1.00\n,No key,1.00\n`,
      "groups.csv": "legacy_id,name\nG-1,Sides\n",
      "options.csv": `group,sku\n${Array.from({ length: 50 }, (_, k) => `G-1,S-${k + 1}`).join("\n")}\n`,
      "tenders.csv": "legacy_id,name\nT-1,Voucher\n",
      "staff.csv": "legacy_id,name,role,email\nST-1,Ana,cashier,ana@example.com\n",
      "layouts.csv": `layout,sku,label\n${Array.from({ length: 20 }, (_, k) => `LAY-1,S-${k + 1},D${k + 1}`).join("\n")}\n`,
    };
    for (let pass = 0; pass < 2; pass++) {
      const { report, seen } = await run(m.merchantId, mapping, files);
      for (const e of Object.values(report.entities)) expect(e.rejected).toEqual([]);
      expect(scans(seen)).toEqual([]);
    }
  }, 120_000);
});

describe("keys two stored records share once read in NFC", () => {
  const CREME = "Crème";
  const CREME_D = CREME.normalize("NFD");

  it("refuse each row that uses them, naming both records, and never pick one", async () => {
    const m = await seedMerchant(db.sql, "Clash");
    // Stored before keys were read in NFC: the unique index is on the stored text, so both forms are there.
    const [a] = await db.sql<{ id: string }[]>`insert into report_categories (merchant_id, name, legacy_id) values (${m.merchantId}, 'Desserts', ${CREME}) returning id`;
    const [b] = await db.sql<{ id: string }[]>`insert into report_categories (merchant_id, name, legacy_id) values (${m.merchantId}, 'Pastries', ${CREME_D}) returning id`;
    const [p] = await db.sql<{ id: string }[]>`insert into products (merchant_id, name, sku, price) values (${m.merchantId}, 'Tart', ${`T-${CREME}`}, 100) returning id`;
    const [q] = await db.sql<{ id: string }[]>`insert into products (merchant_id, name, sku, price) values (${m.merchantId}, 'Tart B', ${`T-${CREME_D}`}, 100) returning id`;
    const mapping: ImportMapping = {
      files: [
        { name: "categories.csv", entity: "categories", columns: { legacy_id: "legacy_id", name: "name" } },
        { name: "products.csv", entity: "products", columns: { sku: "sku", name: "name", price: "price", category_legacy_id: "category" } },
      ],
    };
    // As text, so the test's connection and the import's read them alike.
    const stored = async (sql: Sql) => ({ categories: await sql`select row_to_json(c)::text as r from report_categories c where id in ${sql([a!.id, b!.id])} order by id`, products: await sql`select row_to_json(x)::text as r from products x where id in ${sql([p!.id, q!.id])} order by id` });
    const before = await withTransaction((t) => stored(t.sql));
    const { report, after } = await run(
      m.merchantId,
      mapping,
      {
        "categories.csv": `legacy_id,name\n${CREME_D},Desserts\nOther,Other\n`,
        "products.csv": `sku,name,price,category\nP-1,Flan,3.00,${CREME}\nT-${CREME},Tart,1.00,\nP-2,Plain,2.00,Other\n`,
      },
      stored,
    );
    // Neither record of a shared key was changed, read in the import's transaction.
    expect(after).toEqual(before);
    const category = `old system ID "${CREME}" names 2 stored categories whose old system IDs differ only in Unicode form: "Desserts" (id ${a!.id}) and "Pastries" (id ${b!.id}). Change the old system ID of all but one of them, then import again`;
    expect(report.entities.categories).toMatchObject({ creates: 1, updates: 0, unchanged: 0 });
    expect(report.entities.categories!.rejected.map((r) => [r.row, r.reason])).toEqual([[2, category]]);
    expect(report.entities.products).toMatchObject({ creates: 1, updates: 0, unchanged: 0 });
    expect(report.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [2, category],
      [3, `SKU "T-${CREME}" names 2 stored products whose SKUs differ only in Unicode form: "Tart" (id ${p!.id}) and "Tart B" (id ${q!.id}). Change the SKU of all but one of them, then import again`],
    ]);
  });
});

describe("a row refused after its write", () => {
  it("leaves no key behind: a later row naming its section is told the section is not found", async () => {
    const m = await seedMerchant(db.sql, "RolledBackSection");
    await db.sql`update brands set legacy_id = 'B-1' where merchant_id = ${m.merchantId}`;
    const mapping: ImportMapping = {
      options: { brand_legacy_id: "B-1" },
      files: [
        { name: "products.csv", entity: "products", columns: { sku: "sku", name: "name", price: "price" } },
        { name: "menus.csv", entity: "menus", columns: { legacy_id: "legacy_id", name: "name" } },
        { name: "sections.csv", entity: "menu_sections", columns: { legacy_id: "legacy_id", menu_legacy_id: "menu", parent_legacy_id: "parent", name: "name" } },
        { name: "items.csv", entity: "menu_items", columns: { section_legacy_id: "section", product_sku: "sku" } },
      ],
    };
    const { report } = await run(m.merchantId, mapping, {
      "products.csv": "sku,name,price\nP-1,Laksa,16.00\n",
      "menus.csv": "legacy_id,name\nM-1,Lunch\n",
      // S-3 is written, then refused for its nesting: S-4 under it and the item in it find no section.
      "sections.csv": "legacy_id,menu,parent,name\nS-1,M-1,,Mains\nS-2,M-1,S-1,Noodles\nS-3,M-1,S-2,Too deep\nS-4,M-1,S-3,Child\n",
      "items.csv": "section,sku\nS-3,P-1\nS-1,P-1\n",
    });
    expect(report.entities.menu_sections).toMatchObject({ creates: 2 });
    expect(report.entities.menu_sections!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [4, "A section can only sit under a top-level section"],
      [5, "parent section S-3 not found"],
    ]);
    expect(report.entities.menu_items).toMatchObject({ creates: 1 });
    expect(report.entities.menu_items!.rejected.map((r) => [r.row, r.reason])).toEqual([[2, "section S-3 not found"]]);
  });

  it("leaves no key behind: a later layout tile cannot name its product", async () => {
    const m = await seedMerchant(db.sql, "RolledBackProduct");
    await db.sql`update brands set legacy_id = 'B-1' where merchant_id = ${m.merchantId}`;
    // A refusal the database makes after the product row is written: its takeaway price.
    await db.sql.unsafe(`create function refuse_price() returns trigger language plpgsql as $$ begin if new.price = 777 then raise exception 'no such takeaway price' using errcode = 'SL400'; end if; return new; end $$`);
    await db.sql.unsafe(`create trigger refuse_price before insert on product_prices for each row execute function refuse_price()`);
    const mapping: ImportMapping = {
      options: { brand_legacy_id: "B-1" },
      files: [
        { name: "products.csv", entity: "products", columns: { sku: "sku", name: "name", price: "price", price_takeaway: "takeaway" } },
        { name: "layouts.csv", entity: "layouts", columns: { layout_legacy_id: "layout", product_sku: "sku", label: "label" } },
      ],
    };
    const { report, after } = await run(
      m.merchantId,
      mapping,
      { "products.csv": "sku,name,price,takeaway\nP-1,Laksa,16.00,\nP-2,Kopi,3.80,7.77\n", "layouts.csv": "layout,sku,label\nLAY-1,P-2,Kopi\nLAY-1,P-1,Laksa\n" },
      (sql) => sql<{ pages: unknown }[]>`select pages from pos_layouts where merchant_id = ${m.merchantId}`,
    );
    expect(report.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([[3, "no such takeaway price"]]);
    expect(report.entities.layouts!.rejected.map((r) => [r.row, r.reason])).toEqual([[2, "product P-2 not found"]]);
    const [laksa] = await db.sql<{ id: string }[]>`select id from products where merchant_id = ${m.merchantId}`;
    expect(laksa).toBeUndefined();
    // The layout holds the one product the import kept, with no id of a product rolled back.
    const ids = JSON.stringify(after).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
    expect(ids).toHaveLength(1);
  });
});

describe("a row matched on one key that gives another key a different record has in NFC", () => {
  const CREME = "Crème";
  const CREME_D = CREME.normalize("NFD");

  it("is refused, naming that record, and neither record is changed", async () => {
    const m = await seedMerchant(db.sql, "OtherKey");
    const [tart] = await db.sql<{ id: string }[]>`insert into products (merchant_id, name, sku, legacy_id, price) values (${m.merchantId}, 'Tart', 'S-A', 'L-1', 100) returning id`;
    // Stored before keys were read in NFC: decomposed.
    const [flan] = await db.sql<{ id: string }[]>`insert into products (merchant_id, name, sku, legacy_id, price) values (${m.merchantId}, 'Flan', ${`X-${CREME_D}`}, ${CREME_D}, 100) returning id`;
    const stored = (sql: Sql) => sql`select row_to_json(p)::text as r from products p where merchant_id = ${m.merchantId} order by id`;
    const before = await withTransaction((t) => stored(t.sql));
    const { report, after } = await run(
      m.merchantId,
      products(["sail_id", "legacy_id", "sku", "name", "price"]),
      // Matched on its legacy id, then on its Sail id: each gives a key Flan has in another Unicode form.
      { "products.csv": `sail_id,legacy_id,sku,name,price\n,L-1,X-${CREME},Tart,2.00\n${tart!.id},${CREME},S-A,Tart,2.00\n` },
      stored,
    );
    expect(report.entities.products).toMatchObject({ creates: 0, updates: 0, unchanged: 0 });
    expect(report.entities.products!.rejected.map((r) => [r.row, r.reason])).toEqual([
      [2, `SKU "X-${CREME}" belongs to another record, "Flan" (id ${flan!.id}): change it on one of them, then import again`],
      [3, `old system ID "${CREME}" belongs to another record, "Flan" (id ${flan!.id}): change it on one of them, then import again`],
    ]);
    expect(after).toEqual(before);
  });
});
