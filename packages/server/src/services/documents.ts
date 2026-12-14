import { PDFDocument, rgb, type Color } from "pdf-lib";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { BillDocument } from "@sail/shared";
import { CJK, drawPdfText, embedPdfFonts, pdfDateTime, pdfMoney, pdfText, pdfTextWidth, savePdf, type PdfFonts } from "../lib/pdf-text.js";
import { db, tx } from "../db/client.js";
import { checks, digitalReceipts, invoiceCancellations, merchants, outlets, refunds } from "../db/schema/index.js";
import type { Principal } from "../auth/principal.js";
import { AppError } from "../lib/errors.js";
import { randomToken, sha256 } from "../auth/tokens.js";
import { config } from "../config.js";

/**
 * Tax documents: gap-free numbering per merchant inside
 * the transaction, numbered PDF tax invoices with the outlet's registration
 * numbers, and digital receipt tokens.
 */
export const DOCUMENT_PREFIX: Record<string, string> = { invoice: "INV-", credit_note: "CN-", refund_receipt: "RR-" };

/** Next number for a document kind, incremented under a row lock so concurrent issuers never collide or skip. */
export async function nextDocumentNo(merchantId: string, kind: "invoice" | "credit_note" | "refund_receipt"): Promise<string> {
  const [row] = await tx()<{ n: number }[]>`
    insert into document_sequences (merchant_id, kind, next_no, prefix) values (${merchantId}, ${kind}, 2, ${DOCUMENT_PREFIX[kind] ?? ""})
    on conflict (merchant_id, kind) do update set next_no = document_sequences.next_no + 1
    returning next_no - 1 as n`;
  return `${DOCUMENT_PREFIX[kind] ?? ""}${String(row!.n).padStart(6, "0")}`;
}

export type InvoiceDocument = BillDocument & {
  /** `merchant_name` is the seller's legal name: the outlet's when it is a company of its own, else the merchant's. */
  invoice: { number: string; issued_at: string; merchant_name: string; outlet_address: string | null };
  /** Credit notes issued with the invoice for refunds made before it, each with its (negative) total (review 5, V3). */
  credit_notes?: { number: string; total: number }[];
};

/**
 * Who an invoice says sold: its seller's name and address, the outlet's legal name, and both registration numbers with
 * their labels. A credit note takes all of it from the invoice it credits, never the outlet's current values, so a
 * credit note never pairs one company's name with another's numbers.
 */
export function sellerOf(invoice: InvoiceDocument): Pick<InvoiceDocument, "legal_name" | "business_registration" | "tax_registration"> & { invoice: Pick<InvoiceDocument["invoice"], "merchant_name" | "outlet_address"> } {
  return { legal_name: invoice.legal_name, business_registration: invoice.business_registration, tax_registration: invoice.tax_registration, invoice: { merchant_name: invoice.invoice.merchant_name, outlet_address: invoice.invoice.outlet_address } };
}

/** Issue (or return the existing) tax invoice for a paid check. Issued once; reprints reuse the number. */
export async function issueInvoice(checkId: string, bill: BillDocument): Promise<{ check: typeof checks.$inferSelect; document: InvoiceDocument; reused: boolean; creditNotes: { refund_id: string; credit_note_no: string }[] }> {
  const [c] = await tx()<(typeof checks.$inferSelect & Record<string, unknown>)[]>`select * from checks where id = ${checkId} for update`;
  const check = c ? camel(c) : undefined;
  if (!check) throw AppError.notFound("bill", checkId);
  if (check.status !== "paid" && check.status !== "partially_refunded" && check.status !== "refunded") throw AppError.state(`${check.label} is not paid yet`, ["pay the bill first"], "An invoice can be issued once the bill is paid.");
  if (check.invoiceNo && check.invoiceDocument) return { check, document: check.invoiceDocument as InvoiceDocument, reused: true, creditNotes: [] };
  const [merchant] = await db().select().from(merchants).where(eq(merchants.id, check.merchantId)).limit(1);
  const [outlet] = await db().select({ address: outlets.address, legalName: outlets.legalName }).from(outlets).where(eq(outlets.id, check.outletId)).limit(1);
  const number = await nextDocumentNo(check.merchantId, "invoice");
  const issuedAt = new Date();
  const document: InvoiceDocument = { ...bill, invoice_no: number, invoice: { number, issued_at: issuedAt.toISOString(), merchant_name: outlet?.legalName || merchant?.name || "", outlet_address: outlet?.address ?? null } };
  // The invoice records the sale; a refund made before it was issued is corrected by a credit note issued with it, in
  // this transaction, as a refund of an invoiced bill is (review 5, V3). A refund of only a tip changes nothing the
  // invoice holds, so it gets none.
  const earlier = await db().select().from(refunds).where(and(eq(refunds.checkId, checkId), isNull(refunds.creditNoteNo))).orderBy(asc(refunds.createdAt), asc(refunds.refundReceiptNo));
  const notes: { number: string; total: number }[] = [];
  const issued: { refund_id: string; credit_note_no: string }[] = [];
  for (const r of earlier) {
    if (r.total <= 0) continue;
    const creditNoteNo = await nextDocumentNo(check.merchantId, "credit_note");
    const receipt = r.receiptDocument as BillDocument;
    const seller = sellerOf(document);
    const creditNote: InvoiceDocument = { ...receipt, ...seller, kind: "refund_receipt", invoice_no: number, credit_note_no: creditNoteNo, invoice: { ...document.invoice, ...seller.invoice, number: creditNoteNo, issued_at: issuedAt.toISOString() } };
    await db().update(refunds).set({ creditNoteNo, creditNoteDocument: creditNote }).where(eq(refunds.id, r.id));
    notes.push({ number: creditNoteNo, total: -r.total });
    issued.push({ refund_id: r.id, credit_note_no: creditNoteNo });
  }
  if (notes.length) document.credit_notes = notes;
  const [updated] = await db().update(checks).set({ invoiceNo: number, invoiceIssuedAt: issuedAt, invoiceDocument: document, updatedAt: issuedAt }).where(eq(checks.id, checkId)).returning();
  return { check: updated!, document, reused: false, creditNotes: issued };
}

/**
 * The credit note that cancels a whole invoice: every amount on it negated (items, adjustments, taxes, the payments it
 * recorded), numbered from the credit-note sequence, against the invoice's number. What a full refund's credit note holds.
 */
export function cancellingCreditNote(invoice: InvoiceDocument, creditNoteNo: string, issuedAt: Date, reason: string): InvoiceDocument {
  const neg = (n: number | undefined) => (n ? -n : n);
  return {
    ...invoice,
    kind: "refund_receipt",
    check_label: `Cancels ${invoice.invoice.number} · ${invoice.check_label}`,
    lines: invoice.lines.map((l) => ({ ...l, quantity: -l.quantity, amount: -l.amount, modifiers: l.modifiers.map((m) => ({ ...m, price: -m.price })) })),
    adjustments: invoice.adjustments.map((a) => ({ ...a, amount: -a.amount })),
    totals: { ...invoice.totals, subtotal: -invoice.totals.subtotal, discount_total: -invoice.totals.discount_total, fee_total: -invoice.totals.fee_total, tax_total: -invoice.totals.tax_total, total: -invoice.totals.total, taxes: invoice.totals.taxes.map((t) => ({ ...t, amount: -t.amount })) },
    payments: invoice.payments?.map((p) => ({ tender: p.tender, amount: -p.amount, rounding_cents: neg(p.rounding_cents), tip: neg(p.tip), charged: neg(p.charged) })),
    paid_total: neg(invoice.paid_total),
    balance: undefined,
    invoice_no: invoice.invoice.number,
    credit_note_no: creditNoteNo,
    refund_reason: reason,
    invoice: { ...invoice.invoice, number: creditNoteNo, issued_at: issuedAt.toISOString() },
  };
}

/**
 * An invoice records a bill as paid. When a reopen or a void reverses the payment of an invoiced bill, so that the bill
 * owes money again, its invoice is cancelled by a credit note for its full amount; the bill is then free of an invoice and,
 * once paid again, is invoiced afresh with the next number. The cancelled invoice and its credit note stay retrievable.
 * Numbers stay gap-free: each is drawn only when its document is written. No money moves, so no report reads this.
 */
export async function cancelInvoicesOfReversedBills(orderId: string, reason: string, by: Principal, now = new Date()): Promise<{ check_id: string; invoice_no: string; credit_note_no: string }[]> {
  const rows = await db().select().from(checks).where(and(eq(checks.orderId, orderId), isNotNull(checks.invoiceNo))).orderBy(asc(checks.index));
  const out: { check_id: string; invoice_no: string; credit_note_no: string }[] = [];
  for (const c of rows) {
    if (c.status !== "open" || !c.invoiceNo || !c.invoiceDocument) continue;
    const creditNoteNo = await nextDocumentNo(c.merchantId, "credit_note");
    const invoice = c.invoiceDocument as InvoiceDocument;
    await db()
      .insert(invoiceCancellations)
      .values({ merchantId: c.merchantId, outletId: c.outletId, orderId, checkId: c.id, invoiceNo: c.invoiceNo, invoiceIssuedAt: c.invoiceIssuedAt, invoiceDocument: invoice, creditNoteNo, creditNoteDocument: cancellingCreditNote(invoice, creditNoteNo, now, reason), reason, cancelledBy: by.type === "staff" ? by.id : null, cancelledByName: "name" in by ? (by.name ?? null) : null });
    await db().update(checks).set({ invoiceNo: null, invoiceIssuedAt: null, invoiceDocument: null, updatedAt: now }).where(eq(checks.id, c.id));
    out.push({ check_id: c.id, invoice_no: c.invoiceNo, credit_note_no: creditNoteNo });
  }
  return out;
}

/** Cancelled invoices of these bills, oldest first, for the order snapshot. */
export async function cancelledInvoicesOf(checkIds: string[]) {
  if (!checkIds.length) return [];
  return db().select({ id: invoiceCancellations.id, checkId: invoiceCancellations.checkId, invoiceNo: invoiceCancellations.invoiceNo, creditNoteNo: invoiceCancellations.creditNoteNo, createdAt: invoiceCancellations.createdAt }).from(invoiceCancellations).where(inArray(invoiceCancellations.checkId, checkIds)).orderBy(asc(invoiceCancellations.createdAt));
}

function camel(r: Record<string, unknown>): typeof checks.$inferSelect {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) out[k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase())] = v;
  for (const k of ["lockedAt", "paidAt", "invoiceIssuedAt", "createdAt", "updatedAt"]) if (typeof out[k] === "string") out[k] = new Date(out[k] as string);
  return out as unknown as typeof checks.$inferSelect;
}

/** Render a tax invoice or credit note as an A4 PDF from the stored document. Deterministic for the same document. */
export async function renderInvoicePdf(doc: InvoiceDocument, kind: "TAX INVOICE" | "CREDIT NOTE" = "TAX INVOICE", extra: InvoiceExtra = {}): Promise<Uint8Array> {
  const pdf = await drawInvoice(doc, kind, extra, false);
  // A document that runs to more pages is laid out again with its footer a line higher, clear of the pages' numbers.
  return savePdf(pdf.getPageCount() > 1 ? await drawInvoice(doc, kind, extra, true) : pdf);
}

type InvoiceExtra = { credit_note_no?: string; original_invoice_no?: string; reason?: string; cancelled_by?: string };

async function drawInvoice(doc: InvoiceDocument, kind: "TAX INVOICE" | "CREDIT NOTE", extra: InvoiceExtra, numbered: boolean): Promise<PDFDocument> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${kind} ${extra.credit_note_no ?? doc.invoice.number}`);
  pdf.setProducer("Sail");
  pdf.setCreationDate(new Date(doc.invoice.issued_at));
  pdf.setModificationDate(new Date(doc.invoice.issued_at));
  let page = pdf.addPage([595.28, 841.89]);
  const fonts = await embedPdfFonts(pdf, [doc, extra]);
  const { font, bold } = fonts;
  const ink = rgb(0.11, 0.11, 0.12);
  const grey = rgb(0.37, 0.35, 0.33);
  let y = 790;
  // While `measuring`, nothing is drawn: `lowest` is the lowest baseline the text would stand on.
  let measuring = false;
  let lowest = y;
  // While a block taller than a page is drawn: a line that would stand below BOTTOM starts a new page, set up by this.
  let flowing: (() => void) | undefined;
  const room = () => {
    if (flowing && !measuring && y < BOTTOM) {
      newPage();
      flowing();
    }
  };
  // What the embedded fonts can draw (see `pdfText`), measured and drawn run by run in the font each run is drawn with.
  const safe = (raw: string) => pdfText(raw, fonts);
  const width = (s: string, size: number, f = font) => pdfTextWidth(fonts, s, size, f);
  const text = (raw: string, x: number, size = 10, f = font, color = ink) => {
    room();
    lowest = Math.min(lowest, y);
    if (!measuring) drawPdfText(page, fonts, safe(raw), { x, y, size, font: f, color });
  };
  const right = (raw: string, xRight: number, size = 10, f = font) => {
    const s = safe(raw);
    room();
    lowest = Math.min(lowest, y);
    if (!measuring) drawPdfText(page, fonts, s, { x: xRight - width(s, size, f), y, size, font: f, color: ink });
  };
  const money = pdfMoney({ currency: doc.currency, locale: doc.header.locale });
  const rule = () => {
    room();
    if (!measuring) page.drawLine({ start: { x: 48, y: y + 4 }, end: { x: 547, y: y + 4 }, thickness: 0.5, color: rgb(0.85, 0.83, 0.8) });
  };
  // The title column: the title, the document's number and date, and the invoice it is against or cancelled by.
  const titleColumn: [string, number, typeof font][] = [[kind, 16, bold], [extra.credit_note_no ?? doc.invoice.number, 11, font], [pdfDateTime(doc.invoice.issued_at, doc.header.locale, doc.header.time_zone), 9, font]];
  if (extra.original_invoice_no) titleColumn.push([`Against invoice ${extra.original_invoice_no}`, 9, font]);
  if (extra.cancelled_by) titleColumn.push([`Cancelled by credit note ${extra.cancelled_by}`, 9, bold]);
  // The seller's name wraps in the left column, a clear gap before the title column's widest line: a registered company
  // name can be long. Each line it takes after the first moves everything below it down by one line.
  const nameWidth = Math.min(...titleColumn.map(([s, size, f]) => 547 - width(safe(s), size, f))) - 24 - 48;
  const nameLines = wrapToWidth(safe(doc.invoice.merchant_name || doc.header.brand_name), (s) => width(s, 16, bold), nameWidth);
  for (const [i, line] of nameLines.entries()) {
    if (i) y -= 20;
    drawPdfText(page, fonts, line, { x: 48, y, size: 16, font: bold, color: ink });
  }
  const nameExtra = 790 - y;
  y -= 18;
  text(doc.header.outlet_name, 48, 10, font, grey);
  if (doc.invoice.outlet_address) {
    y -= 13;
    text(doc.invoice.outlet_address, 48, 9, font, grey);
  }
  for (const reg of [doc.business_registration, doc.tax_registration]) {
    if (!reg) continue;
    y -= 13;
    text(`${reg.label} ${reg.value}`, 48, 9, font, grey);
  }
  y = 790;
  right(kind, 547, 16, bold);
  y -= 18;
  right(extra.credit_note_no ?? doc.invoice.number, 547, 11, font);
  y -= 14;
  right(pdfDateTime(doc.invoice.issued_at, doc.header.locale, doc.header.time_zone), 547, 9, font);
  if (extra.original_invoice_no) {
    y -= 14;
    right(`Against invoice ${extra.original_invoice_no}`, 547, 9, font);
  }
  if (extra.cancelled_by) {
    y -= 14;
    right(`Cancelled by credit note ${extra.cancelled_by}`, 547, 9, bold);
  }
  y -= 36 + nameExtra;
  text(`Order ${doc.header.order_no} · ${doc.check_label}${doc.header.table_name ? ` · Table ${doc.header.table_name}` : ""}${doc.header.customer_ref?.name ? ` · ${doc.header.customer_ref.name}` : ""}`, 48, 10, font, grey);
  y -= 24;
  const columns = () => {
    text("Qty", 48, 9, bold);
    text("Item", 90, 9, bold);
    right("Unit", 460, 9, bold);
    right("Amount", 547, 9, bold);
    y -= 6;
    rule();
    y -= 14;
  };
  columns();
  // The footer's lines, each wrapped to the text width, end at 24 (36 on numbered pages, whose number stands at 24 on a
  // line of its own); up to four start at 60 as they always have, more start higher. At most FOOTER_LINES are drawn, the
  // last ending in "…" when there are more. Blank lines are dropped (as on the thermal receipt), and only what can reach
  // the ninth wrapped line is wrapped: the first nine lines, each cut to FOOTER_CHARS, wrapping stopped at nine.
  const footer: string[] = [];
  for (const l of (doc.footer_lines ?? []).filter((l) => l.trim()).slice(0, FOOTER_LINES + 1)) {
    if (footer.length > FOOTER_LINES) break;
    footer.push(...wrapToWidth(capChars(safe(l.replace(LONG_SPACES, SPACE_RUN)), FOOTER_CHARS), (s) => width(s, 9), 547 - 48, false, FOOTER_LINES + 1 - footer.length));
  }
  if (footer.length > FOOTER_LINES) {
    footer.length = FOOTER_LINES;
    let last = footer[FOOTER_LINES - 1]!.trimEnd();
    while (last && width(`${last}\u2026`, 9) > 547 - 48) last = [...last].slice(0, -1).join("").trimEnd();
    footer[FOOTER_LINES - 1] = `${last}\u2026`;
  }
  const footTop = Math.max(60, (numbered ? 36 : 24) + 12 * (footer.length - 1));
  // No text stands below this baseline: a row, or the totals block, that would not fit starts a new page. Rows run to the
  // bottom margin, clear of the page's number; the totals block, the last thing on the last page, stands clear of the footer.
  let BOTTOM = 84;
  const footBottom = Math.max(BOTTOM, footTop + 24);
  // A fresh page holds the item columns' header and a line under it, so a page break never needs another one.
  if (790 - 20 < footBottom) throw new Error(`invoice footer leaves no room on a page (bottom ${footBottom})`);
  function newPage() {
    page = pdf.addPage([595.28, 841.89]);
    y = 790;
  }
  /**
   * Runs `draw` once without drawing; when its text would reach below BOTTOM, starts a new page, then draws it. A block
   * taller than an empty page would hold is drawn from where it is, line by line, continuing on new pages.
   */
  const keepTogether = (draw: () => void, onNewPage = () => {}) => {
    const top = y;
    measuring = true;
    lowest = y;
    draw();
    const height = top - lowest;
    // Where an empty page's first block starts: below what `onNewPage` draws on it.
    y = 790;
    onNewPage();
    const start = y;
    measuring = false;
    y = top;
    if (top - height < BOTTOM && start - height >= BOTTOM) {
      newPage();
      onNewPage();
    }
    if (start - height < BOTTOM) flowing = onNewPage;
    draw();
    flowing = undefined;
  };
  // Every row multiplies by eye: Qty × Unit = Amount. The unit price includes the item's options, which are listed under
  // it by name with their own price, never as a second amount. A bill's share of a line shows the share and names the
  // line's whole price in the item column, with no unit price (review 3: the unit read as the price of one).
  for (const [index, l] of doc.lines.entries()) {
    const unit = l.unit_price + l.modifiers.reduce((n, m) => n + (m.unit_price ?? (l.quantity ? Math.round(m.price / l.quantity) : 0)), 0);
    // The item column ends a clear gap before this row's Unit: a longer name wraps, and its rows move down by one line each.
    const unitShown = l.share ? "\u2014" : money(unit);
    const room = 460 - width(safe(unitShown), 10) - 12 - 90;
    const wrap = (raw: string, size: number, x: number) => wrapToWidth(safe(raw), (s) => width(s, size), room + 90 - x);
    // Ideographs fill the em box: without more room a CJK option line sits as close to the next row as to its own.
    const next = doc.lines[index + 1];
    const cjkGap = l.modifiers.some((m) => CJK.test(safe(m.name))) || CJK.test(safe(next?.name ?? ""));
    keepTogether(() => {
      let more: string[];
      if (l.share) {
        // "1/2 · Share of 2 × Toasted sandwich (€19.00) · €9.50": the share of the whole line's price, which the row names.
        text(l.share, 48, 10);
        // A credit note's share is of "−1 × Classic burger": the same true minus as its amounts (review 5, V8).
        const qty = l.quantity < 0 ? `\u2212${-l.quantity}` : String(l.quantity);
        more = wrap(`Share of ${l.quantity === 1 ? "" : `${qty} × `}${l.name} (${money(unit * l.quantity)})`, 10, 90);
        text(more.shift()!, 90, 10);
        // A share has no price of one: the Unit column says so rather than standing empty under its header.
        right(unitShown, 460, 10);
      } else {
        // One minus sign for quantities and amounts alike (a credit note prints "−1", as its "−€4.95").
        text(l.quantity < 0 ? `\u2212${-l.quantity}` : String(l.quantity), 48, 10);
        more = wrap(l.name, 10, 90);
        text(more.shift()!, 90, 10);
        right(unitShown, 460, 10);
      }
      right(money(l.amount), 547, 10);
      for (const line of more) {
        y -= 12;
        text(line, 90, 10);
      }
      y -= 14;
      for (const m of l.modifiers) {
        const each = m.unit_price ?? (l.quantity ? Math.round(m.price / l.quantity) : 0);
        for (const [i, line] of wrap(each ? `+ ${m.name} ${money(each)}` : `+ ${m.name}`, 9, 100).entries()) {
          if (i) y -= 11;
          text(line, 100, 9, font, grey);
        }
        y -= 12;
      }
      if (l.modifiers.length && cjkGap) y -= 4;
    }, columns);
  }
  BOTTOM = footBottom;
  keepTogether(() => {
    y -= 4;
    rule();
    y -= 16;
    // A long label ("Consumption tax 8% (reduced) (included)") starts further left rather than running into its amount.
    const row = (label: string, amount: number, f = font) => {
      const shown = money(amount);
      const room = 547 - width(safe(shown), 10, f) - 12;
      text(label, Math.max(48, Math.min(340, room - width(safe(label), 10, f))), 10, f);
      right(shown, 547, 10, f);
      y -= 14;
    };
    // Lowest rate first, as the POS, the receipt and the reports list them (review 2, N11).
    const taxes = [...doc.totals.taxes].sort((a, b) => a.bps - b.bps || a.name.localeCompare(b.name));
    row("Subtotal", doc.totals.subtotal);
    for (const a of doc.adjustments) row(a.name, a.amount);
    // One row per tax component, labelled with its own name.
    if (doc.totals.tax_mode === "exclusive") for (const t of taxes) row(t.name, t.amount);
    row(kind === "CREDIT NOTE" ? "Credit total" : "Total", doc.totals.total, bold);
    if (doc.totals.tax_mode === "inclusive") for (const t of taxes) row(`${t.name} (included)`, t.amount);
    if (doc.tax_note) {
      // In the totals column, from where its labels start, wrapped to its width (between characters in a note with no spaces).
      for (const [i, line] of wrapToWidth(safe(doc.tax_note), (s) => width(s, 8), 547 - 340, true).entries()) {
        if (i) y -= 11;
        text(line, 340, 8, font, grey);
      }
      y -= 12;
    }
    if (doc.payments?.length) {
      y -= 6;
      for (const p of doc.payments) {
        // The tender only: a processor's reference ("sim_d6d3…") is the register's record, kept in the back office.
        row(p.tender, p.amount);
        // The same rows, in the same order, as the thermal receipt and the digital one.
        if (p.rounding_cents) row("Cash rounding", p.rounding_cents);
        if (p.tip) row("Tip", p.tip);
        // With two payments it names the tender, so a part paid in cash does not read as the whole (review 4, T6).
        if (p.charged) row(doc.payments.length > 1 ? `${p.tender} charged` : "Charged", p.charged);
        if (p.change && p.tendered) row("Tendered", p.tendered);
        if (p.change) row("Change", p.change);
      }
      // A credit note gives money back: its closing row says so, signed as its other amounts (review 5, V4).
      if (doc.paid_total !== undefined) row(kind === "CREDIT NOTE" ? "Refunded" : "Paid", kind === "CREDIT NOTE" ? -Math.abs(doc.paid_total) : doc.paid_total, bold);
    }
    // The credit notes issued with this invoice for refunds made before it, so the invoice and its corrections read together.
    if (doc.credit_notes?.length) {
      y -= 6;
      for (const n of doc.credit_notes) row(`Credit note ${n.number}`, n.total);
    }
    if (extra.reason) {
      y -= 10;
      text(`Reason: ${extra.reason}`, 48, 9, font, grey);
    }
  });
  y = footTop;
  for (const line of footer) {
    text(line, 48, 9, font, grey);
    y -= 12;
  }
  numberPages(pdf, fonts, grey, safe(extra.credit_note_no ?? doc.invoice.number));
  return pdf;
}

/**
 * "INV-000042 · Page 2 of 3" at the foot of each page, on a line of its own in the footer's small grey, when a document
 * runs to more than one page: `label` names the document on every page.
 */
export function numberPages(pdf: PDFDocument, fonts: PdfFonts, color: Color, label: string): void {
  const pages = pdf.getPages();
  if (pages.length < 2) return;
  for (const [i, page] of pages.entries()) {
    const s = `${label} · Page ${i + 1} of ${pages.length}`;
    drawPdfText(page, fonts, s, { x: 547 - pdfTextWidth(fonts, s, 9), y: 24, size: 9, font: fonts.font, color });
  }
}

/** The most lines an invoice's footer takes, wrapped: a longer footer is cut there, so every page keeps room for rows. */
const FOOTER_LINES = 8;
/**
 * Non-space characters of a footer line wrapped: the narrowest glyph (U+00B7, 0.93 pt at 9 pt) puts under 5,400 on ten
 * lines of 499 pt, so a cut here is past the ninth line and changes nothing drawn (but for zero-width marks).
 */
const FOOTER_CHARS = 10_000;
/**
 * Runs of spaces in a footer line are cut to 1,000: such a run (1,800 pt at 9 pt) is wider than the line, so the line is
 * wrapped, which drops runs of spaces, and nothing drawn changes; a line of millions of spaces is not measured whole.
 */
const SPACE_RUN = " ".repeat(1000);
const LONG_SPACES = / {1001,}/g;

/** `s` up to its `max`th character other than a space, cut between code points. */
function capChars(s: string, max: number): string {
  let n = 0;
  let end = 0;
  for (const ch of s) {
    if (ch !== " " && ++n > max) return s.slice(0, end);
    end += ch.length;
  }
  return s;
}

/** Marks a line never starts with (closing marks, the prolonged sound mark, small kana), and opening brackets it never ends with. */
const NO_START = /^[\u301c\u309b\u309c\uff67-\uff70\uff9e\uff9f\u3001\u3002\u3005\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u3019\u301f\u309d\u309e\u30fb\u30fc\u30fd\u30fe\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u3095\u3096\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6\u31f0-\u31ff\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff5d\uff63]/;
const NO_END = /[\u3008\u300a\u300c\u300e\u3010\u3014\u3016\u3018\u301d\uff08\uff3b\uff5b\uff62]$/;

/**
 * The pieces a word with CJK text in it breaks between: each CJK character, and each run of other characters ("Wagyu",
 * "200g") whole. A closing mark stays with the piece before it, and an opening bracket with the piece after it.
 */
function breakPieces(word: string): string[] {
  const out: string[] = [];
  let latin = false;
  for (const ch of word) {
    const cjk = CJK.test(ch);
    const last = out.at(-1);
    if (last !== undefined && ((!cjk && latin) || ch === " " || (cjk && NO_START.test(ch)) || NO_END.test(last))) out[out.length - 1] = last + ch;
    else out.push(ch);
    latin = !cjk;
  }
  return out;
}

/**
 * Lines of `s` no wider than `width`, broken at spaces; a word wider than the line on its own is broken between characters,
 * and a word with CJK text in it wherever the line ends, between the pieces `breakPieces` gives. `keepSpaces` keeps runs
 * of spaces as written (the tax note, as it was drawn before it could break a word). Stops once it has `max` lines.
 */
export function wrapToWidth(s: string, measure: (s: string) => number, width: number, keepSpaces = false, max = Infinity): string[] {
  // A name that fits is drawn as given, spacing and all.
  if (measure(s) <= width) return [s];
  const lines: string[] = [];
  let line = "";
  // A word starting with a mark a line never starts with stays with the word before it, across the space.
  const words: string[] = [];
  for (const word of keepSpaces ? s.split(" ") : s.split(/ +/).filter(Boolean)) {
    if (words.length && NO_START.test(word)) words[words.length - 1] += ` ${word}`;
    else words.push(word);
  }
  for (const word of words) {
    if (lines.length >= max) return lines;
    const next = line ? `${line} ${word}` : word;
    if (measure(next) <= width) {
      line = next;
      continue;
    }
    // Chinese, Japanese and Korean break between any two characters: such a word fills the line it starts on.
    if (CJK.test(word)) line &&= `${line} `;
    else {
      if (line) lines.push(line);
      line = "";
    }
    for (const piece of CJK.test(word) ? breakPieces(word) : [word]) {
      if (line && measure(line + piece) > width) {
        lines.push(line.trimEnd());
        if (lines.length >= max) return lines;
        line = "";
      }
      if (measure(line + piece) <= width) {
        line += piece;
        continue;
      }
      // A piece wider than the line on its own breaks between characters.
      for (const ch of piece) {
        if (line && measure(line + ch) > width) {
          lines.push(line.trimEnd());
          if (lines.length >= max) return lines;
          line = "";
        }
        line += ch;
      }
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** Create a public digital receipt link for a check (or refund). */
export async function createDigitalReceipt(input: { merchantId: string; outletId: string; checkId?: string | null; refundId?: string | null; document: unknown; channel: "qr" | "email" | "sms" | "link"; destination?: string | null }): Promise<{ token: string; url: string; delivery_status: string }> {
  const token = randomToken(18);
  const expiresAt = new Date(Date.now() + 90 * 24 * 3600 * 1000);
  // Email and SMS providers are a v0.9 input; until then the link and QR are the delivery.
  const deliveryStatus = input.channel === "email" || input.channel === "sms" ? "provider_not_configured" : "link_only";
  // Only the hash is stored: the token is the sole guard on the public link.
  await db().insert(digitalReceipts).values({ token: sha256(token), merchantId: input.merchantId, outletId: input.outletId, checkId: input.checkId ?? null, refundId: input.refundId ?? null, document: input.document, channel: input.channel, destination: input.destination ?? null, deliveryStatus, expiresAt });
  return { token, url: `${config().GUEST_APP_URL.replace(/\/$/, "")}/r/${token}`, delivery_status: deliveryStatus };
}

export async function readDigitalReceipt(token: string) {
  const [row] = await db().select().from(digitalReceipts).where(and(eq(digitalReceipts.token, sha256(token)))).limit(1);
  if (!row || row.expiresAt.getTime() < Date.now()) throw AppError.notFound("receipt");
  return row;
}
