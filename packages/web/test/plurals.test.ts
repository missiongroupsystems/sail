import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * "1 options", "1 new codes": a count printed before a plural word, with nothing to pick the singular. Every count a
 * screen shows (back office, POS, kitchen display, guest app, the shared components) and every message the server
 * composes goes through plural() or a test for one of that same count. A count that is never one says why in a
 * `plural-ok:` comment on its line.
 *
 * What this cannot catch, so a review still has to: a count joined with `+` rather than in a template or JSX; a plural
 * that does not end in s ("people", "children"); a plural more than one word after the count ("1 new paper rolls");
 * a count formatted first (`${fmt(n)} items` reads as a name, below); a word the count reaches through a variable
 * (`${n} ${noun}`); and a test for one on the line that is wrong (it is trusted, not checked).
 */
const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const roots = ["web/src", "guest/src", "ui/src", "server/src", "shared/src"].map((r) => join(packages, r));
// The count, then an optional word that is not itself plural (an adjective: "new", "open", "more"), then a plural word.
const EXPR = String.raw`([^{}]*(?:\{[^{}]*\}[^{}]*)*)`;
const COUNT_BEFORE_PLURAL = [
  // A template literal: `${n} options`, `${n} new codes`.
  new RegExp(String.raw`\$\{${EXPR}\} (?:([a-z]+) )?([a-z]+s)\b`, "g"),
  // JSX text: {n} options. Not ={...} (a prop) or ${...} (above).
  new RegExp(String.raw`(?<![$\w=])\{([^{}<>"'\`]*)\} (?:([a-z]+) )?([a-z]+s)\b(?!=)`, "g"),
];
// Words after a count that are not plural nouns: verbs and small words that end in s.
const NOT_A_NOUN = new Set(["nulls", "cross", "ms", "is", "was", "has", "does", "this", "its", "as", "us", "plus", "across", "always", "less", "opens", "closes", "contains", "needs", "means", "goes", "says", "stays", "takes", "makes", "uses", "gets", "runs", "sees", "keeps", "shows", "becomes", "remains", "starts", "ends", "seems", "applies", "matches", "belongs", "fails", "changes"]);
// Words between a count and a plural that are not adjectives: "${w} and status" is SQL, "${n} of ${m} rows" a fraction.
const NOT_AN_ADJECTIVE = new Set(["and", "or", "of", "to", "in", "on", "at", "the", "a", "an", "by", "for", "with", "from", "asc", "desc", "not", "than", "per"]);
// Parts of an expression that make it a name, a label, an id or formatted text, not a number: "No ${type} orders",
// "${brand.name} menus", "${app.application_id} references", "${m(cents)} modifiers". Split on dots, calls,
// underscores and camelCase, so `orderType`, `rule_key` and `stationId` all read as names.
const NAME_PART = new Set(["name", "label", "title", "kind", "type", "typ", "status", "role", "id", "ids", "key", "code", "date", "day", "clock", "time", "when", "format", "fmt", "money", "m", "text", "word", "noun", "reason", "channel", "source", "tier", "op", "method", "path", "url", "unit", "currency", "brand", "outlet", "station", "printer", "table", "area", "product", "category", "group", "menu", "merchant", "who", "what", "template", "tag", "field", "direction", "by", "schema", "preset", "what"]);
const parts = (expr: string) => expr.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function notACount(expr: string): boolean {
  if (/^\s*["'`]/.test(expr)) return true;
  // A named constant (REASON_MAX, PASSWORD_MIN_LENGTH) is a fixed number the reader can check is not one.
  if (/^\s*[A-Z][A-Z0-9_]*\s*$/.test(expr)) return true;
  // Destructuring in a loop ({ k, target } of plans), not JSX text.
  if (/^\s*\w+\s*(,\s*\w+\s*)+$/.test(expr)) return true;
  return parts(expr).some((p) => NAME_PART.has(p));
}
// Never one, said here because the line cannot carry a comment: the POS bill's even-split buttons start at 2 bills,
// "Share between" shows once 2 or more are picked, and the floor's large-party seat picker starts at 9 guests.
const ALLOWED = new Set(["web/src/pos/screens/BillScreen.tsx:${n} bills", "web/src/pos/screens/BillScreen.tsx:${picked.size} bills", "web/src/pos/screens/FloorScreen.tsx:{n} guests"]);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The line tests this same count against one ("n === 1 ? … : `${n} orders`"), or says why it needs no test. */
function guarded(line: string, expr: string): boolean {
  if (/plural-ok:/.test(line)) return true;
  const e = escape(expr.trim());
  return new RegExp(String.raw`(?:${e})\s*(?:===|!==|==|!=|>|<=)\s*1\b|\b1\s*(?:===|!==|==|!=|<|>=)\s*(?:${e})(?![\w.])`).test(line);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$|schema\.d\.ts$/.test(name) ? [path] : [];
  });
}

/** Every count printed before a plural word without a test for one, as "file:line: match". */
export function findBarePlurals(lines: { file: string; text: string }[]): string[] {
  const found: string[] = [];
  for (const { file, text } of lines) {
    text.split("\n").forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // a comment
      for (const pattern of /\.tsx$/.test(file) ? COUNT_BEFORE_PLURAL : COUNT_BEFORE_PLURAL.slice(0, 1)) {
        for (const m of line.matchAll(pattern)) {
          const [, expr, adjective, word] = m;
          if (adjective && (NOT_AN_ADJECTIVE.has(adjective) || NOT_A_NOUN.has(adjective))) continue;
          if (NOT_A_NOUN.has(word!)) continue;
          if (notACount(expr!)) continue;
          if (guarded(line, expr!)) continue;
          if (ALLOWED.has(`${file}:${m[0]}`)) continue;
          found.push(`${file}:${i + 1}: ${m[0]}`);
        }
      }
    });
  }
  return found;
}

test("no count is printed before a plural word without a singular for one", () => {
  const lines = roots.flatMap(files).map((f) => ({ file: relative(packages, f), text: readFileSync(f, "utf8") }));
  assert.deepEqual(findBarePlurals(lines), []);
});

test("the scan catches an adjective before the noun, a count of any name, and a test for one of another count", () => {
  const hits = (text: string) => findBarePlurals([{ file: "x.tsx", text }]).length;
  assert.equal(hits("const s = `${rotateAll.data.rotated} new codes.`;"), 1);
  assert.equal(hits("const s = `${r.covers} guests`;"), 1);
  assert.equal(hits("<p>{rows.length} open orders</p>"), 1);
  // A plural() or a test for one elsewhere on the line guards nothing here.
  assert.equal(hits("const s = `${plural(a, \"table\")} and ${b} seats`;"), 1);
  assert.equal(hits("const s = x === 1 ? \"one\" : `${y} items`;"), 1);
  // Guarded, a name, or not a plural: left alone.
  assert.equal(hits("const s = n === 1 ? \"1 item\" : `${n} items`;"), 0);
  assert.equal(hits("const s = `${plural(n, \"new code\")}`;"), 0);
  assert.equal(hits("const s = `No ${type} orders`;"), 0);
  assert.equal(hits("const s = `${n} is too many`;"), 0);
  assert.equal(hits("const s = `${n} items`; // plural-ok: never one"), 0);
});
