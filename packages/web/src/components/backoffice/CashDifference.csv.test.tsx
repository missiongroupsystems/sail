import "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cellText, LocaleProvider } from "@sail/ui";
import { CashDifference } from "./ZReportBody";

/**
 * The Shifts and Z-report CSVs read the page: a cash difference must export as the signed decimal a spreadsheet can add
 * ("-5.00"), while the screen reads "$5.00 short".
 */
const cell = (cents: number, currency: string, currencyExponent: number, locale: string) => {
  const html = renderToStaticMarkup(
    <LocaleProvider settings={{ currency, currencyExponent, locale, timeZone: "UTC" }}>
      <CashDifference cents={cents} />
    </LocaleProvider>,
  );
  const el = document.createElement("div");
  el.innerHTML = html;
  return { csv: cellText(el, currencyExponent), screen: (el.textContent ?? "").replace(/\s+/g, " ").trim() };
};

test("a short, over and exact drawer export as signed decimals, two-decimal currency", () => {
  assert.deepEqual(cell(-500, "USD", 2, "en-US"), { csv: "-5.00", screen: "$5.00 short" });
  assert.deepEqual(cell(250, "USD", 2, "en-US"), { csv: "2.50", screen: "$2.50 over" });
  assert.equal(cell(0, "USD", 2, "en-US").csv, "0.00");
});

test("a currency without decimals", () => {
  assert.equal(cell(-500, "JPY", 0, "ja-JP").csv, "-500");
  assert.equal(cell(300, "JPY", 0, "ja-JP").csv, "300");
  assert.equal(cell(0, "JPY", 0, "ja-JP").csv, "0");
});

test("a three-decimal currency", () => {
  assert.equal(cell(-1250, "KWD", 3, "en-KW").csv, "-1.250");
  assert.equal(cell(5, "KWD", 3, "en-KW").csv, "0.005");
  assert.equal(cell(0, "KWD", 3, "en-KW").csv, "0.000");
});
