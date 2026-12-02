import type { InvoiceDocument } from "../../src/services/documents.js";

/**
 * Tax documents for the PDF layout tests: a full invoice (address, both registration numbers, a discount, a tip, a tax
 * note, footer lines) whose seller is named by `merchantName`. The golden PDFs in `test/golden/invoice-pdf.json` were
 * rendered from these before the seller's name could wrap.
 */
export function invoiceDocument(merchantName: string): InvoiceDocument {
  return {
    header: { outlet_name: "Quay", brand_name: "Harbour", order_no: "P-0042", order_type: "dine_in", table_name: "12", printed_at: "2026-03-04T12:30:00Z", job_id: "j", time_zone: "Asia/Singapore", locale: "en-SG" },
    kind: "receipt",
    currency: "SGD",
    currency_exponent: 2,
    check_label: "Bill 1",
    lines: [
      { quantity: 2, name: "Laksa", unit_price: 1600, amount: 3400, modifiers: [{ name: "Extra prawns", price: 200, unit_price: 100 }] },
      { quantity: 1, name: "Iced tea", unit_price: 450, amount: 450, modifiers: [] },
    ],
    adjustments: [{ name: "Staff discount", amount: -385, kind: "discount" }],
    totals: { subtotal: 3850, discount_total: 385, fee_total: 0, tax_total: 286, taxes: [{ name: "GST 9%", bps: 900, amount: 286 }], total: 3465, tax_mode: "inclusive" },
    payments: [{ tender: "Card", amount: 3465, tip: 300 }],
    paid_total: 3765,
    tax_note: "Prices include GST at the prevailing rate.",
    footer_lines: ["Thank you for dining with us"],
    business_registration: { label: "UEN", value: "201912345K" },
    tax_registration: { label: "GST Reg No", value: "M90312345X" },
    invoice_no: "INV-000042",
    invoice: { number: "INV-000042", issued_at: "2026-03-04T12:31:00Z", merchant_name: merchantName, outlet_address: "1 Harbour Quay, #01-02, Singapore 049000" },
  };
}

/** The extras a cancelling credit note prints in the title column. */
export const CREDIT_NOTE_EXTRA = { credit_note_no: "CN-000007", original_invoice_no: "INV-000042", reason: "Returned" };
