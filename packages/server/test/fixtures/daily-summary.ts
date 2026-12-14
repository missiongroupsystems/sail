import type { SalesSummary } from "../../src/services/reports.js";
import type { ZReport } from "../../src/services/shifts.js";

/**
 * A daily summary for the PDF tests: one day's Z-report and sales summary with a tender, a tax and a refund, whose
 * outlet, tender and tax are named by `names` (the stored names a report prints as given).
 */
export function dailySummary(names: { outlet: string; tender: string; tax: string }) {
  const taxes = [{ name: names.tax, bps: 1000, amount: 400, taxable: 4000 }];
  const z: ZReport = {
    scope: { outlet_id: "o", station_id: null, business_date: "2026-03-04", shift_id: null },
    orders: { count: 3, by_type: { dine_in: 3 }, covers: 5, open_count: 0 },
    sales: { gross: 4400, discounts: 0, fees: 0, fees_charged: 0, tax: 400, taxes, refunds: 500, net: 3500, total: 4400, net_before_refunds: 4000, total_after_refunds: 3850, tax_in_prices: 400 },
    adjustments: [],
    tenders: [{ tender_type_id: "t", tender: names.tender, is_cash: true, terminal: false, count: 3, amount: 4400, rounding: 0, tips: 0, refunds: 550, reversed: 0, net: 3850 }],
    tenders_summary: { cash: 4400, non_cash: 0, tips: 0, count: 3 },
    cash: { float: 10000, cash_payments: 4400, rounding: 0, tips: 0, refunds: 550, expected: 13850, counted: 13850, variance: 0, open_shifts: { count: 0, float: 0, cash_payments: 0, rounding: 0, tips: 0, refunds: 0, expected: 0 } },
    voids: { count: 1, quantity: 1, value: 1100 },
    refunds: { count: 1, amount: 550, net: 500, fees: 0, tax: 50, tips: 0, taxes: [{ name: names.tax, bps: 1000, amount: 50 }] },
    tax_due: [{ name: names.tax, bps: 1000, amount: 350 }],
    reversals: { count: 0, amount: 0, cash_amount: 0, items: [] },
    reconciliation: { tenders: 4400, sales_total: 4400, paid_on_other_orders: 0, paid_elsewhere: 0, held_on_open_orders: 0, paid_for_other_orders: 0, beyond_order_totals: 0 },
    generated_at: "2026-03-05T00:00:00Z",
  };
  const summary = {
    by_order_type: [{ order_type: "dine_in", orders: 3, net: 3500 }],
    adjustments_by_class: [],
  } as unknown as SalesSummary;
  return { outletName: names.outlet, businessDate: "2026-03-04", z, summary, money: { currency: "JPY", locale: "ja-JP" }, taxMode: "inclusive" };
}
