import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * One line on why a migration failed that can go in a log anyone may read: the migration, and the error's code and the
 * names it gives from the schema. Never the error's message, detail or hint, which can quote rows. The whole error is
 * for the server's own log. scripts/deploy-fly.sh shows a line only when it has exactly this form: change both together.
 */
export function failureLine(error: unknown, folders: string[]): string {
  const facts = new Set<string>(); // the error and its cause can name the same thing
  const add = (label: string, value: unknown, form = /^[A-Za-z0-9_]{1,63}$/) => {
    if (typeof value === "string" && form.test(value)) facts.add(`${label} ${value}`);
  };
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const at = e as Record<string, unknown>;
    if (typeof at.query === "string") add("migration", migrationWith(at.query, folders));
    add("code", at.code, /^[A-Z0-9_]{1,40}$/);
    add("table", at.table_name);
    add("column", at.column_name);
    add("constraint", at.constraint_name);
  }
  return `migration failed: ${[...facts].join(", ") || "no code given"}`;
}

/** The newest migration that holds this statement: drizzle names the statement that failed, not its file. */
function migrationWith(query: string, folders: string[]): string | undefined {
  const statement = query.trim();
  if (!statement) return undefined;
  for (const folder of folders) {
    try {
      const { entries } = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
      const found = entries.reverse().find((e) => readFileSync(join(folder, `${e.tag}.sql`), "utf8").includes(statement));
      if (found) return found.tag;
    } catch {
      // A folder that cannot be read names no migration; the failure itself is still reported.
    }
  }
  return undefined;
}
