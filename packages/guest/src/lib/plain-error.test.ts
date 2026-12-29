import { describe, expect, it } from "vitest";
import { ApiError, toApiError } from "./api";
import { outcomeUnknown, plainError, waitWords, type Doing } from "./plain-error";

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

  it("says the connection is the trouble when nothing answered a read, a timeout included", () => {
    const lost = { message: "We can't reach the restaurant", remedy: "Check your connection and try again." };
    for (const doing of ["open", "menu", "order", "receipt"] as const) {
      expect(plainError(ApiError.network(new TypeError("Failed to fetch")), doing)).toEqual(lost);
      expect(plainError(ApiError.timeout(15_000), doing)).toEqual(lost);
    }
  });

  it("never says a send or a staff request was not sent when it may have been", () => {
    const unknown = [
      ApiError.network(new TypeError("Failed to fetch")),
      ApiError.timeout(15_000),
      toApiError(new SyntaxError("Unexpected end of JSON input")),
      ApiError.from(408, ""),
      ApiError.from(500, { code: "internal", message: "Something went wrong on the server" }),
      ApiError.from(502, ""),
      ApiError.from(503, { code: "overloaded", message: "The register did not finish this in time" }),
      ApiError.from(409, { code: "state_conflict", message: "A request with this Idempotency-Key is still being processed" }),
    ];
    for (const e of unknown) {
      expect(outcomeUnknown(e)).toBe(true);
      expect(plainError(e, "send")).toEqual({ message: "Your order may not have gone through", remedy: "Check your table's orders, or ask a member of staff, before you order again." });
      expect(plainError(e, "ask").message).toBe("Your request may not have gone through");
    }
  });

  it("says it was not sent only when the register refused it", () => {
    for (const e of [ApiError.from(400, { code: "validation", message: "Modifier group g1 does not apply to Kopi" }), ApiError.from(403, { code: "permission_denied", message: "m" }), ApiError.from(409, { code: "version_conflict", message: "m" })]) {
      expect(outcomeUnknown(e)).toBe(false);
      expect(plainError(e, "send").message).toBe("Your order wasn't sent");
      expect(plainError(e, "ask").message).toBe("Your request wasn't sent");
    }
  });

  it("keeps the register's words where they were written for the guest", () => {
    const off = { code: "unavailable", message: "Ordering from your phone is switched off", remedy: "Please order with a member of staff." };
    expect(plainError(ApiError.from(422, off), "send")).toEqual({ message: off.message, remedy: off.remedy });
    const choice = ApiError.from(400, { code: "validation", message: "Choose 1 more: Protein", details: { group_id: "g1", remedy: "Choose at least 1 in Protein." } });
    expect(plainError(choice, "send")).toEqual({ message: "Choose 1 more: Protein", remedy: "Choose at least 1 in Protein." });
  });

  it("tells an order already saved from a table whose order is closed, and from any other conflict", () => {
    const conflict = (message: string, code = "state_conflict") => plainError(ApiError.from(409, { code, message }), "send").message;
    expect(conflict("A record with the same unique value already exists")).toBe("Some of this order may already be sent");
    expect(conflict("This Idempotency-Key was already used with a different request", "idempotency_conflict")).toBe("Some of this order may already be sent");
    expect(conflict("This table's order is closed")).toBe("This table's order is closed");
    expect(conflict("Something else")).toBe("Your order wasn't sent");
  });

  it("says why an order is too long, and what to do", () => {
    expect(plainError(ApiError.from(400, { code: "validation", message: "Lines can have at most 30 items" }), "send")).toEqual({ message: "Your order is too long to send at once", remedy: "Cut the list to 30 items, then send the rest as a second order." });
  });

  it("blames the menu only when the register says the dish is not on it", () => {
    expect(plainError(ApiError.from(404, { code: "not_found", message: "product on this menu 3f0c was not found" }), "send").message).toBe("Something in your order is no longer on the menu");
    expect(plainError(ApiError.from(404, { code: "not_found", message: "order 3f0c was not found" }), "send").message).toBe("Your order wasn't sent");
  });

  it("says how long to wait in words a person counts in", () => {
    expect(plainError(ApiError.from(429, { code: "rate_limited", message: "Too many sign-ins from this device; please wait", details: { retry_after_seconds: 2100 } }), "open").remedy).toBe("Try again in 35 minutes.");
    expect([1, 42, 119, 120, 121].map(waitWords)).toEqual(["1 second", "42 seconds", "119 seconds", "2 minutes", "3 minutes"]);
  });
});
