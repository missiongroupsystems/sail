import { brotliDecompressSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import type { Color, PDFDocument, PDFFont, PDFPage } from "pdf-lib";
import { formatMoney, type MoneyFormat } from "@sail/shared";
import { INSTRUMENT_SANS_REGULAR, INSTRUMENT_SANS_SEMIBOLD } from "./pdf-fonts.generated.js";

/**
 * PDFs embed the product's own typeface, Instrument Sans (SIL OFL 1.1, assets/fonts), subset to the glyphs each
 * document uses, so every viewer draws the same glyphs at the advances the columns were measured with: no viewer's
 * stand-in font can push the euro sign into the first digit (review 3, R3). Chinese, Japanese and Korean text is drawn
 * in a CJK face (Noto Sans CJK SC, SIL OFL 1.1, pdf-cjk-font.LICENSE), run by run where Instrument Sans has no glyph,
 * embedded only in a document whose text has some. Other scripts the fonts do not cover (Arabic) print as "?" for now;
 * amounts fall back to the currency's ISO code instead.
 */
const REGULAR = Buffer.from(INSTRUMENT_SANS_REGULAR, "base64");
const SEMIBOLD = Buffer.from(INSTRUMENT_SANS_SEMIBOLD, "base64");
type Coverage = { hasGlyphForCodePoint(cp: number): boolean };
const coverage = fontkit.create(REGULAR) as unknown as Coverage;

/** The characters the CJK face holds (scripts/pdf-cjk-font.py: RANGES). */
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3130-\u318f\u31f0-\u31ff\u4e00-\u9fff\uac00-\ud7a3\uff01-\uffef]/;
let cjkFace: Promise<{ bytes: Uint8Array; coverage: Coverage }> | undefined;
/** The CJK face, read and decompressed on first use, so a process that draws none never loads it. */
function loadCjkFace() {
  return (cjkFace ??= import("./pdf-cjk-font.generated.js").then(({ CJK_REGULAR_BR_BASE64 }) => {
    const bytes = brotliDecompressSync(Buffer.from(CJK_REGULAR_BR_BASE64, "base64"));
    return { bytes, coverage: fontkit.create(bytes) as unknown as Coverage };
  }));
}

/**
 * Text the embedded fonts can draw: look-alikes for the few characters Instrument Sans lacks, bidi marks dropped, CJK
 * characters kept when `fonts` has the CJK face, else "?".
 */
export function pdfText(s: string, fonts?: PdfFonts): string {
  let out = "";
  for (const ch of s.replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\u2009\u202f]/g, "\u00a0").replace(/\uffe5/g, "\u00a5")) {
    const cp = ch.codePointAt(0)!;
    out += cp === 0x0a || coverage.hasGlyphForCodePoint(cp) || fonts?.cjk?.coverage.hasGlyphForCodePoint(cp) ? ch : "?";
  }
  return out;
}

export type PdfFonts = { font: PDFFont; bold: PDFFont; cjk?: { font: PDFFont; coverage: Coverage } };

/**
 * Embed the regular and semibold faces, subset; fixed names keep a document's bytes the same on every render. The CJK
 * face is embedded too, subset, when `content` (the document's data) holds a CJK character; one weight only, so CJK
 * text in a bold place is drawn regular. A document without any is the same, byte for byte, as before there was one.
 */
export async function embedPdfFonts(pdf: PDFDocument, content?: unknown): Promise<PdfFonts> {
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(REGULAR, { subset: true, customName: "SAILAA+InstrumentSans-Regular" });
  const bold = await pdf.embedFont(SEMIBOLD, { subset: true, customName: "SAILAB+InstrumentSans-SemiBold" });
  if (!CJK.test(JSON.stringify(content) ?? "")) return { font, bold };
  const face = await loadCjkFace();
  return { font, bold, cjk: { font: await pdf.embedFont(face.bytes, { subset: true, customName: "SAILAC+SansCJK-Regular" }), coverage: face.coverage } };
}

/** `s` (as `pdfText` gives it) in runs, each with its font: `f`, or the CJK face for characters only it can draw. */
function runs(s: string, f: PDFFont, fonts: PdfFonts): { text: string; font: PDFFont }[] {
  const cjk = fonts.cjk;
  if (!cjk || !CJK.test(s)) return [{ text: s, font: f }];
  const out: { text: string; font: PDFFont }[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const use = !coverage.hasGlyphForCodePoint(cp) && cjk.coverage.hasGlyphForCodePoint(cp) ? cjk.font : f;
    const last = out.at(-1);
    if (last?.font === use) last.text += ch;
    else out.push({ text: ch, font: use });
  }
  return out;
}

/** The width of `s` at `size` in `f`, each run measured in the font it is drawn with. */
export function pdfTextWidth(fonts: PdfFonts, s: string, size: number, f: PDFFont = fonts.font): number {
  return runs(s, f, fonts).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
}

/** Draw `s` (as `pdfText` gives it) from `x`, run by run, each in the font that has its glyphs. */
export function drawPdfText(page: PDFPage, fonts: PdfFonts, s: string, o: { x: number; y: number; size: number; font: PDFFont; color: Color }): void {
  let x = o.x;
  for (const r of runs(s, o.font, fonts)) {
    page.drawText(r.text, { ...o, x, font: r.font });
    x += r.font.widthOfTextAtSize(r.text, o.size);
  }
}

/** The locale with Latin digits, so amounts and dates on a PDF are readable whatever the locale's own digits are. */
export function latinDigits(locale: string): string {
  return new Intl.Locale(locale, { numberingSystem: "latn" }).toString();
}

/** Amounts as a PDF can draw them: Latin digits, and the currency's ISO code where the font has no symbol for it ("KWD 2.125"). */
export function pdfMoney(money: MoneyFormat): (amount: number) => string {
  const fmt = { currency: money.currency, locale: latinDigits(money.locale) };
  return (amount) => {
    const s = pdfText(formatMoney(amount, fmt));
    return s.includes("?") ? pdfText(formatMoney(amount, fmt, { currencyDisplay: "code" })) : s;
  };
}

/** A date and time as a PDF can draw it: the locale's own style with Latin digits, else "2026-01-01 00:00" in the zone. */
export function pdfDateTime(iso: string, locale: string, timeZone: string): string {
  const d = new Date(iso);
  const s = pdfText(d.toLocaleString(latinDigits(locale), { timeZone, dateStyle: "medium", timeStyle: "short" }));
  if (!s.includes("?")) return s;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Save a PDF: the embedded fonts are subset and written with their own widths. */
export async function savePdf(pdf: PDFDocument): Promise<Uint8Array> {
  return pdf.save({ useObjectStreams: false });
}
