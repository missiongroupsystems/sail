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

  it("adds nothing when it has none: the receipt is the stored golden markup", () => {
    expect(render(doc) + "\n").toBe(readFileSync(new URL("./golden/BillDocumentView.receipt.html", import.meta.url), "utf8"));
  });
});

describe("BillDocumentView: the row for what a tender paid", () => {
  const paid = { tender: "Card", amount: 1600, charged: 1150 };
  it("says Charged on a receipt, as the printed receipt does", () => {
    const html = render({ ...doc, payments: [paid] });
    expect(html).toContain("Charged");
  });

});

describe("BillDocumentView: which bill it is", () => {
  it("is just Receipt for an order with one bill", () => {
    const html = render(doc);
    expect(html).toContain('aria-label="Receipt"');
    expect(html).not.toContain("Bill 1");
  });

  it("names the bill when the order was split", () => {
    expect(render({ ...doc, check_label: "Bill 1 of 3" })).toContain("Receipt · Bill 1 of 3");
    expect(render({ ...doc, check_label: "Bill 2 of 3" })).toContain("Receipt · Bill 2 of 3");
    // The numbers have a gap (an empty bill was dropped), so the register sends no count.
    expect(render({ ...doc, check_label: "Bill 3" })).toContain("Receipt · Bill 3");
  });
});
