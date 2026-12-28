import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocaleProvider } from "../lib/locale";
import { BillDocumentView, type BillDocumentLike } from "./BillDocumentView";

const doc: BillDocumentLike = {
  kind: "receipt",
  header: { outlet_name: "Quay", brand_name: "Harbour", order_no: "P-0001", printed_at: "2026-01-01T12:00:00Z", time_zone: "UTC", locale: "en-GB" },
  currency: "SGD",
  currency_exponent: 2,
  check_label: "Bill 1",
  lines: [{ quantity: 1, name: "Laksa", unit_price: 1600, amount: 1600, modifiers: [] }],
  adjustments: [],
  totals: { subtotal: 1600, discount_total: 0, fee_total: 0, tax_total: 0, total: 1600, tax_mode: "inclusive", taxes: [] },
  business_registration: { label: "UEN", value: "201234567A" },
};
const render = (d: BillDocumentLike) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
      <BillDocumentView document={d} />
    </LocaleProvider>,
  );

describe("BillDocumentView: the seller's legal name", () => {
  it("is shown just above the registration numbers when the outlet has one", () => {
    const html = render({ ...doc, legal_name: "Harbour Quay Pte. Ltd." });
    expect(html).toContain("<p>Harbour Quay Pte. Ltd.</p>");
    expect(html.indexOf("Harbour Quay Pte. Ltd.")).toBeLessThan(html.indexOf("UEN"));
  });

  it("adds nothing when it has none: the receipt is the stored golden markup, rendered before the name existed", () => {
    expect(render(doc) + "\n").toBe(readFileSync(new URL("./golden/BillDocumentView.receipt.html", import.meta.url), "utf8"));
  });
});

describe("BillDocumentView: the row for what a tender paid", () => {
  const paid = { tender: "Card", amount: 1600, charged: 1150 };
  it("says Charged on a receipt, as the printed receipt does", () => {
    const html = render({ ...doc, payments: [paid] });
    expect(html).toContain("Charged");
    expect(html).not.toContain("Refunded");
  });

  it("says Refunded with the amount given back, unsigned, on a refund receipt", () => {
    const html = render({ ...doc, kind: "refund_receipt", payments: [{ tender: "Card", amount: -1600, charged: -1150 }] });
    expect(html).toMatch(/<span[^>]*>Refunded<\/span>/);
    expect(html).not.toContain("Charged");
    // The amount's own text, tags stripped: 11.50 with no minus sign before it.
    const row = html.slice(html.indexOf("Refunded")).replace(/<[^>]+>/g, " ");
    expect(row).toMatch(/^Refunded\s+\$?\s*11\.50/);
  });
});
