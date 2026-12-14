import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { INSTRUMENT_SANS_REGULAR, INSTRUMENT_SANS_SEMIBOLD } from "../src/lib/pdf-fonts.generated.js";

/**
 * A TrueType font's advance widths, read straight from its own tables (cmap, hmtx, hhea, head) with no font library:
 * the width of `s` at `size`, to check the PDFs' layout against something other than the code that laid it out.
 */
function advances(ttf: Buffer): (s: string, size: number) => number {
  const tables = new Map<string, number>();
  for (let i = 0; i < ttf.readUInt16BE(4); i++) tables.set(ttf.toString("latin1", 12 + i * 16, 16 + i * 16), ttf.readUInt32BE(20 + i * 16));
  const unitsPerEm = ttf.readUInt16BE(tables.get("head")! + 18);
  const metrics = ttf.readUInt16BE(tables.get("hhea")! + 34);
  const hmtx = tables.get("hmtx")!;
  const cmap = tables.get("cmap")!;
  const glyphs = new Map<number, number>();
  for (let i = 0; i < ttf.readUInt16BE(cmap + 2); i++) {
    const at = cmap + ttf.readUInt32BE(cmap + 8 + i * 8);
    if (ttf.readUInt16BE(at) === 12)
      for (let g = 0; g < ttf.readUInt32BE(at + 12); g++) {
        const [lo, hi, first] = [0, 4, 8].map((o) => ttf.readUInt32BE(at + 16 + g * 12 + o));
        for (let cp = lo!; cp <= hi!; cp++) glyphs.set(cp, first! + cp - lo!);
      }
    else if (ttf.readUInt16BE(at) === 4) {
      const n = ttf.readUInt16BE(at + 6) / 2;
      for (let k = 0; k < n; k++) {
        const end = ttf.readUInt16BE(at + 14 + k * 2), start = ttf.readUInt16BE(at + 16 + n * 2 + k * 2);
        const delta = ttf.readInt16BE(at + 16 + n * 4 + k * 2), rangeAt = at + 16 + n * 6 + k * 2, range = ttf.readUInt16BE(rangeAt);
        for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
          const raw = range ? ttf.readUInt16BE(rangeAt + range + (cp - start) * 2) : cp;
          if (!glyphs.has(cp) && raw) glyphs.set(cp, (raw + delta) & 0xffff);
        }
      }
    }
  }
  const advance = (g: number) => ttf.readUInt16BE(hmtx + Math.min(g, metrics - 1) * 4);
  return (s, size) => [...s].reduce((w, ch) => w + advance(glyphs.get(ch.codePointAt(0)!) ?? 0), 0) * (size / unitsPerEm);
}

/** Widths in each face the PDFs embed, by the name of the font a run is drawn in. */
export const fontWidths = {
  regular: advances(Buffer.from(INSTRUMENT_SANS_REGULAR, "base64")),
  semibold: advances(Buffer.from(INSTRUMENT_SANS_SEMIBOLD, "base64")),
  cjk: advances(brotliDecompressSync(readFileSync(join(import.meta.dirname, "../src/lib/pdf-cjk-font.ttf.br")))),
};
/** The width of a run a PDF draws, in the face its font resource names. */
export const runWidth = (r: { text: string; size: number; font: string }) => (r.font.includes("SansCJK") ? fontWidths.cjk : r.font.includes("SemiBold") ? fontWidths.semibold : fontWidths.regular)(r.text, r.size);
