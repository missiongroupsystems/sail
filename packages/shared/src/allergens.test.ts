import { describe, expect, it } from "vitest";
import { ALLERGEN_CODES, AllergenCodeSchema, allergenNames, sortAllergens } from "./allergens.js";

describe("allergens", () => {
  it("lists the 14 allergens once each", () => {
    expect(ALLERGEN_CODES).toHaveLength(14);
    expect(new Set(ALLERGEN_CODES).size).toBe(14);
  });
  it("takes only a listed code", () => {
    expect(AllergenCodeSchema.safeParse("tree_nuts").success).toBe(true);
    expect(AllergenCodeSchema.safeParse("nuts").success).toBe(false);
  });
  it("keeps each code once, in the list's order", () => {
    expect(sortAllergens(["milk", "eggs", "milk"])).toEqual(["eggs", "milk"]);
  });
  it("names the codes in the list's order", () => {
    expect(allergenNames(["tree_nuts", "milk", "eggs"])).toEqual(["Eggs", "Milk", "Tree nuts"]);
  });
  it("shows a code not in the list as its own text, capitalised, after the listed ones", () => {
    expect(allergenNames(["kiwi_fruit", "milk", "kiwi_fruit"])).toEqual(["Milk", "Kiwi fruit"]);
  });
});
