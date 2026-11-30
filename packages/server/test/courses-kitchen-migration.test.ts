import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * Migration 0063 under load. It alters kitchen_ticket_lines only, which every fire inserts into: its ACCESS EXCLUSIVE
 * lock is held until the set commits, so a wait behind a busy fire gives up after 2 seconds and rolls back, and the
 * columns are added without rewriting the table.
 */

let db: TestDb;
const file = readFileSync(join(import.meta.dirname, "..", "drizzle", "0063_courses_kitchen.sql"), "utf8");
const statements = file
  .split("--> statement-breakpoint")
  .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
  .filter(Boolean);
const added = () => db.sql<{ column_name: string }[]>`select column_name from information_schema.columns where table_name = 'kitchen_ticket_lines' and column_name in ('course_no', 'course_name') order by column_name`;

beforeAll(async () => {
  db = await freshDb();
  // Back to the database as it was before 0063.
  await db.sql.unsafe(`alter table kitchen_ticket_lines drop column course_no, drop column course_name`);
});

afterAll(async () => {
  await db?.drop();
});

describe("migration 0063", () => {
  it("sets a 2 second lock timeout first and alters only kitchen_ticket_lines, with checks that scan nothing", () => {
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '2s';");
    const tables = new Set(statements.filter((s) => /^ALTER TABLE/.test(s)).map((s) => /ALTER TABLE "(\w+)"/.exec(s)![1]));
    expect([...tables]).toEqual(["kitchen_ticket_lines"]);
    for (const s of statements.filter((x) => /ADD CONSTRAINT/.test(x))) expect(s).toMatch(/NOT VALID;$/);
    // No default: adding the column changes only the catalogue.
    for (const s of statements.filter((x) => /ADD COLUMN/.test(x))) expect(s).not.toMatch(/DEFAULT/i);
  });

  it("waiting for a busy kitchen_ticket_lines, gives up after about 2 seconds and adds nothing", async () => {
    const busy = postgres(db.url, { max: 1, onnotice: () => {} });
    const migrator = postgres(db.url, { max: 1, onnotice: () => {} });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const request = busy.begin(async (t) => {
        await t`lock table kitchen_ticket_lines in row exclusive mode`;
        locked();
        await held;
      });
      await isLocked;
      const started = Date.now();
      const result = await migrator
        .begin(async (t) => {
          for (const s of statements) await t.unsafe(s);
        })
        .then(
          () => ({ code: "committed", ms: Date.now() - started }),
          (e: { code?: string }) => ({ code: e.code, ms: Date.now() - started }),
        );
      release();
      await request;
      expect(result.code).toBe("55P03");
      expect(result.ms).toBeGreaterThanOrEqual(1800);
      expect(result.ms).toBeLessThan(3500);
      expect(await added()).toEqual([]);
    } finally {
      await Promise.all([busy.end({ timeout: 2 }), migrator.end({ timeout: 2 })]);
    }
  });

  it("runs on a quiet database without rewriting the table, and the checks hold for new rows", async () => {
    const before = (await db.sql<{ f: string }[]>`select pg_relation_filenode('kitchen_ticket_lines')::text as f`)[0]!.f;
    await db.sql.begin(async (t) => {
      for (const s of statements) await t.unsafe(s);
    });
    expect((await added()).map((c) => c.column_name)).toEqual(["course_name", "course_no"]);
    expect((await db.sql<{ f: string }[]>`select pg_relation_filenode('kitchen_ticket_lines')::text as f`)[0]!.f).toBe(before);
    const checks = await db.sql<{ conname: string; convalidated: boolean }[]>`select conname, convalidated from pg_constraint where conrelid = 'kitchen_ticket_lines'::regclass and conname like 'kitchen_ticket_lines_course%' order by conname`;
    expect(checks).toEqual([
      { conname: "kitchen_ticket_lines_course_named", convalidated: false },
      { conname: "kitchen_ticket_lines_course_no_range", convalidated: false },
    ]);
  });
});
