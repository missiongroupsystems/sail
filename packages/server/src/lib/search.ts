import { foldForSearch, SEARCH_CASE } from "@sail/shared";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

// `SEARCH_CASE` as SQL: one translate() for the letters that become one letter, a replace() for each that becomes two.
// Letters only, so no quote or backslash reaches the literals.
const pairs = Object.entries(SEARCH_CASE);
const single = pairs.filter(([, to]) => to.length === 1);
const translated = (text: SQL): SQL => sql`translate(${text}, ${sql.raw(`'${single.map(([from]) => from).join("")}'`)}, ${sql.raw(`'${single.map(([, to]) => to).join("")}'`)})`;
const replaced = (text: SQL): SQL => pairs.filter(([, to]) => to.length > 1).reduce((t, [from, to]) => sql`replace(${t}, ${sql.raw(`'${from}'`)}, ${sql.raw(`'${to}'`)})`, text);

/**
 * `text` as search compares it, folded in SQL as `foldForSearch` folds it in the browser: accents and case left out,
 * other scripts unchanged. Built-in functions only (Postgres 13 or newer), so it needs no extension or migration. It
 * reads every row it is asked of, as the `ilike '%…%'` it replaces did; the lists it serves are one merchant's.
 * Letters from U+0041 to U+04FF fold from `SEARCH_CASE`, whatever the database's locale; upper-case letters beyond
 * (Armenian, Georgian, full-width Latin) fold only as the locale's lower() folds them, and under a C locale not at all.
 */
export const foldedSql = (text: SQLWrapper): SQL =>
  sql`lower(${replaced(translated(sql`normalize(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g'), NFC)`))})`;

/** `typed` as letters in a LIKE pattern: "%" and "_" are not wildcards. */
const escapeLike = (typed: string) => typed.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** `text` holds `folded` (from `foldQuery`), or with `start`, starts with it. */
export const foldedLike = (text: SQLWrapper, folded: string, at: "anywhere" | "start" = "anywhere"): SQL =>
  sql`${foldedSql(text)} like ${`${at === "start" ? "" : "%"}${escapeLike(foldForSearch(folded))}%`}`;
