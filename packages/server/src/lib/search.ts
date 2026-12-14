import { foldForSearch, SEARCH_CASE, SEARCH_LETTERS } from "@sail/shared";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Sql } from "postgres";
import { logger } from "../logger.js";

/**
 * How this database folds case, picked once at start-up by `probeSearchFold`. The database must be UTF8.
 * - `builtin` (Postgres 17 or newer): lower() under the built-in `pg_c_utf8` collation, Unicode's own case map.
 * - `icu` (Postgres 13 to 16 built with ICU): lower() under `und-x-icu`.
 * - `table` (Postgres 13 to 16 without ICU): `SEARCH_CASE` (U+0041 to U+04FF) in a translate(), then lower() under C;
 *   upper-case letters beyond the table are not folded (docs/self-hosting.md lists them), so the browser finds some
 *   names the server does not. It is slow on every name that is not plain ASCII, so start-up warns.
 */
export type SearchFold = "builtin" | "icu" | "table";
let path: SearchFold | null = null;

/** Picks the fold for this database, and stops start-up on a database that is not UTF8. */
export async function probeSearchFold(db: Sql): Promise<SearchFold> {
  const [row] = await db<{ enc: string; builtin: boolean; icu: boolean }[]>`
    select getdatabaseencoding() as enc,
      exists(select 1 from pg_collation where collname = 'pg_c_utf8') as builtin,
      exists(select 1 from pg_collation where collname = 'und-x-icu') as icu`;
  if (row!.enc !== "UTF8") throw new Error(`The database's encoding is ${row!.enc}; Sail needs a UTF8 database (createdb --encoding=UTF8). See docs/self-hosting.md.`);
  path = row!.builtin ? "builtin" : row!.icu ? "icu" : "table";
  if (path === "table")
    logger.warn(
      { fold: path },
      "search is on the slow fallback fold: the database has no built-in Unicode collation (pg_c_utf8, Postgres 17 or newer) and no ICU (und-x-icu), so a name that is not plain ASCII costs many times more to search and some upper-case letters are not folded. Fix: Postgres 17 or newer, or a Postgres built with ICU. See docs/self-hosting.md.",
    );
  else logger.info({ fold: path }, "search fold");
  return path;
}

/** Tests only: the fold `foldedSql` uses, as if `probeSearchFold` had picked it; null as if it had not run. */
export function setSearchFoldForTests(fold: SearchFold | null) {
  path = fold;
}

// Code points whose NFD holds a mark from U+0300 to U+036F (the marks among them), from this Node's Unicode, as a regex
// class. A row with none of them that is already NFC is its own NFD with the marks left out and put back together, so
// it skips normalize() and regexp_replace(), the costly part. A letter Node knows and the database does not only takes
// the long way; one the database knows and Node does not cannot hide here, as a letter with a decomposition is not NFC.
let marked: string | undefined;
const markedClass = () =>
  (marked ??= (() => {
    const hex = (cp: number) => (cp > 0xffff ? `\\U${cp.toString(16).padStart(8, "0")}` : `\\u${cp.toString(16).padStart(4, "0")}`);
    const ranges: [number, number][] = [];
    for (let cp = 0xc0; cp <= 0x10ffff; cp++) {
      if (cp === 0xd800) cp = 0xe000;
      if (!/[̀-ͯ]/.test(String.fromCodePoint(cp).normalize("NFD"))) continue;
      const last = ranges.at(-1);
      if (last && last[1] === cp - 1) last[1] = cp;
      else ranges.push([cp, cp]);
    }
    return `[${ranges.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join("")}]`;
  })());

// `SEARCH_LETTERS` after lower(), which has made the upper-case ones lower case. Letters only, so no quote or backslash
// reaches the literals. A replace() each: translate() reads its whole list for every character of every row.
const letters = (text: SQL): SQL =>
  Object.entries(SEARCH_LETTERS)
    .filter(([from]) => from === from.toLowerCase())
    .reduce((t, [from, to]) => sql`replace(${t}, ${sql.raw(`'${from}'`)}, ${sql.raw(`'${to}'`)})`, text);
const pairs = Object.entries(SEARCH_CASE);
const single = pairs.filter(([, to]) => to.length === 1);
const table = (text: SQL): SQL =>
  pairs
    .filter(([, to]) => to.length > 1)
    .reduce((t, [from, to]) => sql`replace(${t}, ${sql.raw(`'${from}'`)}, ${sql.raw(`'${to}'`)})`, sql`translate(${text}, ${sql.raw(`'${single.map(([from]) => from).join("")}'`)}, ${sql.raw(`'${single.map(([, to]) => to).join("")}'`)})`);

/**
 * `text` as search compares it, folded in SQL as `foldForSearch` folds it in the browser: combining marks U+0300 to
 * U+036F and case left out, other scripts unchanged. Built-in functions only, so it needs no extension or migration.
 * It reads every row it is asked of, as the `ilike '%…%'` it replaces did, so each row takes the cheapest way that
 * gives the same answer: plain ASCII is only lower-cased; Latin, Greek and Cyrillic (U+0001 to U+04FF, U+1E00 to
 * U+1FFF) drop their marks and need nothing put back together; other scripts with no letter that has a mark to drop
 * (most Chinese, Japanese, Korean and Thai names) are only checked and lower-cased; only the rest pay for NFC too.
 */
export const foldedSql = (text: SQLWrapper): SQL => {
  if (!path) throw new Error("foldedSql before probeSearchFold: call it at start-up");
  const collation = sql.raw(path === "builtin" ? "pg_c_utf8" : path === "icu" ? `"und-x-icu"` : `"C"`);
  const lowered = (t: SQL) => sql`lower(${t} collate ${collation})`;
  const fold = (t: SQL) => (path === "table" ? lowered(table(t)) : letters(lowered(t)));
  const stripped = sql`regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g')`;
  return sql`(case when octet_length(${text}) = length(${text}) then ${lowered(sql`${text}`)}
    when ${text} !~ '[^\\u0001-\\u04ff\\u1e00-\\u1fff]' then ${fold(stripped)}
    when ${text} !~ ${sql.raw(`'${markedClass()}'`)} and ${text} is nfc normalized then ${fold(sql`${text}`)}
    else ${fold(sql`normalize(${stripped}, NFC)`)} end)`;
};

/** `typed` as letters in a LIKE pattern: "%" and "_" are not wildcards. */
const escapeLike = (typed: string) => typed.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** `text` holds `folded` (from `foldQuery`), or with `start`, starts with it. */
export const foldedLike = (text: SQLWrapper, folded: string, at: "anywhere" | "start" = "anywhere"): SQL =>
  sql`${foldedSql(text)} like ${`${at === "start" ? "" : "%"}${escapeLike(foldForSearch(folded))}%`}`;
