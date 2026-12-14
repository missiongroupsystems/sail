import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { embedPdfFonts, pdfText, pdfTextWidth, type PdfFonts } from "../src/lib/pdf-text.js";
import { renderInvoicePdf, wrapToWidth, type InvoiceDocument } from "../src/services/documents.js";
import { dailySummaryPdf } from "../src/services/reports.js";
import { dailySummary } from "./fixtures/daily-summary.js";
import { invoiceDocument } from "./fixtures/invoice-documents.js";
import { fontWidths, runWidth } from "./font-advances.js";
import { pdfEmbeddedFonts, pdfTextRuns } from "./pdf-strings.js";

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

/** A run's width, from the advance widths in its face's own tables, not from the code that laid the page out. */
const widthOf = runWidth;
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
    expect(latin.x).toBeCloseTo(cjk.x + fontWidths.cjk("ラーメン", cjk.size), 3);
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
    expect(first!.x + fontWidths.cjk(first!.text + second!.text[0], 16)).toBeGreaterThan(titleLeft - 24);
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
  it.each([
    ["Chinese and Japanese", "港湾特製海鮮ラーメン大盛り味玉チャーシュー追加白髪ねぎ別皿スープ多め麺かため背脂少なめ", "辛味噌トッピング追加と替え玉一回分の無料券を使用して麺をかためでお願いします", ""],
    ["Latin", "Slow-braised beef short rib with charred spring onions, pickled shallots and a smoked bone-marrow jus", "Extra smoked bone-marrow jus on the side, no shallots on top, and a second spoon please", " "],
  ])("a long %s item or option name wraps inside the item column, and the rows below it move down", async (_, name, option, join) => {
    const doc = join ? invoiceDocument("Harbour Quay Pte. Ltd.") : cjkInvoice();
    doc.lines[0] = { ...doc.lines[0]!, name, modifiers: [{ name: option, price: 200, unit_price: 100 }] };
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const at = runs.findIndex((r) => r.x === 90 && r.size === 10);
    const [unit, amount] = [runs[at + 1]!, runs[at + 2]!];
    // The Unit and Amount of the row stand on its first line, where they always did.
    expect([unit.y, amount.y]).toEqual([runs[at]!.y, runs[at]!.y]);
    expect(unit.x + widthOf(unit)).toBeCloseTo(460, 3);
    expect(amount.x + widthOf(amount)).toBeCloseTo(547, 3);
    const end = runs.findIndex((r, i) => i > at && r.x === 48);
    const item = [runs[at]!, ...runs.slice(at + 3, end).filter((r) => r.x === 90)];
    const optionRuns = runs.slice(at + 3, end).filter((r) => r.x >= 100 && r.size === 9);
    const options = [...new Set(optionRuns.map((r) => r.y))].map((y) => optionRuns.filter((r) => r.y === y));
    expect(item.length).toBeGreaterThan(1);
    expect(options.length).toBeGreaterThan(1);
    expect(item.map((r) => r.text).join(join)).toBe(name);
    expect(options.map((l) => l.map((r) => r.text).join("")).join(join)).toBe(`+ ${option} $1.00`);
    // Every line ends a clear gap before the Unit column; each is one line below the one before.
    for (const line of [...item.map((r) => [r]), ...options]) expect(line.at(-1)!.x + widthOf(line.at(-1)!), line.map((r) => r.text).join("")).toBeLessThanOrEqual(unit.x - 12 + 1e-6);
    for (const [i, r] of item.entries()) expect(r.y).toBeCloseTo(item[0]!.y - 12 * i, 3);
    for (const [i, l] of options.entries()) expect(l[0]!.y).toBeCloseTo(item.at(-1)!.y - 14 - 11 * i, 3);
    // The next item is a full row below the last option line; with ideographs, which fill the em box, 4 pt more.
    expect(options.at(-1)![0]!.y - runs[end]!.y).toBeCloseTo(join ? 12 : 16, 3);
  });

  it("Korean typed as separate jamo (NFD) prints as the syllables", async () => {
    const nfd = "\u1112\u1161\u11ab\u1100\u116e\u11a8 \u1100\u1175\u11b7\u110e\u1175";
    expect(pdfText(nfd, fonts)).toBe("한국 김치");
    const doc = cjkInvoice();
    doc.lines[2]!.name = nfd;
    const lines = (await pdfLines(await renderInvoicePdf(doc))).join("\n");
    expect(lines).toContain("한국 김치");
    expect(lines).not.toContain("?");
  });

  it("a Latin invoice whose only CJK text is Korean typed as separate jamo embeds the CJK face", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.lines[1]!.name = "\u1100\u1175\u11b7\u110e\u1175 Kimchi";
    const bytes = await renderInvoicePdf(doc);
    expect(await pdfEmbeddedFonts(bytes)).toEqual([...LATIN, CJK_FONT]);
    const lines = (await pdfLines(bytes)).join("\n");
    expect(lines).toContain("김치 Kimchi");
    expect(lines).not.toContain("?");
  });

  it.each([
    ["港湾特製海鮮ラーメンとドリンクバー Set Special Deluxe", ["Set", "Special", "Deluxe"]],
    ["特選Wagyu和牛ステーキ（200g）「限定」、ご飯・味噌汁付き。チャーシュー、ぎょうざ", ["Wagyu", "（200g）"]],
  ])("%s wraps at every width without a closing mark starting a line, an opening one ending it, or a Latin run split", (name, whole) => {
    const measure = (s: string) => pdfTextWidth(fonts, s, 10);
    const start = /^[ー。、）」』，．・ゝゞ々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ]/;
    for (let width = Math.max(...whole.map(measure)); width < measure(name); width++) {
      const lines = wrapToWidth(pdfText(name, fonts), measure, width);
      expect(lines.join("").replace(/ /g, ""), `${width}`).toBe(name.replace(/ /g, ""));
      for (const [i, line] of lines.entries()) {
        if (i) expect(line, `${width}: ${lines.join(" | ")}`).not.toMatch(start);
        expect(line, `${width}: ${lines.join(" | ")}`).not.toMatch(/[（「『]$/);
        expect(measure(line)).toBeLessThanOrEqual(width);
      }
      for (const w of whole) expect(lines.some((l) => l.includes(w)), `${width}: ${w} in ${lines.join(" | ")}`).toBe(true);
    }
  });

  it.each([
    ["ﾗｰﾒﾝﾄｸｾｲｼﾞﾍﾞﾂ", "ﾗｰﾒﾝﾄｸｾｲｼﾞﾍﾞﾂ", "ﾍﾞﾂ"],
    ["港湾特製海鮮ラーメン大盛り味玉チャーシュー追加 。白髪ねぎ", "港湾特製海鮮ラーメン大盛り味玉チャーシュー追加。白髪ねぎ", "チャー"],
    ["Special set ー限定ー ）closing", "Specialsetー限定ー）closing", "closing"],
  ])("%s: no line starts with a mark a line never starts with, half-width or after a space", (name, joined, widest) => {
    const measure = (s: string) => pdfTextWidth(fonts, s, 10);
    const start = /^ *[ｧｨｩｪｫｬｭｮｯｰﾞﾟ〜゛゜。）ー]/;
    expect(pdfText(name, fonts)).toBe(name);
    for (let width = Math.ceil(measure(widest)); width < measure(name); width++) {
      const lines = wrapToWidth(pdfText(name, fonts), measure, width);
      expect(lines.join("").replace(/ /g, ""), `${width}`).toBe(joined);
      for (const line of lines.slice(1)) expect(line, `${width}: ${lines.join(" | ")}`).not.toMatch(start);
    }
  });

  it.each(["\u301c", "\u309b", "\u309c"])("%s never starts a line, inside a word or after a space", (mark) => {
    const measure = (s: string) => pdfTextWidth(fonts, s, 10);
    for (const name of [`港湾特製海鮮ラーメン${mark}大盛り味玉チャーシュー${mark}追加`, `港湾特製海鮮ラーメン ${mark}大盛り味玉チャーシュー ${mark}追加`]) {
      expect(pdfText(name, fonts)).toBe(name);
      // From the widest piece that cannot break: "シュー 〜" (a small kana and the prolonged sound mark stay with シ).
      for (let width = Math.ceil(measure(`シュー ${mark}`)); width < measure(name); width++) {
        const lines = wrapToWidth(pdfText(name, fonts), measure, width);
        expect(lines.join("").replace(/ /g, ""), `${width}`).toBe(name.replace(/ /g, ""));
        for (const line of lines.slice(1)) expect(line.trimStart().startsWith(mark), `${width}: ${lines.join(" | ")}`).toBe(false);
      }
    }
  });

  it("the extra room under an option line is only where it or the next row is drawn in the CJK face", async () => {
    const doc = cjkInvoice();
    doc.lines = [
      { quantity: 1, name: "Laksa", unit_price: 100, amount: 100, modifiers: [{ name: "Extra prawns", price: 0 }] },
      { quantity: 1, name: "Iced tea", unit_price: 100, amount: 100, modifiers: [{ name: "大盛り", price: 0 }] },
      { quantity: 1, name: "Satay", unit_price: 100, amount: 100, modifiers: [{ name: "No onions", price: 0 }] },
      { quantity: 1, name: "牛肉面", unit_price: 100, amount: 100, modifiers: [] },
    ];
    const runs = await pdfTextRuns(await renderInvoicePdf(doc));
    const y = (text: string) => runs.find((r) => r.text === text)!.y;
    // Latin option, Latin row; CJK option, Latin row; Latin option, CJK row.
    expect([y("+ Extra prawns") - y("Iced tea"), y("大盛り") - y("Satay"), y("+ No onions") - y("牛肉面")]).toEqual([12, 16, 16]);
  });

  it("a CJK invoice embeds only the glyphs it draws", async () => {
    const doc = cjkInvoice();
    doc.lines[0]!.name = "港湾特製海鮮ラーメン大盛り味玉チャーシュー追加白髪ねぎ別皿スープ多め麺かため背脂少なめ";
    // The whole face is 8.9 MB; a subset of the hundred or so glyphs an invoice uses is a few kilobytes.
    expect((await renderInvoicePdf(doc)).length).toBeLessThan(64_000);
  });

  it("the CJK face is parsed once and shared, and each document is still the same, byte for byte, whatever came before", async () => {
    const summary = () => dailySummaryPdf(dailySummary({ outlet: "港湾店", tender: "現金 현금", tax: "消費税" }));
    // Rendered when each document parsed the face for itself.
    expect(undated(await summary())).toBe("e9fb7f96102fddaa4a4ed6fc0bc53d7c1a6457cf65007dd1025d04ba855c5556");
    const create = vi.spyOn(fontkit, "create");
    const first = await renderInvoicePdf(cjkInvoice());
    await renderInvoicePdf(cjkInvoice("株式会社 別の店 김치찌개 전문점"));
    expect(sha(await renderInvoicePdf(cjkInvoice()))).toBe(sha(first));
    // Only Instrument Sans (about 100 kB each) is parsed per document, never the 8.9 MB CJK face again.
    expect(create.mock.calls.filter(([bytes]) => bytes.length > 1_000_000).length).toBe(0);
    create.mockRestore();
    expect(undated(await summary())).toBe("e9fb7f96102fddaa4a4ed6fc0bc53d7c1a6457cf65007dd1025d04ba855c5556");
  });

  it("a Latin tax note with runs of spaces wraps as it did before", async () => {
    const doc = invoiceDocument("Harbour Quay Pte. Ltd.");
    doc.tax_note = "Prices  include GST at the prevailing rate.  A service charge  of 10% is not subject to GST and is shown  separately.";
    // Rendered from this document before CJK text could be drawn.
    expect(sha(await renderInvoicePdf(doc))).toBe("ef6c4815ee3a39abbe0988a7986b2fb0251b39fa53e02194189da64c45f47d01");
  });
});
