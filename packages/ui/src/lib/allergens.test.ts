import { describe, expect, it } from "vitest";
import { containsText } from "./allergens";

describe("the Contains line", () => {
  it("names a dish's allergens in the list's order", () => {
    expect(containsText(["milk", "eggs"])).toBe("Contains: Eggs, Milk");
  });
  it("is nothing for a dish with none", () => {
    expect(containsText([])).toBeNull();
    expect(containsText(undefined)).toBeNull();
  });
});
