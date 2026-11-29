import { describe, expect, it } from "vitest";
import { optionMost } from "./ChoiceGroup";

// A box of four: four in all, each flavour up to three times.
const box = { maxSelect: 4, maxPerOption: 3 };

describe("optionMost: how far one option's stepper goes", () => {
  it("goes to the option's own maximum while the group has room", () => {
    expect(optionMost({ ...box, quantity: 1, value: [{ id: "ondeh", quantity: 1 }] })).toBe(3);
  });
  it("stops where the group is full, every unit counted", () => {
    // Ondeh ×2 and Pandan ×2 fill the four: neither can go up.
    const value = [{ id: "ondeh", quantity: 2 }, { id: "pandan", quantity: 2 }];
    expect(optionMost({ ...box, quantity: 2, value })).toBe(2);
    // Ondeh ×1 and Pandan ×2: Ondeh has room for one more.
    expect(optionMost({ ...box, quantity: 1, value: [{ id: "ondeh", quantity: 1 }, { id: "pandan", quantity: 2 }] })).toBe(2);
  });
  it("goes to the option's maximum in a group with no maximum", () => {
    expect(optionMost({ maxSelect: null, maxPerOption: 5, quantity: 1, value: [{ id: "a", quantity: 1 }] })).toBe(5);
  });
  it("has no stepper when an option can be chosen once, or the group takes one choice", () => {
    expect(optionMost({ maxSelect: 4, maxPerOption: 1, quantity: 1, value: [{ id: "a", quantity: 1 }] })).toBeNull();
    expect(optionMost({ maxSelect: 1, maxPerOption: 3, quantity: 2, value: [{ id: "a", quantity: 2 }] })).toBeNull();
  });
});
