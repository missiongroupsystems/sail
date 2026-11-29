import { describe, expect, it } from "vitest";
import { modifierLabel } from "./modifier-label";

describe("modifierLabel", () => {
  it("puts the count first when an option was chosen more than once, as the printed ticket does", () => {
    expect(modifierLabel({ name: "Ondeh ondeh", quantity: 2 })).toBe("2× Ondeh ondeh");
    expect(modifierLabel({ name: "Ondeh ondeh", quantity: 1 })).toBe("Ondeh ondeh");
    expect(modifierLabel({ name: "Less spicy" })).toBe("Less spicy");
  });
});
