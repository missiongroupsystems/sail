// A failed read of the PDFs' CJK font fails that document only: the next one reads it again.
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ failNext: "read" as "read" | "corrupt" | false, count: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const readFile = (...args: Parameters<typeof fs.readFile>) => {
    reads.count++;
    const fail = reads.failNext;
    reads.failNext = false;
    if (!fail) return fs.readFile(...args);
    // Bytes read whole that are not the font: decompressing them fails.
    if (fail === "corrupt") return Promise.resolve(Buffer.from("not brotli"));
    return Promise.reject(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }));
  };
  return { ...fs, readFile, default: { ...fs, readFile } };
});

const { embedPdfFonts } = await import("../src/lib/pdf-text.js");

describe("loading the CJK face", () => {
  it("after a failed read, the next document reads the font again, and later ones reuse it", async () => {
    // Outcomes as text: a failure message must not print the fonts (megabytes) it got instead.
    const embed = async (s: string) => embedPdfFonts(await PDFDocument.create(), s).then((f) => (f.cjk ? "CJK face" : "no CJK face"), (e: Error) => e.message);
    expect(await embed("漢")).toMatch(/^Could not read the PDF font .*pdf-cjk-font\.ttf\.br$/);
    expect(await embed("漢")).toBe("CJK face");
    expect(await embed("字")).toBe("CJK face");
    expect(reads.count).toBe(2);
  });

  it("after a file that fails to decompress, the next document reads it again", async () => {
    reads.count = 0;
    vi.resetModules();
    const { embedPdfFonts } = await import("../src/lib/pdf-text.js");
    reads.failNext = "corrupt";
    const embed = async (s: string) => embedPdfFonts(await PDFDocument.create(), s).then((f) => (f.cjk ? "CJK face" : "no CJK face"), (e: Error) => e.message);
    expect(await embed("漢")).toMatch(/^Could not read the PDF font /);
    expect(await embed("漢")).toBe("CJK face");
    expect(reads.count).toBe(2);
  });
});
