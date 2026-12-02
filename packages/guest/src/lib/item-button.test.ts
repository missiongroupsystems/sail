import { describe, expect, it } from "vitest";
import { itemButtonText } from "./item-button";

// Label in name: the accessible name contains, and starts with, exactly what the button shows.
describe("the item sheet's button", () => {
  const price = "€8.50";
  const cases = [
    { variant: "Add · price", args: { unmet: null, editing: false, quantity: 1, price }, shown: "Add · €8.50", description: "Add to order" },
    { variant: "Add 2 · price", args: { unmet: null, editing: false, quantity: 2, price }, shown: "Add 2 · €8.50", description: "Add 2 to order" },
    { variant: "Update · price", args: { unmet: null, editing: true, quantity: 1, price }, shown: "Update · €8.50", description: "Update item" },
    { variant: "Choose 1", args: { unmet: { short: "Choose 1", message: "Choose 1: Protein" }, editing: false, quantity: 1, price: null }, shown: "Choose 1", description: null },
    { variant: "Choose 1 more", args: { unmet: { short: "Choose 1 more", message: "Choose 1 more: Flavours" }, editing: false, quantity: 1, price }, shown: "Choose 1 more", description: null },
    { variant: "Add to order (not priced yet)", args: { unmet: null, editing: false, quantity: 1, price: null }, shown: "Add to order", description: null },
  ];
  for (const c of cases)
    it(`${c.variant}: the name starts with the visible label`, () => {
      const t = itemButtonText(c.args);
      expect(t.shown).toBe(c.shown);
      expect(t.name.startsWith(t.shown)).toBe(true);
      expect(t.description).toBe(c.description);
    });
  it("keeps the group a choice is missing from in the name", () => {
    expect(itemButtonText({ unmet: { short: "Choose 1", message: "Choose 1: Protein" }, editing: false, quantity: 1, price: null }).name).toBe("Choose 1: Protein");
  });
});
