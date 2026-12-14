import { SEARCH_CASE } from "@sail/shared";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foldedLike, foldedSql, probeSearchFold, setSearchFoldForTests } from "../src/lib/search.js";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * A folded search reads every row, as the `ilike` it replaced did. Its cost is pinned two ways that do not flake:
 * - against the fold it replaced (one translate() over the whole case table, below), which it must beat at least 5
 *   times on the same rows: each side runs long enough to time (a few hundred ms and more), the two alternate, and the
 *   median of several runs is compared, on one process (no parallel workers), so the machine's load and cores cancel;
 * - by the SQL it builds: on the collation paths no translate() over the case table, and plain ASCII only lower-cased.
 * The rows are menu and customer names: one name in six has accents, one customer in three. A second table holds only
 * Chinese, Japanese and Korean names, on which the shortcut for a name with no mark to drop must pay its way.
 */
const ROWS = 200_000;
const CJK_ROWS = 100_000;
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
  await db.sql`create table speed as select i, (case i % 12 when 0 then 'Café crème ' when 6 then 'Phở bò đặc biệt ' else (array['Chicken burger ', 'Iced latte ', 'Garlic bread ', 'Fries ', 'Caesar salad '])[i % 5 + 1] end) || i as name,
    case when i % 2 = 0 then null else jsonb_build_object('name', case i % 3 when 0 then 'José Núñez' else 'John Smith' end, 'mobile', '+65 9' || i) end as customer_ref, 'A' || i as order_no
    from generate_series(1, ${ROWS}) i`;
  await db.sql`analyze speed`;
  await db.sql`create table cjk as select i, (array['宫保鸡丁 ', 'ラーメン 大盛り ', '비빔밥 ', '麻婆豆腐 ', 'ぎょうざ '])[i % 5 + 1] || i as name from generate_series(1, ${CJK_ROWS}) i`;
  await db.sql`analyze cjk`;
}, 120_000);
afterAll(async () => db.drop());

/** The fold this replaced, kept here only as the reference: the 409 letters of `SEARCH_CASE` in one translate(), on every row. */
const pairs = Object.entries(SEARCH_CASE);
const single = pairs.filter(([, to]) => to.length === 1);
const oldFold = (text: SQL): SQL =>
  sql`lower(${pairs
    .filter(([, to]) => to.length > 1)
    .reduce(
      (t, [from, to]) => sql`replace(${t}, ${sql.raw(`'${from}'`)}, ${sql.raw(`'${to}'`)})`,
      sql`translate(normalize(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g'), NFC), ${sql.raw(`'${single.map(([from]) => from).join("")}'`)}, ${sql.raw(`'${single.map(([, to]) => to).join("")}'`)})`,
    )})`;
const oldLike = (text: SQL) => sql`${oldFold(text)} like '%xyz%'`;

const dialect = new PgDialect();
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
/** `old` and `now` timed in turn on `table`, 5 times each after one warm-up of each; the median of each. */
const race = async (old: SQL, now: SQL, table = "speed") => {
  const [a, b] = [old, now].map((where) => dialect.sqlToQuery(sql`select count(*) from ${sql.raw(table)} where ${where}`));
  return db.sql.begin(async (tx) => {
    await tx`set local max_parallel_workers_per_gather = 0`;
    const runs: [number[], number[]] = [[], []];
    for (let run = 0; run < 6; run++)
      for (const [i, q] of [a!, b!].entries()) {
        const t = performance.now();
        await tx.unsafe(q.sql, q.params as never[]);
        if (run > 0) runs[i]!.push(performance.now() - t);
      }
    return { old: median(runs[0]), now: median(runs[1]) };
  });
};
const name = sql.raw("name");
const ref = (key: string) => sql.raw(`customer_ref->>'${key}'`);
const any = (fold: (text: SQL) => SQL) => sql`(${fold(sql.raw("order_no"))} or ${fold(ref("name"))} or ${fold(ref("mobile"))})`;

describe("folded search is at least 5 times faster than the translate() fold it replaced", () => {
  it("on a name", async () => {
    const t = await race(oldLike(name), foldedLike(name, "xyz"));
    expect(t.old / t.now, `old ${t.old.toFixed(0)} ms, now ${t.now.toFixed(0)} ms`).toBeGreaterThanOrEqual(5);
  }, 180_000);

  it("on an order: its number, or its customer's name or mobile", async () => {
    const t = await race(any(oldLike), any((text) => foldedLike(text, "xyz")));
    expect(t.old / t.now, `old ${t.old.toFixed(0)} ms, now ${t.now.toFixed(0)} ms`).toBeGreaterThanOrEqual(5);
  }, 180_000);
});

it("on Chinese, Japanese and Korean names, skipping normalize() where no mark can be dropped is at least 1.15 times faster", async () => {
  const now = foldedLike(name, "xyz");
  const q = dialect.sqlToQuery(now);
  const without = q.sql.replace(/\n\s*when name !~ '\[[^\n]* is nfc normalized then [^\n]*(?=\n\s*else )/, "");
  expect(without.length, "the shortcut is the third branch").toBeLessThan(q.sql.length);
  const t = await race(sql.raw(without.replace(/\$(\d+)/g, (_, n: string) => `'${String(q.params[Number(n) - 1])}'`)), now, "cjk");
  expect(t.old / t.now, `without ${t.old.toFixed(0)} ms, now ${t.now.toFixed(0)} ms`).toBeGreaterThanOrEqual(1.15);
}, 180_000);

describe("the SQL a folded search builds", () => {
  afterAll(async () => {
    await probeSearchFold(db.sql);
  });
  const text = (fold: "builtin" | "icu" | "table") => {
    setSearchFoldForTests(fold);
    return dialect.sqlToQuery(foldedSql(name)).sql;
  };

  it.each([
    ["builtin", "pg_c_utf8"],
    ["icu", `"und-x-icu"`],
  ] as const)("on the %s path: no translate() over the case table, and plain ASCII only lower-cased first", (fold, collation) => {
    const q = text(fold);
    expect(q).not.toContain("translate(");
    expect(q).not.toContain(single.map(([from]) => from).join(""));
    expect(q.replace(/\s+/g, " ")).toMatch(new RegExp(`^\\(case when octet_length\\(name\\) = length\\(name\\) then lower\\(name collate ${collation}\\) when `));
  });

  it("on the table path, the case table is there (the fallback), and plain ASCII is only lower-cased first all the same", () => {
    const q = text("table");
    expect(q).toContain("translate(");
    expect(q.replace(/\s+/g, " ")).toMatch(/^\(case when octet_length\(name\) = length\(name\) then lower\(name collate "C"\) when /);
  });
});
