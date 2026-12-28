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
  it("finds each word added since: seafood, more molluscs, egg compounds, groundnut, tahini, sulphites, and German names", () => {
    const words = [
      "seafood", "sea food", "sulphite", "sulphites", "sulfite", "sulfites", "sulphur dioxide", "sulfur dioxide",
      "eggless", "eggwhite", "eggwhites", "egg white", "eggnog", "eggyolk", "groundnut", "groundnuts", "tahini",
      "calamari", "octopus", "anchovy", "anchovies", "cockle", "cockles", "whelk", "whelks", "langoustine", "langoustines", "scallop", "scallops", "mussel", "mussels", "abalone",
      "Milch", "Fisch", "Senf", "Sellerie", "Weizen", "Soja", "Ei", "Eier", "Meeresfrüchte", "Meeresfruchte", "Krebstiere", "Schalentiere",
    ];
    for (const w of words) {
      expect(mentionsAllergy(`no ${w}`), w).toBe(true);
      expect(mentionsAllergy(`${w.toUpperCase()}!`), w).toBe(true);
    }
  });
  it("never flags eggplant or a nut in a longer word that is not one", () => {
    for (const n of ["eggplant", "Eggplants", "grilled eggplant", "nutmeg", "butternut", "butternut soup", "coconut", "coconut rice", "doughnut", "chestnut", "kein Eis", "ein Bier"]) expect(mentionsAllergy(n), n).toBe(false);
  });
  it("still flags every note it flagged before", () => {
    const before = [
      "Nut allergy", "No nuts please", "severe peanut allergy, carries an EpiPen", "coeliac", "gluten free", "Allergie: Sesam", "lactose intolerant", "shellfish",
      "prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "lobsters", "egg", "eggs", "soy", "soya", "soybeans", "fish", "milk", "dairy", "lactose", "wheat", "mustard", "celery",
      "mollusc", "molluscs", "mollusk", "squid", "squids", "clam", "clams", "oyster", "oysters", "almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "hazelnut", "hazelnuts", "pistachio", "pistachios",
      "egg-free", "fishcake, no sauce", "buttermilk dressing", "crabmeat", "anaphylaxis", "Zöliakie", "Nüsse", "Erdnuss", "tree nuts", "crustacean", "Laktose", "celeriac", "lupin", "pecan", "macadamia", "brazil nut",
    ];
    for (const n of before) expect(mentionsAllergy(n), n).toBe(true);
  });
  it("leaves ordinary notes alone", () => {
    for (const n of ["Less spicy", "No ice", "Doughnut on the side", "Extra sauce", "", null, undefined]) expect(mentionsAllergy(n), String(n)).toBe(false);
  });
});
