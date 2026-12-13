import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { embedPdfFonts, pdfText, pdfTextWidth, type PdfFonts } from "../src/lib/pdf-text.js";
import { renderInvoicePdf, type InvoiceDocument } from "../src/services/documents.js";
import { dailySummaryPdf } from "../src/services/reports.js";
import { dailySummary } from "./fixtures/daily-summary.js";
import { invoiceDocument } from "./fixtures/invoice-documents.js";
import { pdfEmbeddedFonts, pdfTextRuns, type PdfTextRun } from "./pdf-strings.js";

/**
 * Chinese, Japanese and Korean names on the PDFs: drawn in the embedded CJK face, run by run where Instrument Sans has
 * no glyph, and measured in the font each run is drawn with. A document with no CJK text embeds no CJK face and is the
 * same, byte for byte, as before there was one.
 */
const LATIN = ["SAILAA+InstrumentSans-Regular", "SAILAB+InstrumentSans-SemiBold"];
const CJK_FONT = "SAILAC+SansCJK-Regular";

let fonts: PdfFonts;
beforeAll(async () => {
  fonts = await embedPdfFonts(await PDFDocument.create(), "漢");
});

/** An invoice whose seller, outlet, guest, items, options, tender and tax have Chinese, Japanese and Korean names. */
function cjkInvoice(seller = "株式会社 港湾ダイニング"): InvoiceDocument {
  const doc = invoiceDocument(seller);
  doc.header.outlet_name = "港湾店";
  doc.header.customer_ref = { name: "김민준" } as InvoiceDocument["header"]["customer_ref"];
  doc.lines = [
    { quantity: 2, name: "牛肉面", unit_price: 1600, amount: 3400, modifiers: [{ name: "加辣", price: 200, unit_price: 100 }] },
    { quantity: 1, name: "ラーメン Ramen", unit_price: 450, amount: 450, modifiers: [{ name: "大盛り", price: 0 }] },
    { quantity: 1, name: "김치찌개", unit_price: 0, amount: 0, modifiers: [{ name: "곱빼기", price: 0 }] },
  ];
  doc.payments = [{ tender: "現金", amount: 3465, tip: 300 }];
  doc.totals.taxes = [{ name: "消費税 9%", bps: 900, amount: 286 }];
  return doc;
}

const widthOf = (r: PdfTextRun) => pdfTextWidth(fonts, r.text, r.size, r.font.includes("SemiBold") ? fonts.bold : r.font.includes("SansCJK") ? fonts.cjk!.font : fonts.font);
/** The PDF's text a line at a time: the runs drawn one after another on one baseline, joined. */
async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const out: { y: number; text: string }[] = [];
  for (const r of await pdfTextRuns(bytes)) {
    const last = out.at(-1);
    if (last?.y === r.y) last.text += r.text;
    else out.push({ y: r.y, text: r.text });
  }
  return out.map((l) => l.text);
}
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** A daily summary's bytes with its creation and modification dates (the time it was rendered) blanked. */
const undated = (b: Uint8Array) => sha(Buffer.from(Buffer.from(b).toString("latin1").replace(/\/(CreationDate|ModDate) \(D:[^)]*\)/g, "/$1 ()"), "latin1"));

describe("Chinese, Japanese and Korean text on the PDFs", () => {
  it("an invoice embeds the CJK face and its text holds every name as stored", async () => {
    const bytes = await renderInvoicePdf(cjkInvoice(), "CREDIT NOTE", { credit_note_no: "CN-000007", original_invoice_no: "INV-000042", reason: "退货" });
    expect(await pdfEmbeddedFonts(bytes)).toEqual([...LATIN, CJK_FONT]);
    const lines = await pdfLines(bytes);
    for (const s of ["株式会社 港湾ダイニング", "港湾店", "Order P-0042 · Bill 1 · Table 12 · 김민준", "牛肉面", "+ 加辣 $1.00", "ラーメン Ramen", "+ 大盛り", "김치찌개", "+ 곱빼기", "現金", "消費税 9% (included)", "Reason: 退货"]) expect(lines.join("\n")).toContain(s);
    expect(lines.join("")).not.toContain("?");
  });

  it("a daily summary embeds the CJK face and its text holds the outlet, tender and tax names", async () => {
    const bytes = await dailySummaryPdf(dailySummary({ outlet: "港湾店", tender: "現金 현금", tax: "消費税" }));
    expect(await pdfEmbeddedFonts(bytes)).toEqual([...LATIN, CJK_FONT]);
    const lines = await pdfLines(bytes);
    for (const s of ["港湾店Daily summary · 2026-03-04", "現金 현금 (3)¥4,400", "Of which 消費税¥400", "消費税 due¥350"]) expect(lines).toContain(s);
    expect(lines.join("")).not.toContain("?");
  });

  it("Latin text keeps Instrument Sans in a run of its own, and each run starts where the one before it ends", async () => {
    const runs = await pdfTextRuns(await renderInvoicePdf(cjkInvoice()));
    const item = runs.findIndex((r) => r.text === "ラーメン");
    const [cjk, latin] = [runs[item]!, runs[item + 1]!];
    expect(cjk.font).toMatch(/SansCJK/);
    expect(latin).toMatchObject({ text: " Ramen", y: cjk.y, size: cjk.size });
    expect(latin.font).toMatch(/^InstrumentSans-Regular/);
    expect(latin.x).toBeCloseTo(cjk.x + fonts.cjk!.font.widthOfTextAtSize("ラーメン", cjk.size), 3);
    // An amount right-aligned after a CJK label ends at the column's edge, as a Latin one does.
    const tax = runs.findIndex((r) => r.text === "消費税");
    const label = runs.slice(tax, tax + 2);
    expect(label.map((r) => r.text).join("")).toBe("消費税 9% (included)");
    expect(label[1]!.x).toBeCloseTo(label[0]!.x + widthOf(label[0]!), 3);
    const total = runs.find((r) => r.y === label[0]!.y && r.x > 400)!;
    expect(total.x + widthOf(total)).toBeCloseTo(547, 3);
  });

  it("a long CJK seller name wraps between characters, each line measured in the CJK face, clear of the title column", async () => {
    const name = "港湾ダイニング株式会社東京本店海鮮料理部門国際事業本部第二営業所";
    const runs = await pdfTextRuns(await renderInvoicePdf(cjkInvoice(name)));
    const lines = runs.filter((r) => r.size === 16 && r.x === 48);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((r) => r.text).join("")).toBe(name);
    const titleLeft = Math.min(...runs.filter((r) => r.x > 300 && r.y > 700).map((r) => r.x));
    for (const line of lines) {
      expect(line.font).toMatch(/SansCJK/);
      // Measured in Instrument Sans, whose stand-in glyph is narrower, the lines would run into the title column.
      expect(line.x + widthOf(line), line.text).toBeLessThan(titleLeft - 12);
    }
    // The lines are full: one more character would not have fitted.
    const [first, second] = lines;
    expect(first!.x + pdfTextWidth(fonts, first!.text + second!.text[0], 16, fonts.bold)).toBeGreaterThan(titleLeft - 24);
  });

  it("a tax note with no spaces wraps within the totals column", async () => {
    const doc = cjkInvoice();
    doc.tax_note = "表示価格には消費税が含まれております。軽減税率の対象品目には印が付いております。";
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const note = runs.filter((r) => r.size === 8 && r.x === 340);
    expect(note.length).toBeGreaterThan(1);
    expect(note.map((r) => r.text).join("")).toBe(doc.tax_note);
    for (const line of note) expect(line.x + widthOf(line), line.text).toBeLessThanOrEqual(547);
  });

  it("characters neither font has still print as ?", () => {
    expect(pdfText("牛肉面 مرحبا", fonts)).toBe("牛肉面 ?????");
    expect(pdfText("牛肉面")).toBe("???");
  });

  it("a Latin-only document embeds no CJK face and is byte for byte as before", async () => {
    const invoice = await renderInvoicePdf(invoiceDocument("Harbour Quay Pte. Ltd."));
    expect(await pdfEmbeddedFonts(invoice)).toEqual(LATIN);
    // Rendered from the same documents before CJK text could be drawn (the invoice's is test/golden/invoice-pdf.json's).
    expect(sha(invoice)).toBe("befbe6772de9c922890c6a6a43fb4ed476cd73372a86d6cb589780ae159fdc74");
    const report = await dailySummaryPdf(dailySummary({ outlet: "Harbour Quay", tender: "Cash", tax: "GST 10%" }));
    expect(await pdfEmbeddedFonts(report)).toEqual(LATIN);
    expect(undated(report)).toBe("94e471cffc9f612b74062848d1757f5ffb310aa855afbb298f703662ce10fd51");
  });
});
