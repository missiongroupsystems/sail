import { describe, expect, it } from "vitest";
import { renderInvoicePdf } from "../src/services/documents.js";
import { dailySummaryPdf } from "../src/services/reports.js";
import { dailySummary } from "./fixtures/daily-summary.js";
import { invoiceDocument } from "./fixtures/invoice-documents.js";
import { pdfTextRuns, type PdfTextRun } from "./pdf-strings.js";

/**
 * A long invoice or daily summary runs to more pages rather than off the foot of the first: each row and the totals stand
 * above the bottom margin, the item columns' header is repeated, and the pages are numbered.
 */
const IDEOGRAPHS = "一二三四五六七八九十百千万甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥春夏秋冬東西南北";
const CJK_NAME = "港湾特製海鮮ラーメン大盛り味玉チャーシュー追加白髪ねぎ別皿スープ多め";

/** Every run below `margin` is the footer (on the last page only) or the page's number; the rest stands above it. */
function expectClearOfFoot(runs: PdfTextRun[], margin: number, footer: string[]) {
  const pages = Math.max(...runs.map((r) => r.page)) + 1;
  for (const r of runs.filter((r) => r.y < margin)) {
    if (r.text === `Page ${r.page + 1} of ${pages}`) continue;
    expect(footer, `${r.text} at ${r.y} on page ${r.page + 1}`).toContain(r.text);
    expect(r.page).toBe(pages - 1);
  }
  for (let p = 0; p < pages; p++) expect(runs.filter((r) => r.page === p && r.text === `Page ${p + 1} of ${pages}`)).toHaveLength(1);
  return pages;
}

/** The totals block, from Subtotal to Paid, on one page with Total and its amount. */
function expectTotalsTogether(runs: PdfTextRun[], total: string) {
  const at = (text: string) => runs.find((r) => r.text === text)!;
  const pages = new Set([at("Subtotal"), at("Total"), at(total), at("Paid")].map((r) => r.page));
  expect(pages.size).toBe(1);
}

describe("long documents run to more pages", () => {
  it("an invoice with 40 long CJK items", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.lines = [...IDEOGRAPHS.slice(0, 40)].map((c) => ({ quantity: 1, name: `${c}${CJK_NAME}`, unit_price: 100, amount: 100, modifiers: [{ name: `${c}大盛り追加`, price: 0 }] }));
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const pages = expectClearOfFoot(runs, 84, doc.footer_lines!);
    expect(pages).toBe(3);
    expect(runs.filter((r) => r.text === "Qty").map((r) => r.page)).toEqual([0, 1, 2]);
    const items = runs.filter((r) => r.x === 90 && r.size === 10).map((r) => r.text).join("");
    for (const l of doc.lines) expect(items).toContain(l.name);
    expectTotalsTogether(runs, "$34.65");
  });

  it("an invoice with 60 long Latin items", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.lines = Array.from({ length: 60 }, (_, i) => ({ quantity: 1, name: `Slow-braised beef short rib number ${i + 1} with charred spring onions, pickled shallots and a smoked bone-marrow jus`, unit_price: 100, amount: 100, modifiers: [] }));
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const pages = expectClearOfFoot(runs, 84, doc.footer_lines!);
    expect(pages).toBe(3);
    expect(runs.filter((r) => r.text === "Qty").map((r) => r.page)).toEqual([0, 1, 2]);
    const items = runs.filter((r) => r.x === 90 && r.size === 10).map((r) => r.text).join(" ");
    for (const l of doc.lines) expect(items).toContain(l.name);
    expectTotalsTogether(runs, "$34.65");
  });

  it("totals that do not fit below the last row move to the next page whole", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    // As many one-line rows as leave room for a few rows of the totals block, but not all of it.
    doc.lines = Array.from({ length: 41 }, (_, i) => ({ quantity: 1, name: `Iced tea ${i + 1}`, unit_price: 100, amount: 100, modifiers: [] }));
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    expect(expectClearOfFoot(runs, 84, doc.footer_lines!)).toBe(2);
    const last = runs.find((r) => r.text === "Iced tea 41")!;
    expect(last.page).toBe(0);
    // Subtotal would have stood above the margin on the first page; Paid would not.
    expect([last.y - 4 - 16 - 14 >= 84, last.y - 4 - 16 - 14 * 7 >= 84]).toEqual([true, false]);
    expect(runs.find((r) => r.text === "Subtotal")!.page).toBe(1);
    expectTotalsTogether(runs, "$34.65");
  });

  it("a daily summary with many tenders", async () => {
    const input = dailySummary({ outlet: "Harbour Quay", tender: "Cash", tax: "GST 10%" });
    input.z.tenders = Array.from({ length: 40 }, (_, i) => ({ ...input.z.tenders[0]!, tender: `Voucher ${i + 1}` }));
    const runs = await pdfTextRuns(await dailySummaryPdf(input));
    expect(expectClearOfFoot(runs, 60, [])).toBe(2);
    for (let i = 1; i <= 40; i++) expect(runs.some((r) => r.text === `Voucher ${i} (3)`)).toBe(true);
    expect(runs.some((r) => r.text === "dine_in (3)")).toBe(true);
  });
});
