import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * Migration 0062 (courses, the register and the kitchen in one) under load. Each ALTER takes an ACCESS EXCLUSIVE lock
 * that is held until the set commits. While it waits for a busy table it must not already hold `merchant_settings`,
 * which almost every request reads: so the tables go busiest first (order_lines, kitchen_ticket_lines, products,
 * menu_sections) and `merchant_settings` last, a wait gives up after 2 seconds, and no table is rewritten.
 */

let db: TestDb;
const file = readFileSync(join(import.meta.dirname, "..", "drizzle", "0062_courses.sql"), "utf8");
const statements = file
  .split("--> statement-breakpoint")
  .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
  .filter(Boolean);
const ORDER = ["order_lines", "kitchen_ticket_lines", "products", "menu_sections", "merchant_settings"];
const COLUMNS = ["course_no", "course_name", "default_course_no", "course_names"];
const added = async () => (await db.sql<{ t: string }[]>`select table_name || '.' || column_name as t from information_schema.columns where table_schema = 'public' and column_name in ${db.sql(COLUMNS)} order by 1`).map((r) => r.t);
const filenodes = async () => Object.fromEntries((await db.sql<{ t: string; f: string }[]>`select relname as t, pg_relation_filenode(oid)::text as f from pg_class where relname in ${db.sql(ORDER)}`).map((r) => [r.t, r.f]));
const run = (sql: postgres.Sql) =>
  sql.begin(async (t) => {
    for (const s of statements) await t.unsafe(s);
  });

beforeAll(async () => {
  db = await freshDb();
  // Back to the database as it was before 0062: the six columns (and their checks) gone.
  await db.sql.unsafe(`alter table order_lines drop column course_no; alter table kitchen_ticket_lines drop column course_no, drop column course_name; alter table products drop column default_course_no; alter table menu_sections drop column default_course_no; alter table merchant_settings drop column course_names`);
});

afterAll(async () => {
  await db?.drop();
});

describe("migration 0062", () => {
  it("is the only courses migration: 0063 is folded into it", () => {
    const journal = JSON.parse(readFileSync(join(import.meta.dirname, "..", "drizzle", "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.filter((e) => e.tag.includes("course")).map((e) => e.tag)).toEqual(["0062_courses"]);
    expect(journal.entries.findIndex((e) => e.tag === "0062_courses")).toBe(62);
  });

  it("sets a 2 second lock timeout first, then alters the tables busiest first and merchant_settings last", () => {
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '2s';");
    const altered = statements.slice(1).map((s) => /^ALTER TABLE "(\w+)"/.exec(s)?.[1]);
    expect(altered).not.toContain(undefined);
    // The order each table is first locked in, and no table is touched again after the next one is.
    expect([...new Set(altered)]).toEqual(ORDER);
    const runs = altered.filter((t, i) => t !== altered[i - 1]);
    expect(runs).toEqual(ORDER);
  });

  it("adds no column with a default but the constant empty list, and every check is NOT VALID (scans nothing)", () => {
    for (const s of statements.filter((x) => /ADD CONSTRAINT/.test(x))) expect(s).toMatch(/NOT VALID;?$/);
    for (const s of statements.filter((x) => /ADD COLUMN/.test(x) && !/course_names/.test(x))) expect(s).not.toMatch(/ DEFAULT /);
    expect(statements.find((x) => /course_names/.test(x) && /ADD COLUMN/.test(x))).toMatch(/DEFAULT '\{\}' NOT NULL/);
  });

  for (const [table, mode] of [
    ["order_lines", "access share"],
    ["kitchen_ticket_lines", "row exclusive"],
  ] as const) {
    it(`waiting for a busy ${table}, holds no lock on merchant_settings and gives up after about 2 seconds`, async () => {
      const busy = postgres(db.url, { max: 1, onnotice: () => {} });
      const migrator = postgres(db.url, { max: 1, onnotice: () => {} });
      const reader = postgres(db.url, { max: 1, onnotice: () => {} });
      try {
        // A long request holds the table (any lock conflicts with ACCESS EXCLUSIVE).
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let locked!: () => void;
        const isLocked = new Promise<void>((r) => (locked = r));
        const request = busy.begin(async (t) => {
          await t.unsafe(`lock table ${table} in ${mode} mode`);
          locked();
          await held;
        });
        await isLocked;
        const started = Date.now();
        const migration = run(migrator).then(
          () => ({ code: "committed", ms: Date.now() - started }),
          (e: { code?: string }) => ({ code: e.code, ms: Date.now() - started }),
        );
        await new Promise((r) => setTimeout(r, 400));
        // Meanwhile every request still reads the merchant's settings without waiting.
        const read = await reader
          .begin(async (t) => {
            await t`set local lock_timeout = '200ms'`;
            return (await t`select count(*)::int as n from merchant_settings`)[0]!.n as number;
          })
          .then(
            () => "read",
            (e: { code?: string }) => e.code,
          );
        const result = await migration;
        release();
        await request;
        expect(read).toBe("read");
        expect(result.code).toBe("55P03");
        expect(result.ms).toBeGreaterThanOrEqual(1800);
        expect(result.ms).toBeLessThan(3500);
        // It rolled back: nothing was added.
        expect(await added()).toEqual([]);
      } finally {
        await Promise.all([busy.end({ timeout: 2 }), migrator.end({ timeout: 2 }), reader.end({ timeout: 2 })]);
      }
    });
  }

  it("runs on a quiet database without rewriting a table, and the checks hold for new rows only", async () => {
    const before = await filenodes();
    await run(db.sql);
    expect(await added()).toEqual(["kitchen_ticket_lines.course_name", "kitchen_ticket_lines.course_no", "menu_sections.default_course_no", "merchant_settings.course_names", "order_lines.course_no", "products.default_course_no"]);
    expect(await filenodes()).toEqual(before);
    const checks = await db.sql<{ conname: string; convalidated: boolean }[]>`select conname, convalidated from pg_constraint where conname like '%course%' order by conname`;
    expect(checks).toEqual([
      { conname: "kitchen_ticket_lines_course_named", convalidated: false },
      { conname: "kitchen_ticket_lines_course_no_range", convalidated: false },
      { conname: "menu_sections_default_course_no_range", convalidated: false },
      { conname: "merchant_settings_course_names_max", convalidated: false },
      { conname: "order_lines_course_no_range", convalidated: false },
      { conname: "products_default_course_no_range", convalidated: false },
    ]);
  });
});
