import { describe, expect, it } from "vitest";
import { parsePercent, percentText } from "./PercentField";

describe("parsePercent", () => {
  it("reads a percentage as basis points", () => {
    expect(parsePercent("9")).toBe(900);
    expect(parsePercent("9.25%")).toBe(925);
    expect(parsePercent("")).toBeNull();
    expect(parsePercent("9.255")).toBeUndefined();
  });
  it("refuses a minus sign where the field takes none, rather than dropping it", () => {
    expect(parsePercent("-5")).toBeUndefined();
    expect(parsePercent("−5")).toBeUndefined();
    expect(parsePercent("5-")).toBeUndefined();
  });
  it("keeps the sign where the field is signed", () => {
    expect(parsePercent("-5", true)).toBe(-500);
    expect(parsePercent("−2.5", true)).toBe(-250);
    expect(parsePercent("10", true)).toBe(1000);
    expect(parsePercent("-", true)).toBeNull();
    expect(parsePercent("-0", true)).toBe(0);
    expect(parsePercent("5-", true)).toBeUndefined();
  });
});

describe("percentText", () => {
  it("writes basis points back, sign and all", () => {
    expect(percentText(925)).toBe("9.25");
    expect(percentText(-500)).toBe("-5");
    expect(percentText(-50)).toBe("-0.5");
  });
});
