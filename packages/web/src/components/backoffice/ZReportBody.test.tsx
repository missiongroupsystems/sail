import "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@sail/ui";
import { SessionProvider, type Session } from "@/lib/session-context";
import type { ZReport } from "./register";
import { ZReportBody } from "./ZReportBody";

/** What a shift's report and a day's say differently: the count of unfinished orders, and the print footer's station. */
const session = { merchant: { settings: { tax_mode: "exclusive", tips_enabled: false } }, scope: {}, brands: [], me: {} } as unknown as Session;
const report = (scope: Partial<ZReport["scope"]>, voids: ZReport["voids"]) =>
  ({
    scope: { outlet_id: "o", station_id: null, shift_id: null, business_date: "2026-12-29", ...scope },
    orders: { count: 3, by_type: {}, covers: 4, open_count: 2 },
    sales: { gross: 0, discounts: 0, fees: 0, tax: 0, taxes: [], refunds: 0, net: 0, total: 0 },
    adjustments: [],
    tenders: [],
    cash: { float: 0, cash_payments: 0, rounding: 0, tips: 0, refunds: 0, expected: 0, counted: null, variance: null },
    voids,
    refunds: { count: 0, amount: 0 },
    generated_at: "2026-12-29T10:00:00Z",
  }) as ZReport;
const text = (r: ZReport) => {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }}>
      <SessionProvider value={session}>
        <ZReportBody report={r} stationName={(id) => (id === "s1" ? "Bar till" : "?")} />
      </SessionProvider>
    </LocaleProvider>,
  );
  return { all: el.textContent ?? "", footer: el.lastElementChild!.lastElementChild!.textContent ?? "" };
};
const noVoids = { count: 0, quantity: 0, value: 0 };

test("a day's report says Still open and all stations; a station's names the station", () => {
  const day = text(report({}, noVoids));
  assert.match(day.all, /Still open2/);
  assert.match(day.footer, / · all stations · generated /);
  assert.match(text(report({ station_id: "s1" }, noVoids)).footer, / · Bar till · generated /);
});

test("a shift's report names its station, or none, never all stations; its open count is of orders it took a payment on", () => {
  const shift = text(report({ shift_id: "x", station_id: "s1" }, null));
  assert.match(shift.all, /Left open after a payment2/);
  assert.doesNotMatch(shift.all, /Still open/);
  assert.match(shift.footer, / · Bar till · generated /);
  assert.doesNotMatch(text(report({ shift_id: "x" }, null)).footer, /station/i);
});

test("a shift stored before shifts had their own sales counted every open order: Still open stays true of it", () => {
  assert.match(text(report({ shift_id: "x" }, noVoids)).all, /Still open2/);
});
