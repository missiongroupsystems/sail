import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, type PDFFont } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { embedPdfFonts, pdfText } from "../src/lib/pdf-text.js";
import { renderInvoicePdf } from "../src/services/documents.js";
import { CREDIT_NOTE_EXTRA, invoiceDocument } from "./fixtures/invoice-documents.js";
import { pdfTextRuns, type PdfTextRun } from "./pdf-strings.js";

/**
 * The seller's name heads a tax invoice or credit note, in the left column beside the title. A registered company name
 * can be long: it wraps within its column at word boundaries, clear of the title column and the page edge, and every
 * line after it moves down. A short name prints on one line exactly as before (the stored golden PDFs).
 */
const PAGE_WIDTH = 595.28;
const MARGIN = 48;
const NAME_59 = "Harbour Quay Hospitality and Restaurants Holdings Pte. Ltd.";
// 200 characters, ending in one word wider than the column on its own, which breaks between characters.
const NAME_200 = "The Harbour Quay Waterfront Dining Hospitality and Restaurant Group Holdings Private Limited of the Republic of Singapore HarbourQuayWaterfrontDiningHospitalityRestaurantGroupHoldingsInternationalLtds";
const golden = JSON.parse(readFileSync(new URL("./golden/invoice-pdf.json", import.meta.url), "utf8")) as Record<string, string>;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

let fonts: { font: PDFFont; bold: PDFFont };
beforeAll(async () => {
  fonts = await embedPdfFonts(await PDFDocument.create());
});

type Box = { left: number; right: number; bottom: number; top: number };
/** The box a run's glyphs occupy, measured with the embedded font it was drawn in. */
const box = (r: PdfTextRun): Box => {
  const f = r.bold ? fonts.bold : fonts.font;
  return { left: r.x, right: r.x + f.widthOfTextAtSize(pdfText(r.text), r.size), bottom: r.y - f.heightAtSize(r.size, { descender: true }) + f.heightAtSize(r.size, { descender: false }), top: r.y + f.heightAtSize(r.size, { descender: false }) };
};
const intersects = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.bottom < b.top && b.bottom < a.top;

async function layout(name: string, kind: "TAX INVOICE" | "CREDIT NOTE") {
  const runs = await pdfTextRuns(await renderInvoicePdf(invoiceDocument(name), kind, kind === "CREDIT NOTE" ? CREDIT_NOTE_EXTRA : {}));
  // The name's lines are the bold 16pt runs on the left; the title column is everything right-aligned at the margin.
  const nameLines = runs.filter((r) => r.bold && r.size === 16 && r.x === MARGIN);
  const titleColumn = runs.filter((r) => r.x > PAGE_WIDTH / 2 && r.y > 700);
  return { runs, nameLines, titleColumn };
}

describe("the seller's name on a tax invoice and a credit note", () => {
  for (const kind of ["TAX INVOICE", "CREDIT NOTE"] as const)
    for (const name of [NAME_59, NAME_200])
      it(`${kind}: a ${name.length}-character name wraps clear of the title and the page edge, and the lines after it sit below it`, async () => {
        expect(name.length).toBe(name === NAME_59 ? 59 : 200);
        const { runs, nameLines, titleColumn } = await layout(name, kind);
        expect(titleColumn.map((r) => r.text)).toContain(kind);
        // Every word is drawn, in order, and nothing is lost to the wrap.
        expect(nameLines.map((r) => r.text).join(" ").replace(/\s+/g, "")).toBe(name.replace(/\s+/g, ""));
        expect(nameLines.length).toBeGreaterThan(1);
        const title = box(titleColumn.find((r) => r.text === kind)!);
        for (const line of nameLines) {
          const b = box(line);
          expect(b.right, line.text).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN);
          // A clear gap before the left edge of the widest thing in the title column, on every line.
          for (const t of titleColumn) expect(intersects(b, box(t)), `${line.text} / ${t.text}`).toBe(false);
          expect(b.right, line.text).toBeLessThan(title.left - 12);
        }
        // Lines step down without overlapping each other.
        for (let i = 1; i < nameLines.length; i++) expect(box(nameLines[i]!).top).toBeLessThanOrEqual(box(nameLines[i - 1]!).bottom);
        // Everything else drawn on the left (outlet name, address, registration numbers, the order line, the table) is below the last name line.
        const last = box(nameLines.at(-1)!);
        const others = runs.filter((r) => !nameLines.includes(r) && !titleColumn.includes(r));
        expect(others.length).toBeGreaterThan(5);
        for (const r of others) expect(box(r).top, r.text).toBeLessThanOrEqual(last.bottom);
        // The outlet name is the next line, under the name.
        expect(others[0]!.text).toBe("Quay");
        // The whole document stays on the page.
        for (const r of runs) expect(box(r).bottom, r.text).toBeGreaterThan(0);
      });

  it("a short name prints on one line, and the document is byte for byte the stored golden PDF", async () => {
    expect(sha(await renderInvoicePdf(invoiceDocument("Alpha")))).toBe(golden["invoice Alpha"]);
    expect(sha(await renderInvoicePdf(invoiceDocument("Harbour Quay Pte. Ltd.")))).toBe(golden["invoice Harbour Quay Pte. Ltd."]);
    expect(sha(await renderInvoicePdf(invoiceDocument("Harbour Quay Pte. Ltd."), "CREDIT NOTE", CREDIT_NOTE_EXTRA))).toBe(golden["credit note Harbour Quay Pte. Ltd."]);
    const { nameLines } = await layout("Harbour Quay Pte. Ltd.", "TAX INVOICE");
    expect(nameLines.map((r) => r.text)).toEqual(["Harbour Quay Pte. Ltd."]);
  });
});
