import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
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
export const CJK = /[\u3000-\u303f\u3040-\u30ff\u3130-\u318f\u31f0-\u31ff\u4e00-\u9fff\uac00-\ud7a3\uff01-\uffef]/;
/**
 * The CJK face: a file next to this module in the source and next to the bundle in dist/ (tsup.config.ts copies it), so
 * no process carries it until a document needs it. A bundle that inlines this module copies it too (docs/extensions.md).
 */
export const CJK_FONT_FILE = new URL("./pdf-cjk-font.ttf.br", import.meta.url);

/** At start-up (the app role): the CJK face's file is where the PDFs will read it. Checks it is there; reads nothing. */
export function assertCjkFontFile(): void {
  if (!existsSync(CJK_FONT_FILE)) throw new Error(`PDF font missing: ${fileURLToPath(CJK_FONT_FILE)} (copy packages/server/src/lib/pdf-cjk-font.ttf.br next to the bundle; docs/extensions.md)`);
}

type Face = { bytes: Uint8Array; font: Coverage };
let cjkFace: Promise<Face> | undefined;
/** The CJK face, read, decompressed and parsed once, on first use; after any failure the next document tries again. */
export function loadCjkFace(): Promise<Face> {
  return (cjkFace ??= readFile(CJK_FONT_FILE)
    .then((br) => {
      const bytes = brotliDecompressSync(br);
      return { bytes, font: fontkit.create(bytes) as unknown as Coverage };
    })
    .catch((e: unknown) => {
      cjkFace = undefined;
      throw new Error(`Could not read the PDF font ${fileURLToPath(CJK_FONT_FILE)}`, { cause: e });
    }));
}

/**
 * Text the embedded fonts can draw: look-alikes for the few characters Instrument Sans lacks, bidi marks dropped, CJK
 * characters kept when `fonts` has the CJK face, else "?".
 */
export function pdfText(s: string, fonts?: PdfFonts): string {
  let out = "";
  // NFC: Korean typed as separate jamo (NFD) becomes the syllables the face holds; composed Latin accents are unchanged.
  for (const ch of s.normalize("NFC").replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\u2009\u202f]/g, "\u00a0").replace(/\uffe5/g, "\u00a5")) {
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
  // NFC first: Korean stored as separate jamo is CJK text only once composed into the syllables.
  if (!CJK.test((JSON.stringify(content) ?? "").normalize("NFC"))) return { font, bold };
  const face = await loadCjkFace();
  // pdf-lib parses the bytes it is given with fontkit.create on every embed, the whole 8.9 MB face for each document:
  // this hands it the face parsed once. The face's glyph objects remember the character that first reached them, which
  // the PDF's text is read back with (U+301C and U+FF5E share one glyph): each document gets a view of the parsed face
  // with its own glyphs and layout engine, so its bytes never depend on what was rendered before it. The engine is
  // fontkit's lazily cached getter, taken from the class, so a view never inherits one cached on the shared face.
  let cls = Object.getPrototypeOf(face.font) as object;
  while (!Object.hasOwn(cls, "_layoutEngine")) cls = Object.getPrototypeOf(cls) as object;
  const engine = { ...Object.getOwnPropertyDescriptor(cls, "_layoutEngine"), configurable: true };
  const own = () => Object.create(face.font, { _glyphs: { value: {}, writable: true }, _layoutEngine: engine }) as object;
  pdf.registerFontkit({ create: (b: Uint8Array) => (b === face.bytes ? own() : fontkit.create(b)) } as unknown as typeof fontkit);
  return { font, bold, cjk: { font: await pdf.embedFont(face.bytes, { subset: true, customName: "SAILAC+SansCJK-Regular" }), coverage: face.font } };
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
