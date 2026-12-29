/** Suggestions for the time zone and the language fields, from the text typed so far. Nothing typed, nothing suggested. */
type Suggestion = { id: string; label: string };

const MAX = 8;
/** Lower case, no accents, and "_" and "/" as spaces, so "new york" finds America/New_York. */
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_/]/g, " ").trim();

/** Those holding the text, the ones where it starts a word first; none once the text is one of the codes itself. */
function match(all: Suggestion[], text: string): Suggestion[] {
  const q = plain(text);
  if (!q || all.some((s) => plain(s.id) === q)) return [];
  const hits = all.map((s) => ({ s, at: ` ${plain(s.label).replace(/[()·]/g, " ")}` })).filter((h) => h.at.includes(q));
  return [...hits.filter((h) => h.at.includes(` ${q}`)), ...hits.filter((h) => !h.at.includes(` ${q}`))].slice(0, MAX).map((h) => h.s);
}

let zones: Suggestion[] | undefined;
export function timeZoneSuggestions(text: string): Suggestion[] {
  zones ??= ["UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")].map((z) => ({ id: z, label: z }));
  return match(zones, text);
}

/** Languages as spoken in one place, since the place decides how numbers and dates are written. */
const LOCALES = [
  "en-AU", "en-CA", "en-GB", "en-HK", "en-IE", "en-IN", "en-MY", "en-NZ", "en-PH", "en-SG", "en-US", "en-ZA",
  "ar-AE", "ar-EG", "ar-SA", "bg-BG", "ca-ES", "cs-CZ", "da-DK", "de-AT", "de-CH", "de-DE", "el-GR", "es-AR", "es-CL", "es-CO", "es-ES", "es-MX", "es-PE", "es-US", "et-EE",
  "fi-FI", "fr-BE", "fr-CA", "fr-CH", "fr-FR", "he-IL", "hi-IN", "hr-HR", "hu-HU", "id-ID", "is-IS", "it-CH", "it-IT", "ja-JP", "ko-KR", "lt-LT", "lv-LV", "ms-MY", "ms-SG",
  "nb-NO", "nl-BE", "nl-NL", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "sk-SK", "sl-SI", "sr-RS", "sv-SE", "ta-IN", "ta-SG", "th-TH", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-HK", "zh-SG", "zh-TW",
];
let locales: Suggestion[] | undefined;
export function localeSuggestions(text: string): Suggestion[] {
  if (!locales) {
    const language = new Intl.DisplayNames(["en-GB"], { type: "language" });
    const region = new Intl.DisplayNames(["en-GB"], { type: "region" });
    locales = LOCALES.map((id) => {
      const [l, r] = id.split("-") as [string, string];
      return { id, label: `${language.of(l)} (${region.of(r)}) · ${id}` };
    });
  }
  return match(locales, text);
}
