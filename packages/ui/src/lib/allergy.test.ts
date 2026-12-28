import { describe, expect, it } from "vitest";
import { mentionsAllergy } from "./allergy";

describe("mentionsAllergy", () => {
  it("finds an allergy or intolerance in a kitchen note", () => {
    for (const n of ["Nut allergy", "No nuts please", "severe peanut allergy, carries an EpiPen", "coeliac", "gluten free", "Allergie: Sesam", "lactose intolerant", "shellfish"]) expect(mentionsAllergy(n), n).toBe(true);
  });
  it("finds each allergen by name, singular and plural, in any case", () => {
    const words = ["prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "shellfish", "lobster", "lobsters", "egg", "eggs", "soy", "soya", "soybeans", "fish", "milk", "dairy", "lactose", "wheat", "mustard", "celery", "mollusc", "molluscs", "mollusk", "squid", "squids", "clam", "clams", "oyster", "oysters", "almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "hazelnut", "hazelnuts", "pistachio", "pistachios"];
    for (const w of words) {
      expect(mentionsAllergy(`no ${w}`), w).toBe(true);
      expect(mentionsAllergy(`NO ${w.toUpperCase()} PLEASE`), w).toBe(true);
    }
  });
  it("matches egg only as a word, and errs towards a false alarm elsewhere", () => {
    expect(mentionsAllergy("eggplant on the side")).toBe(false);
    expect(mentionsAllergy("Extra eggplant")).toBe(false);
    expect(mentionsAllergy("egg-free")).toBe(true);
    expect(mentionsAllergy("fishcake, no sauce")).toBe(true);
    expect(mentionsAllergy("buttermilk dressing")).toBe(true);
    expect(mentionsAllergy("crabmeat")).toBe(true);
  });
  it("leaves ordinary notes alone", () => {
    for (const n of ["Less spicy", "No ice", "Doughnut on the side", "Extra sauce", "", null, undefined]) expect(mentionsAllergy(n), String(n)).toBe(false);
  });
});
