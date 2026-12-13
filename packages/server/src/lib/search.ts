import { foldForSearch } from "@sail/shared";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * `text` as search compares it, folded in SQL as `foldForSearch` folds it in the browser: accents and case left out,
 * other scripts unchanged. Built-in functions only (Postgres 13 or newer), so it needs no extension or migration. It
 * reads every row it is asked of, as the `ilike '%…%'` it replaces did; the lists it serves are one merchant's.
 * Upper-case letters with no accent outside A to Z (Greek, Cyrillic) fold as the database's locale folds them.
 */
export const foldedSql = (text: SQLWrapper): SQL => sql`translate(lower(normalize(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g'), NFC)), 'đĐ', 'dd')`;

/** `typed` as letters in a LIKE pattern: "%" and "_" are not wildcards. */
const escapeLike = (typed: string) => typed.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** `text` holds what was typed (or, with `start`, starts with it), accents and case left out. */
export const foldedLike = (text: SQLWrapper, typed: string, at: "anywhere" | "start" = "anywhere"): SQL =>
  sql`${foldedSql(text)} like ${`${at === "start" ? "" : "%"}${escapeLike(foldForSearch(typed))}%`}`;
