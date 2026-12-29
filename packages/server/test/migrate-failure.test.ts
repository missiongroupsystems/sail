// A failed migration's last line goes into a deploy log anyone can read: it must say which migration and why, and never a row.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { failureLine } from "../src/db/migrate-failure.js";
import { migrationsFolder, runMigrations } from "../src/db/migrate.js";
import { freshDb } from "./helpers.js";

describe("the public line of a failed migration", () => {
  it("names the migration, the code and the constraint of a real failure, and none of its data", async () => {
    const db = await freshDb();
    const folder = mkdtempSync(join(tmpdir(), "sail-migrations-"));
    try {
      cpSync(migrationsFolder(), folder, { recursive: true });
      const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[] };
      const last = journal.entries.at(-1)!;
      journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: "9999_twice" });
      writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify(journal));
      writeFileSync(
        join(folder, "9999_twice.sql"),
        "CREATE TABLE guests_copy (email text CONSTRAINT guests_copy_email_key UNIQUE);\n--> statement-breakpoint\nINSERT INTO guests_copy SELECT 'jo@' || 'example.com' FROM generate_series(1, 2);",
      );
      const error = await runMigrations(db.url, { folder }).then(
        () => null,
        (e: unknown) => e as Error & { cause?: { cause?: { detail?: string } } },
      );
      // The row is in the error, so the line leaves out something that was there.
      expect(error?.cause?.cause?.detail).toContain("jo@example.com");
      const line = failureLine(error, [folder]);
      expect(line).toBe("migration failed: migration 9999_twice, code 23505, table guests_copy, constraint guests_copy_email_key");
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await db.drop();
    }
  });

  it("gives a connection's code, and says so when there is none", () => {
    expect(failureLine(Object.assign(new Error("connect to db.internal"), { code: "ECONNREFUSED" }), [])).toBe("migration failed: code ECONNREFUSED");
    expect(failureLine(new Error("Outlet Jo's Place has no brand"), [])).toBe("migration failed: no code given");
    expect(failureLine({ code: "Jo's Place", table_name: "a\nb" }, [])).toBe("migration failed: no code given");
  });
});
