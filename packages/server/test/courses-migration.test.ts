import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * Migration 0062 under load. Each ALTER takes an ACCESS EXCLUSIVE lock that is held until the set commits. While it waits
 * for a busy table it must not already hold `merchant_settings`, which almost every request reads: so the busiest table
 * goes first, `merchant_settings` last, and a wait gives up after 2 seconds.
 */

let db: TestDb;
const file = readFileSync(join(import.meta.dirname, "..", "drizzle", "0062_courses.sql"), "utf8");
const statements = file
  .split("--> statement-breakpoint")
  .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
  .filter(Boolean);

beforeAll(async () => {
  db = await freshDb();
  // Back to the database as it was before 0062: the four columns (and their checks) gone.
  await db.sql.unsafe(`alter table order_lines drop column course_no; alter table products drop column default_course_no; alter table menu_sections drop column default_course_no; alter table merchant_settings drop column course_names`);
});

afterAll(async () => {
  await db?.drop();
});

describe("migration 0062", () => {
  it("adds the columns to order_lines, products, menu_sections and merchant_settings, in that order", () => {
    const tables = statements.filter((s) => /ADD COLUMN/.test(s)).map((s) => /ALTER TABLE "(\w+)"/.exec(s)![1]);
    expect(tables).toEqual(["order_lines", "products", "menu_sections", "merchant_settings"]);
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '2s';");
  });

  it("waiting for a busy order_lines, holds no lock on merchant_settings and gives up after about 2 seconds", async () => {
    const busy = postgres(db.url, { max: 1, onnotice: () => {} });
    const migrator = postgres(db.url, { max: 1, onnotice: () => {} });
    const reader = postgres(db.url, { max: 1, onnotice: () => {} });
    try {
      // A long request holds order_lines (any lock conflicts with ACCESS EXCLUSIVE).
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const request = busy.begin(async (t) => {
        await t`lock table order_lines in access share mode`;
        locked();
        await held;
      });
      await isLocked;
      const started = Date.now();
      const migration = migrator
        .begin(async (t) => {
          for (const s of statements) await t.unsafe(s);
        })
        .then(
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
      const cols = await db.sql`select table_name from information_schema.columns where column_name in ('course_no', 'default_course_no', 'course_names') and table_name <> 'kitchen_ticket_lines'`;
      expect(cols).toEqual([]);
    } finally {
      await Promise.all([busy.end({ timeout: 2 }), migrator.end({ timeout: 2 }), reader.end({ timeout: 2 })]);
    }
  });

  it("runs on a quiet database", async () => {
    await db.sql.begin(async (t) => {
      for (const s of statements) await t.unsafe(s);
    });
    const cols = await db.sql<{ table_name: string }[]>`select table_name from information_schema.columns where column_name in ('course_no', 'default_course_no', 'course_names') and table_name <> 'kitchen_ticket_lines' order by table_name`;
    expect(cols.map((c) => c.table_name)).toEqual(["menu_sections", "merchant_settings", "order_lines", "products"]);
  });
});
