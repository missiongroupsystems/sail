import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { AUDIT_ACTIONS } from "@sail/shared";
import { describe, expect, it } from "vitest";

/**
 * Every action the register writes to the audit log is one of the shared AUDIT_ACTIONS, the list the back office's
 * Action filter offers. recordAudit's type holds that for calls through it; this also reads the writes that go to the
 * table directly (sign-in, pairing, bootstrap, operator reset): the column type covers the inserts, not the raw SQL.
 */
const SRC = join(import.meta.dirname, "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path] : [];
  });
}

/** The statement that starts at `from`: up to the first `;` outside a string or template. */
function statement(text: string, from: number): string {
  let quote: string | null = null;
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === ";") return text.slice(from, i);
  }
  return text.slice(from);
}

/** Each audit write in the register's source, with the dotted action names written in it. */
function auditWrites(): { where: string; actions: string[] }[] {
  const writes: { where: string; actions: string[] }[] = [];
  const start = /recordAudit\(|insert\(auditLog\)|insert into audit_log|\baudit\((?:t\.sql|t|sql), /g;
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(start)) {
      if (text.slice(Math.max(0, m.index - 40), m.index).match(/function\s+$|async function\s+$/)) continue;
      const body = statement(text, m.index);
      const line = text.slice(0, m.index).split("\n").length;
      const actions = [...body.matchAll(/(?:action: |, )["']([a-z_]+\.[a-z_]+)["']/g)].map((a) => a[1]!);
      writes.push({ where: `${relative(SRC, file)}:${line}`, actions });
    }
  }
  return writes;
}

describe("audit actions", () => {
  it("finds the audit writes in the source", () => {
    const writes = auditWrites();
    expect(writes.length).toBeGreaterThan(80);
    const named = new Set(writes.flatMap((w) => w.actions));
    // One of each kind of write: through recordAudit, a direct insert, raw SQL and the sign-in helper.
    for (const a of ["refunds.create", "stations.pair", "auth.sign_in_locked", "merchant.bootstrap", "auth.sign_in"]) expect(named).toContain(a);
  });

  it("every action the register writes is one the Action filter offers", () => {
    const known = new Set<string>(AUDIT_ACTIONS);
    const unknown = auditWrites().flatMap((w) => w.actions.filter((a) => !known.has(a)).map((a) => `${a} (${w.where})`));
    expect(unknown).toEqual([]);
  });
});
