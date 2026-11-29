import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * "1 options": a count printed before a plural word with nothing to pick the singular. Every count a screen shows
 * (back office, POS, kitchen display, guest app and the shared components) goes through plural() or a test for one.
 * A line that has its own test for one, or a count that is never one, is left alone; the second says why in a
 * `plural-ok:` comment on the line.
 */
const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const roots = ["web/src", "guest/src", "ui/src"].map((r) => join(packages, r));
const COUNT_BEFORE_PLURAL = [
  // A template literal: `${n} options`.
  /\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\} ([a-z]+s)\b/g,
  // JSX text: {n} options.
  /(?<![$\w=])\{([^{}<>]*(?:length|count|size|total|seats|pax|rows)[^{}<>]*)\} ([a-z]+s)\b(?!=)/g,
];
const NOT_A_NOUN = new Set(["is", "was", "has", "does", "this", "its", "as", "us", "plus", "across", "always", "less", "opens", "closes", "contains", "needs"]);
// The POS bill's even-split buttons start at 2 bills, and "Share between" shows once 2 or more are picked.
const ALLOWED = new Set(["web/src/pos/screens/BillScreen.tsx:${n} bills", "web/src/pos/screens/BillScreen.tsx:${picked.size} bills"]);
const GUARDED = /=== 1|!== 1|== 1|> 1\b|plural\(|plural-ok:/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$|schema\.d\.ts$/.test(name) ? [path] : [];
  });
}

test("no count is printed before a plural word without a singular for one", () => {
  const found: string[] = [];
  for (const file of roots.flatMap(files)) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      for (const pattern of COUNT_BEFORE_PLURAL) {
        for (const m of line.matchAll(pattern)) {
          const [, expr, word] = m;
          // The test for one sits just before the count ("n === 1 ? ... : `${n} orders`"), or a comment after it says why none is needed.
          if (GUARDED.test(line.slice(Math.max(0, m.index! - 90), m.index! + m[0].length + 80))) continue;
          if (NOT_A_NOUN.has(word!) || /^\s*["'`]/.test(expr!)) continue;
          // Only numbers: a name or a label before a plural word ("No ${type} orders") is not a count.
          if (!/length|count|size|total|seats|pax|rows|attempts|reduce|Math\.|\bn\b|\bok\b|retry|minutes|keepAtLeast/.test(expr!)) continue;
          if (ALLOWED.has(`${relative(packages, file)}:${m[0]}`)) continue;
          found.push(`${relative(packages, file)}:${i + 1}: ${m[0]}`);
        }
      }
    });
  }
  assert.deepEqual(found, []);
});
