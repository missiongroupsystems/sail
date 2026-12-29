/** Suggestions for the time zone and the language fields, from the text typed so far. Nothing typed, nothing suggested. */
type Suggestion = { id: string; label: string; /** An older code for the same place, found and accepted too. */ was?: string };

const MAX = 8;
/** Lower case, no accents, and "_" and "/" as spaces, so "new york" finds America/New_York. */
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_/]/g, " ").trim();

/** Those holding the text, the ones where it starts a word first; none once the text is one of the codes itself. */
function match(all: Suggestion[], text: string): Suggestion[] {
  const q = plain(text);
  if (!q || all.some((s) => plain(s.id) === q || (s.was && plain(s.was) === q))) return [];
  const hits = all.map((s) => ({ s, at: ` ${plain(`${s.label} ${s.was ?? ""}`).replace(/[()·]/g, " ")}` })).filter((h) => h.at.includes(q));
  return [...hits.filter((h) => h.at.includes(` ${q}`)), ...hits.filter((h) => !h.at.includes(` ${q}`))].slice(0, MAX).map((h) => h.s);
}

/** Zones since renamed that a browser may still list by the older name only (Chromium does): the older name → today's. */
const RENAMED: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};
/** The browser's zones, each once and by its name today. */
function allZones(): Suggestion[] {
  const was = new Map(Object.entries(RENAMED).map(([old, now]) => [now, old]));
  const names = new Set(["UTC", ...Intl.supportedValuesOf("timeZone").map((z) => RENAMED[z] ?? z)]);
  return [...names].map((z) => ({ id: z, label: z, was: was.get(z) }));
}
let zones: Suggestion[] | undefined;
export function timeZoneSuggestions(text: string): Suggestion[] {
  zones ??= allZones();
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

export const LOCALE_ERROR = "Choose from the list, or enter a code like en-GB";
/** A code naming both a language and a place, as every suggestion does: "mal" or "en" alone is a name half typed. */
export function isFullLocale(code: string): boolean {
  try {
    return !!new Intl.Locale(code).region;
  } catch {
    return false;
  }
}
