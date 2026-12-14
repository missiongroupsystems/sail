import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { InvoiceDocument } from "../src/services/documents.js";
import { invoiceDocument } from "./fixtures/invoice-documents.js";
import { pdfStrings } from "./pdf-strings.js";

/**
 * One stored document gives the same bytes and the same text, whatever the process rendered before it. The CJK face maps
 * some characters to one glyph (U+301C and U+FF5E both to the wave dash's): the text a PDF reads back with is the
 * document's own, not that of an earlier document that reached the glyph first.
 */
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
function withItem(name: string): InvoiceDocument {
  const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
  doc.lines[0] = { ...doc.lines[0]!, name };
  return doc;
}
const WAVE = withItem("ラーメン 〜限定〜");
const FULLWIDTH = withItem("ラーメン ～限定～");

/** The bytes a process that has rendered nothing else gives: the modules, and so the face, loaded afresh. */
async function fresh(doc: InvoiceDocument): Promise<string> {
  vi.resetModules();
  const { renderInvoicePdf } = await import("../src/services/documents.js");
  return sha(await renderInvoicePdf(doc));
}

describe("a document's PDF does not depend on what was rendered before it", () => {
  it("the same bytes and text in either order, and when rendered at once", async () => {
    const reference = { wave: await fresh(WAVE), fullwidth: await fresh(FULLWIDTH) };
    vi.resetModules();
    const { renderInvoicePdf } = await import("../src/services/documents.js");
    const wave = await renderInvoicePdf(WAVE);
    expect((await pdfStrings(wave)).join("")).toContain("〜限定〜");
    expect(sha(wave)).toBe(reference.wave);
    expect(sha(await renderInvoicePdf(FULLWIDTH))).toBe(reference.fullwidth);
    expect(sha(await renderInvoicePdf(WAVE))).toBe(reference.wave);
    const fullwidth = await renderInvoicePdf(FULLWIDTH);
    expect((await pdfStrings(fullwidth)).join("")).toContain("～限定～");
    const both = await Promise.all([FULLWIDTH, WAVE, FULLWIDTH, WAVE, WAVE, FULLWIDTH].map(async (d) => sha(await renderInvoicePdf(d))));
    expect(both).toEqual([reference.fullwidth, reference.wave, reference.fullwidth, reference.wave, reference.wave, reference.fullwidth]);
  });

  it("does not use a layout engine or glyphs cached on the shared parsed face", async () => {
    const reference = await fresh(FULLWIDTH);
    vi.resetModules();
    const { loadCjkFace } = await import("../src/lib/pdf-text.js");
    const { renderInvoicePdf } = await import("../src/services/documents.js");
    // Laying out text on the shared face caches its engine there, with the wave dash's glyph reached through U+301C.
    ((await loadCjkFace()).font as unknown as { layout(s: string): unknown }).layout("〜");
    const fullwidth = await renderInvoicePdf(FULLWIDTH);
    expect((await pdfStrings(fullwidth)).join("")).toContain("～限定～");
    expect(sha(fullwidth)).toBe(reference);
  });
});
