import { describe, expect, it } from "vitest";
import { ApiError, toApiError } from "./api";
import { plainError, waitWords, type Doing } from "./plain-error";

const ALL: Doing[] = ["open", "menu", "order", "send", "ask", "receipt"];
const said = (e: ApiError, doing: Doing) => Object.values(plainError(e, doing)).join(". ");

describe("plainError", () => {
  it("never shows a status code, a record id, a field name or a browser's error", () => {
    const raw = [
      ApiError.from(503, ""),
      ApiError.from(500, { code: "internal", message: "Something went wrong on the server" }),
      ApiError.from(503, { code: "overloaded", message: "The register is busy and could not finish this in time" }),
      ApiError.from(404, { code: "not_found", message: "product on this menu 3f0c was not found", remedy: "Check the ID" }),
      ApiError.from(400, { code: "validation", message: '"Water" is not a request this table can make', remedy: "Choose one of: call_for_bill." }),
      toApiError(new TypeError("Cannot read properties of undefined")),
    ];
    for (const doing of ALL) for (const e of raw) expect(said(e, doing)).not.toMatch(/register|server|\d|\bID\b|call_for_bill|undefined|error/i);
  });

  it("says the connection is the trouble when nothing answered, a timeout included", () => {
    const lost = { message: "We can't reach the restaurant", remedy: "Check your connection and try again." };
    for (const doing of ALL) {
      expect(plainError(ApiError.network(new TypeError("Failed to fetch")), doing)).toEqual(lost);
      expect(plainError(ApiError.timeout(15_000), doing)).toEqual(lost);
    }
  });

  it("keeps the register's words where they were written for the guest", () => {
    const off = { code: "unavailable", message: "Ordering from your phone is switched off", remedy: "Please order with a member of staff." };
    expect(plainError(ApiError.from(422, off), "send")).toEqual({ message: off.message, remedy: off.remedy });
    const choice = ApiError.from(400, { code: "validation", message: "Choose 1 more: Protein", details: { group_id: "g1", remedy: "Choose at least 1 in Protein." } });
    expect(plainError(choice, "send")).toEqual({ message: "Choose 1 more: Protein", remedy: "Choose at least 1 in Protein." });
  });

  it("tells a send still on its way from a table that takes no more orders", () => {
    expect(plainError(ApiError.from(409, { code: "state_conflict", message: "A request with this Idempotency-Key is still being processed" }), "send").message).toBe("Your order is still being sent");
    expect(plainError(ApiError.from(409, { code: "state_conflict", message: "This table's order is closed" }), "send")).toEqual({ message: "This table can't take more orders right now", remedy: "Ask a member of staff." });
  });

  it("says how long to wait in words a person counts in", () => {
    expect(plainError(ApiError.from(429, { code: "rate_limited", message: "Too many sign-ins from this device; please wait", details: { retry_after_seconds: 2100 } }), "open").remedy).toBe("Try again in 35 minutes.");
    expect([1, 42, 119, 120, 121].map(waitWords)).toEqual(["1 second", "42 seconds", "119 seconds", "2 minutes", "3 minutes"]);
  });
});
