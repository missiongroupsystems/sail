import { createHash } from "node:crypto";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";

/**
 * The strings a PDF draws, in order, as Unicode: each `Tj` decoded through the ToUnicode map of the font set by the
 * `Tf` before it. The documents embed a subset font (Identity-H, two-byte glyph codes), so the bytes alone say nothing.
 */
export async function pdfStrings(bytes: Uint8Array): Promise<string[]> {
  return (await pdfTextRuns(bytes)).map((r) => r.text);
}

/** A string a PDF draws, with where it is drawn: its font (bold or regular, and its resource name), its size, its baseline origin and its page (from 0). */
export type PdfTextRun = { text: string; bold: boolean; font: string; size: number; x: number; y: number; page: number };

/** Each string a PDF draws, in order, with its font, size and position (from the `Tf` and `Tm` before its `Tj`). */
export async function pdfTextRuns(bytes: Uint8Array): Promise<PdfTextRun[]> {
  const pdf = await PDFDocument.load(bytes);
  const out: PdfTextRun[] = [];
  const raw = (s: unknown) => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString("latin1");
  for (const [index, page] of pdf.getPages().entries()) {
    const fonts = page.node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
    const maps = new Map<string, Map<number, string>>();
    for (const [name, ref] of fonts?.entries() ?? []) {
      const dict = pdf.context.lookup(ref as PDFRef, PDFDict);
      const tu = dict.lookup(PDFName.of("ToUnicode"));
      const map = new Map<number, string>();
      if (tu) {
        const cmap = raw(tu);
        const hex = (h: string) => String.fromCodePoint(...(h.match(/.{4}/g) ?? []).map((x) => parseInt(x, 16)));
        for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(m[1]!, 16), hex(m[2]!));
        for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
          for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
            const [lo, hi, start] = [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
            for (let c = lo; c <= hi; c++) map.set(c, String.fromCodePoint(start + c - lo));
          }
      }
      maps.set(name.asString(), map);
    }
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents];
    let current = new Map<number, string>();
    let font = { bold: false, font: "", size: 0 };
    let at = { x: 0, y: 0 };
    for (const s of streams) {
      for (const m of raw(s).matchAll(/(\/[\w.+-]+) ([\d.]+) Tf|[-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) Tm|<([0-9A-Fa-f]*)> Tj/g)) {
        if (m[1]) {
          current = maps.get(m[1]) ?? new Map();
          font = { bold: /semibold|bold/i.test(m[1]), font: m[1].slice(1), size: Number(m[2]) };
        } else if (m[3]) at = { x: Number(m[3]), y: Number(m[4]) };
        else out.push({ text: (m[5]!.match(/.{4}/g) ?? []).map((g) => current.get(parseInt(g, 16)) ?? "�").join(""), ...font, ...at, page: index });
      }
    }
  }
  return out;
}

/** The fonts a PDF embeds a font file for, by name ("SAILAA+InstrumentSans-Regular"). */
export async function pdfEmbeddedFonts(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of("Type")) !== PDFName.of("FontDescriptor")) continue;
    if (obj.get(PDFName.of("FontFile2")) || obj.get(PDFName.of("FontFile3"))) out.push(obj.lookup(PDFName.of("FontName"), PDFName).decodeText());
  }
  return out.sort();
}

/**
 * A fingerprint of what a PDF draws, apart from its images and dates: every page's content stream and every embedded
 * font file. A QR sheet's codes (images) differ on every run; what is drawn around them, and in which fonts, does not.
 */
export async function pdfDrawing(bytes: Uint8Array): Promise<string> {
  const pdf = await PDFDocument.load(bytes);
  const hash = createHash("sha256");
  for (const page of pdf.getPages()) {
    const contents = page.node.Contents();
    for (const s of contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents]) hash.update(decodePDFRawStream(s as PDFRawStream).decode());
  }
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of("Type")) !== PDFName.of("FontDescriptor")) continue;
    hash.update(obj.lookup(PDFName.of("FontName"), PDFName).decodeText());
    const file = obj.lookup(PDFName.of("FontFile2")) ?? obj.lookup(PDFName.of("FontFile3"));
    if (file) hash.update(decodePDFRawStream(file as PDFRawStream).decode());
  }
  return hash.digest("hex");
}
