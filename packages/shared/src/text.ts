/** "1 second", "2 seconds": a count with its noun, for messages people read. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Text as search compares it: accents and case left out, so "cafe" finds "Café" and "CRÈME" finds "creme". Only the
 * marks of the Latin, Greek and Cyrillic block (U+0300 to U+036F) are dropped, then the rest is put back together
 * (NFC), so Chinese, Japanese, Korean, Thai and other scripts are unchanged. "đ" is read as "d". Fold the typed text
 * and the name alike, then compare. The server folds the same way in SQL (`foldedSql`).
 */
export function foldForSearch(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase().replace(/đ/g, "d");
}
