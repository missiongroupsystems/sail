import { describe, expect, it } from "vitest";
import { countsAsCheck, isEmptyOrder } from "./order-counts.js";

const bill = (payments = 0, refunded_total = 0) => ({ payments: Array.from({ length: payments }, () => ({})), refunded_total });

describe("countsAsCheck", () => {
  it("an order with an item on the bill is a check, open or completed", () => {
    for (const status of ["open", "fired", "ready", "completed"]) expect(countsAsCheck({ status, lines: [{ status: "fired" }], checks: [bill()] })).toBe(true);
    expect(countsAsCheck({ status: "open", lines: [{ status: "pending" }, { status: "voided" }], checks: [] })).toBe(true);
  });
  it("an order with nothing added, or every line removed or voided (sent or not), is empty and not a check", () => {
    expect(isEmptyOrder({ lines: [], checks: [bill()] })).toBe(true);
    expect(countsAsCheck({ status: "completed", lines: [], checks: [bill()] })).toBe(false);
    expect(countsAsCheck({ status: "completed", lines: [{ status: "voided" }, { status: "voided" }], checks: [bill()] })).toBe(false);
  });
  it("a payment (even one reversed) or a refund keeps an order with nothing left on it from being empty", () => {
    expect(isEmptyOrder({ lines: [{ status: "voided" }], checks: [bill(1)] })).toBe(false);
    expect(isEmptyOrder({ lines: [], checks: [bill(0), bill(0, 500)] })).toBe(false);
    expect(countsAsCheck({ status: "completed", lines: [{ status: "voided" }], checks: [bill(1)] })).toBe(true);
  });
  it("a cancelled order is never a check, whatever is on it", () => {
    expect(countsAsCheck({ status: "cancelled", lines: [{ status: "fired" }], checks: [bill(1)] })).toBe(false);
    expect(countsAsCheck({ status: "cancelled", lines: [], checks: [] })).toBe(false);
  });
});
