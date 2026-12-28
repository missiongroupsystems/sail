import { describe, expect, it } from "vitest";
import { toModifiers, unmetRequirement } from "./modifiers";
import type { CompiledMenu, CompiledProduct } from "./types";

// A box of four: four flavours in all, each up to three times.
const option = (id: string, name: string) => ({ product_id: id, name, price: 0, child_group_id: null, is_default: false, sort: 0 });
const menu = { modifier_groups: { g: { id: "g", name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [option("ondeh", "Ondeh ondeh"), option("pandan", "Pandan")] } } } as unknown as CompiledMenu;
const box = { id: "box", name: "Kueh box of four", modifier_groups: ["g"] } as unknown as CompiledProduct;

describe("a group that allows an option several times", () => {
  it("counts every unit towards the group's choices, as the register does", () => {
    expect(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }] })?.message).toBe("Choose 1 more: Flavours");
    // The item sheet's button at 390 wide has room for the rule alone; its accessible name keeps the group (T10 B4).
    expect(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }] })?.short).toBe("Choose 1 more");
    expect(unmetRequirement(menu, box, {})?.short).toBe("Choose 4");
    expect(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }, { id: "pandan", quantity: 1 }] })).toBeNull();
  });
  it("asks for a single required choice as an option to choose, not a count", () => {
    const one = { modifier_groups: { p: { id: "p", name: "Protein", min_select: 1, max_select: 1, max_per_modifier: 1, options: [option("chicken", "Chicken")] } } } as unknown as CompiledMenu;
    const bowl = { id: "bowl", name: "Rice bowl", modifier_groups: ["p"] } as unknown as CompiledProduct;
    expect(unmetRequirement(one, bowl, {})).toMatchObject({ short: "Choose an option", message: "Choose an option: Protein" });
  });
  it("sends each option with its count", () => {
    expect(toModifiers(menu, box, { g: [{ id: "ondeh", quantity: 3 }, { id: "pandan", quantity: 1 }] }).map((m) => [m.product_id, m.quantity])).toEqual([["ondeh", 3], ["pandan", 1]]);
  });
  it("sends at most an option's maximum", () => {
    expect(toModifiers(menu, box, { g: [{ id: "ondeh", quantity: 5 }] }).map((m) => m.quantity)).toEqual([3]);
  });
});

describe("a single-choice group whose option allows more than one", () => {
  // The group takes one choice, so its option has no stepper; a basket line from before could hold 2 of it.
  const single = { modifier_groups: { s: { id: "s", name: "Size", min_select: 1, max_select: 1, max_per_modifier: 2, options: [option("large", "Large")] } } } as unknown as CompiledMenu;
  const drink = { id: "drink", name: "Teh", modifier_groups: ["s"] } as unknown as CompiledProduct;
  it("sends the one choice once, as the sheet shows it, so the register takes the line", () => {
    expect(toModifiers(single, drink, { s: [{ id: "large", quantity: 2 }] }).map((m) => m.quantity)).toEqual([1]);
  });
});
