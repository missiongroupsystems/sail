/** "1 second", "2 seconds": a count with its noun, for messages people read. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Letters search reads as other letters, both cases: they have no accent to drop, so "lodz" finds "Łódź", "strasse"
 * finds "Straße" and "aesop" finds "Æsop". A final sigma is any sigma. The one table both folds read: `foldForSearch`
 * here and `foldedSql` on the server.
 */
export const SEARCH_LETTERS: Readonly<Record<string, string>> = {
  ł: "l", Ł: "l", ø: "o", Ø: "o", đ: "d", Đ: "d", ı: "i", ß: "ss", ẞ: "ss", æ: "ae", Æ: "ae", œ: "oe", Œ: "oe", þ: "th", Þ: "th", ð: "d", Ð: "d", ς: "σ",
};

/**
 * Upper-case letters from A to Z through Latin-1, Latin Extended-A/B, Greek and Cyrillic (U+0041 to U+04FF), each with
 * its lower-case letter as `toLowerCase` gives it, then read through `SEARCH_LETTERS`. The server folds case with this
 * table only on a database with neither Postgres 17's `pg_c_utf8` nor ICU (`foldedSql`), so its search does not depend
 * on the database's locale (a C locale's lower() folds only A to Z; a Turkish one folds "I" to "ı").
 */
export const SEARCH_CASE: Readonly<Record<string, string>> = (() => {
  const out: Record<string, string> = {};
  for (let cp = 0x41; cp <= 0x4ff; cp++) {
    const ch = String.fromCodePoint(cp);
    const lower = ch.toLowerCase();
    if (lower !== ch && lower.length === 1) out[ch] = SEARCH_LETTERS[lower] ?? lower;
  }
  for (const [from, to] of Object.entries(SEARCH_LETTERS)) out[from] = to;
  return out;
})();

const LETTERS = new RegExp(`[${Object.keys(SEARCH_LETTERS).join("")}]`, "g");

/**
 * Text as search compares it: accents and case left out, so "cafe" finds "Café" and "CRÈME" finds "creme". Only the
 * marks of the Latin, Greek and Cyrillic block (U+0300 to U+036F) are dropped, then the rest is put back together
 * (NFC), so Chinese, Japanese, Korean, Thai and other scripts are unchanged. Letters with no accent to drop are read
 * through `SEARCH_LETTERS` ("ł" as "l", "ß" as "ss"). Fold the typed text and the name alike, then compare. The server
 * folds the same way in SQL (`foldedSql`).
 */
export function foldForSearch(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase().replace(LETTERS, (ch) => SEARCH_LETTERS[ch]!);
}

/** What a person typed into a search, folded and trimmed. Empty (only spaces or only accent marks) is no search. */
export function foldQuery(typed: string): string {
  return foldForSearch(typed).trim();
}
