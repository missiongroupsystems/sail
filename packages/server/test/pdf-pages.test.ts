import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderInvoicePdf } from "../src/services/documents.js";
import { dailySummaryPdf } from "../src/services/reports.js";
import { dailySummary } from "./fixtures/daily-summary.js";
import fontkit from "@pdf-lib/fontkit";
import { INSTRUMENT_SANS_REGULAR } from "../src/lib/pdf-fonts.generated.js";
import { CREDIT_NOTE_EXTRA, invoiceDocument } from "./fixtures/invoice-documents.js";
import { pdfTextRuns, type PdfTextRun } from "./pdf-strings.js";

/**
 * A long invoice or daily summary runs to more pages rather than off the foot of the first: each row and the totals stand
 * above the bottom margin, the item columns' header is repeated, and the pages are numbered.
 */
const IDEOGRAPHS = "一二三四五六七八九十百千万甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥春夏秋冬東西南北";
const golden = JSON.parse(readFileSync(new URL("./golden/invoice-pdf.json", import.meta.url), "utf8")) as Record<string, string>;
const CJK_NAME = "港湾特製海鮮ラーメン大盛り味玉チャーシュー追加白髪ねぎ別皿スープ多め";

/**
 * Every run below `margin` is the footer (on the last page only) or the page's number, "INV-000042 · Page 2 of 3", alone
 * on its line at 24; the rest stands above it, and every page holds more than the item columns' header.
 */
function expectClearOfFoot(runs: PdfTextRun[], margin: number, footer: string[], label = "INV-000042") {
  const pages = Math.max(...runs.map((r) => r.page)) + 1;
  const numbers = new Set(Array.from({ length: pages }, (_, p) => `${label} · Page ${p + 1} of ${pages}`));
  for (const r of runs.filter((r) => r.y < margin)) {
    if (numbers.has(r.text)) {
      expect(r.y).toBe(24);
      continue;
    }
    expect(footer, `${r.text} at ${r.y} on page ${r.page + 1}`).toContain(r.text);
    expect(r.page).toBe(pages - 1);
    if (pages > 1) expect(r.y, r.text).toBeGreaterThanOrEqual(36);
  }
  for (let p = 0; p < pages; p++) {
    expect(runs.filter((r) => r.page === p && r.text === `${label} · Page ${p + 1} of ${pages}`)).toHaveLength(pages > 1 ? 1 : 0);
    expect(runs.filter((r) => r.page === p && r.y >= margin && !["Qty", "Item", "Unit", "Amount"].includes(r.text)).length, `page ${p + 1}`).toBeGreaterThan(0);
  }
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
    expect(expectClearOfFoot(runs, 60, [], "Daily summary · 2026-03-04")).toBe(2);
    for (let i = 1; i <= 40; i++) expect(runs.some((r) => r.text === `Voucher ${i} (3)`)).toBe(true);
    expect(runs.some((r) => r.text === "dine_in (3)")).toBe(true);
  });

  it.each([
    ["first", 0],
    ["mid-invoice", 30],
  ])("an item with 80 options, %s, flows across pages under the repeated header", async (_, before) => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    const big = { quantity: 1, name: "Tasting menu", unit_price: 9900, amount: 9900, modifiers: Array.from({ length: 80 }, (_, i) => ({ name: `Option ${i + 1}`, price: 0 })) };
    doc.lines = [...Array.from({ length: before }, (_, i) => ({ quantity: 1, name: `Iced tea ${i + 1}`, unit_price: 100, amount: 100, modifiers: [] })), big, ...doc.lines];
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const pages = expectClearOfFoot(runs, 84, doc.footer_lines!);
    for (let i = 1; i <= 80; i++) expect(runs.filter((r) => r.text === `+ Option ${i}`), `Option ${i}`).toHaveLength(1);
    // The item line, with its quantity, unit and amount, starts on the page it follows on, under its header or the row before.
    const item = runs.find((r) => r.text === "Tasting menu")!;
    expect(item.page).toBe(before ? runs.find((r) => r.text === `Iced tea ${before}`)!.page : 0);
    expect(runs.filter((r) => r.text === "$99.00" && r.page === item.page && r.y === item.y)).toHaveLength(2);
    // Its options continue on the next page, under the repeated header.
    const next = runs.filter((r) => r.page === item.page + 1);
    expect(next.slice(0, 4).map((r) => r.text)).toEqual(["Qty", "Item", "Unit", "Amount"]);
    expect(next[4]!.text).toMatch(/^\+ Option \d+$/);
    // Every page with rows has the header, once.
    const rows = runs.filter((r) => r.x === 90 || r.x === 100).map((r) => r.page);
    expect(runs.filter((r) => r.text === "Qty").map((r) => r.page)).toEqual([...new Set(rows)]);
    expect(pages).toBeGreaterThanOrEqual(2);
    expectTotalsTogether(runs, "$34.65");
  });

  it("a totals block of 50 payments flows across pages from below the last row", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.payments = Array.from({ length: 50 }, (_, i) => ({ tender: `Voucher ${i + 1}`, amount: 100 }));
    doc.paid_total = 5000;
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    expect(expectClearOfFoot(runs, 84, doc.footer_lines!)).toBe(2);
    // It starts on the first page, under the rows, rather than leaving the first page with only the rows.
    expect(runs.find((r) => r.text === "Subtotal")!.page).toBe(0);
    for (let i = 1; i <= 50; i++) expect(runs.filter((r) => r.text === `Voucher ${i}`), `Voucher ${i}`).toHaveLength(1);
    expect(runs.find((r) => r.text === "Paid")!.page).toBe(1);
  });

  const regular = fontkit.create(Buffer.from(INSTRUMENT_SANS_REGULAR, "base64"));
  const widthAt9 = (s: string) => (regular.layout(s).advanceWidth * 9) / regular.unitsPerEm;
  const LONG = Array.from({ length: 34 }, (_, i) => `word${i % 10}`).join(" ").slice(0, 200);
  it.each([
    ["a 4-line footer", 1, ["Thank you for dining with us", "Harbour Quay Pte. Ltd.", "1 Harbour Quay, #01-02", "Singapore 049000"]],
    ["a 4-line footer", 3, ["Thank you for dining with us", "Harbour Quay Pte. Ltd.", "1 Harbour Quay, #01-02", "Singapore 049000"]],
    ["a 200-character footer line", 1, [LONG]],
    ["a 200-character footer line", 3, [LONG]],
  ])("%s on a %i-page invoice: wrapped to the text width, clear of the rows and of the page's number", async (_, pages, footer) => {
    expect(LONG).toHaveLength(200);
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.footer_lines = footer;
    if (pages > 1) doc.lines = Array.from({ length: 110 }, (_, i) => ({ quantity: 1, name: `Iced tea ${i + 1}`, unit_price: 100, amount: 100, modifiers: [] }));
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const lines = runs.filter((r) => r.size === 9 && r.x === 48 && r.y < 84);
    expect(lines.map((r) => r.text).join(" ")).toBe(footer.join(" "));
    expect(expectClearOfFoot(runs, 84, lines.map((r) => r.text))).toBe(pages);
    for (const [i, r] of lines.entries()) {
      expect(widthAt9(r.text), r.text).toBeLessThanOrEqual(547 - 48);
      if (i) expect(lines[i - 1]!.y - r.y).toBe(12);
    }
    // Up to four lines start at 60, as before; the last stands no lower than 24, or 36 above the page's number on more
    // pages; rows stay a clear gap above the first.
    expect(lines[0]!.y).toBe(Math.max(60, (pages > 1 ? 36 : 24) + 12 * (lines.length - 1)));
    expect(lines.at(-1)!.y).toBeGreaterThanOrEqual(pages > 1 ? 36 : 24);
    const rest = runs.filter((r) => r.page === pages - 1 && !lines.includes(r) && !r.text.includes("Page"));
    expect(Math.min(...rest.map((r) => r.y))).toBeGreaterThanOrEqual(lines[0]!.y + 24);
  });

  const iced = (n: number) => Array.from({ length: n }, (_, i) => ({ quantity: 1, name: `Iced tea ${i + 1}`, unit_price: 100, amount: 100, modifiers: [] }));
  const footerOf = (n: number) => Array.from({ length: n }, (_, i) => `Footer line ${i + 1}`);
  /** The footer as drawn: the small grey lines at the text's left edge on the last page, from the first one below the totals. */
  async function withFooter(items: number, footer: string[]) {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.lines = iced(items);
    doc.footer_lines = footer;
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const pages = Math.max(...runs.map((r) => r.page)) + 1;
    const lines = runs.filter((r) => r.page === pages - 1 && r.size === 9 && r.x === 48 && r.y < 144);
    return { runs, pages, lines };
  }
  const unbroken = (n: number) => Array.from({ length: n }, (_, i) => "abcdefghij"[i % 10]).join("");
  // The 60-item invoice renders slowly: there, one footer of many lines and one unbroken line cover the same assertions.
  it.each([
    [1, [footerOf(9), footerOf(62), footerOf(200), [unbroken(8000)]]],
    [60, [footerOf(9), [unbroken(2000)]]],
  ])("a long footer on a %i-item invoice is cut at 8 lines, with the page count of an 8-line footer", async (items, footers) => {
    const eight = await withFooter(items, footerOf(8));
    expect(eight.lines.map((r) => r.text)).toEqual(footerOf(8));
    for (const footer of footers) {
      const { runs, pages, lines } = await withFooter(items, footer);
      expect(pages, `${footer.length} lines`).toBe(eight.pages);
      expect(lines).toHaveLength(8);
      expect(lines.at(-1)!.text.endsWith("\u2026")).toBe(true);
      expect(widthAt9(lines.at(-1)!.text)).toBeLessThanOrEqual(547 - 48);
      if (footer.length > 1) expect(lines.map((r) => r.text)).toEqual([...footerOf(7), "Footer line 8\u2026"]);
      expectClearOfFoot(runs, 84, lines.map((r) => r.text));
      const rest = runs.filter((r) => r.page === pages - 1 && !lines.includes(r) && !r.text.includes("Page"));
      expect(Math.min(...rest.map((r) => r.y))).toBeGreaterThanOrEqual(lines[0]!.y + 24);
    }
  });

  it("a footer of one unbroken 1,000,000-character line renders in under 2 s, cut at 8 lines", async () => {
    const started = performance.now();
    const { lines } = await withFooter(1, [unbroken(1_000_000)]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(lines).toHaveLength(8);
    expect(lines.at(-1)!.text.endsWith("\u2026")).toBe(true);
  });

  it("a footer line of 5,000,000 spaces between two words renders in under 1 s, as the two words", async () => {
    const started = performance.now();
    const { lines } = await withFooter(1, [`Thank${" ".repeat(5_000_000)}you`]);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(lines.map((r) => r.text)).toEqual(["Thank you"]);
    // At the threshold, as drawn with no cut: a run of 1,000 spaces is left as it is and one of 1,001 is cut, and both lines,
    // too wide to draw as given, wrap to the words alone (a run cut short enough to fit would keep the leading spaces).
    for (const n of [1000, 1001]) expect((await withFooter(1, [`  Thank${" ".repeat(n)}you`])).lines.map((r) => r.text), `${n} spaces`).toEqual(["Thank you"]);
    // The cut happens: 200,000 spaces cost about what 1,001 do (some 60 ms here), where measuring them whole takes some 650 ms.
    const cut = performance.now();
    await withFooter(1, [`Thank${" ".repeat(200_000)}you`]);
    expect(performance.now() - cut).toBeLessThan(300);
  });

  it("blank footer lines are dropped: 8 lines and a trailing empty one print the 8 lines with no ellipsis", async () => {
    expect((await withFooter(1, [...footerOf(8), ""])).lines.map((r) => r.text)).toEqual(footerOf(8));
    expect((await withFooter(1, [...footerOf(4), " ", ...footerOf(8).slice(4), "\u00a0"])).lines.map((r) => r.text)).toEqual(footerOf(8));
  });

  it("a single-page invoice with 0 to 4 footer lines is byte for byte the stored golden PDF", async () => {
    const lines = ["Thank you for dining with us", "Harbour Quay Pte. Ltd.", "1 Harbour Quay, #01-02", "Singapore 049000"];
    for (let n = 0; n <= 4; n++) {
      const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
      doc.footer_lines = lines.slice(0, n);
      expect(createHash("sha256").update(await renderInvoicePdf(doc)).digest("hex"), `${n} lines`).toBe(golden[`invoice footer ${n}`]);
    }
  });

  it("the footer's room is kept on the last page only: rows on the pages before it run to the bottom margin", async () => {
    const eight = await withFooter(60, footerOf(8));
    const forty = await withFooter(60, footerOf(40));
    expect(forty.pages).toBe(eight.pages);
    expect(eight.pages).toBeGreaterThan(1);
    const first = eight.runs.filter((r) => r.page === 0 && r.text.startsWith("Iced tea"));
    // Below where the footer's room starts on the last page (144), and above the margin.
    expect(Math.min(...first.map((r) => r.y))).toBeLessThan(eight.lines[0]!.y + 24);
    expect(Math.min(...first.map((r) => r.y))).toBeGreaterThanOrEqual(84);
  });

  it("a row of several lines that fits on a page is moved to the next page whole, never split", async () => {
    const row = { quantity: 1, name: "Slow-braised beef short rib with charred spring onions, pickled shallots, a smoked bone-marrow jus and a long list of garnishes", unit_price: 100, amount: 100, modifiers: Array.from({ length: 4 }, (_, i) => ({ name: `Side ${i + 1}`, price: 0 })) };
    let moved = 0;
    for (let before = 40; before <= 52; before++) {
      const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
      doc.lines = [...iced(before), row];
      const runs = await pdfTextRuns(await renderInvoicePdf(doc));
      const pagesOfRow = new Set(runs.filter((r) => r.y >= 84 && r.page >= runs.find((x) => x.text === `Iced tea ${before}`)!.page && (r.text.startsWith("+ Side") || (r.x === 90 && !r.text.startsWith("Iced tea") && r.text !== "Item"))).map((r) => r.page));
      expect(pagesOfRow.size, `${before} rows before`).toBe(1);
      if ([...pagesOfRow][0]! > runs.find((x) => x.text === `Iced tea ${before}`)!.page) moved++;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("a credit note's pages carry its own number", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.lines = Array.from({ length: 60 }, (_, i) => ({ quantity: 1, name: `Iced tea ${i + 1}`, unit_price: 100, amount: 100, modifiers: [] }));
    const runs = await pdfTextRuns(await renderInvoicePdf(doc, "CREDIT NOTE", CREDIT_NOTE_EXTRA));
    expect(expectClearOfFoot(runs, 84, doc.footer_lines!, "CN-000007")).toBe(2);
  });

  it("a section title on the daily summary is never the last thing on its page", async () => {
    for (let n = 20; n <= 45; n++) {
      const input = dailySummary({ outlet: "Harbour Quay", tender: "Cash", tax: "GST 10%" });
      input.z.tenders = Array.from({ length: n }, (_, i) => ({ ...input.z.tenders[0]!, tender: `Voucher ${i + 1}` }));
      const runs = await pdfTextRuns(await dailySummaryPdf(input));
      const pages = expectClearOfFoot(runs, 60, [], "Daily summary · 2026-03-04");
      for (let p = 0; p < pages; p++) {
        const body = runs.filter((r) => r.page === p && r.y >= 60);
        expect(body.at(-1)!.size, `${n} tenders, page ${p + 1}: ${body.at(-1)!.text}`).not.toBe(12);
      }
    }
  });
});
