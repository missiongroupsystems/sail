import { describe, expect, it } from "vitest";
import { ALLERGY_PATTERN_SOURCE, mentionsAllergy } from "./allergy";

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
  it("finds the German stems inside longer words, and rye, barley, oats and SO2 as words", () => {
    const words = [
      "Walnuss", "Walnusskern", "Haselnuss", "Haselnüsse", "Mandel", "Mandeln", "Mandelmilch", "Nuss", "Nusskuchen", "Nussallergie",
      "Garnele", "Garnelen", "Krabbe", "Hummerkrabben", "Hummer", "Auster", "Austern", "Muschel", "Miesmuscheln", "Tintenfisch", "Scampi",
      "Eigelb", "Eiweiß", "Eiweiss", "Rührei", "Ruehrei", "Spiegelei", "Eier", "Eiernudeln", "Wachteleier", "Hühnereier",
      "Huehnereier", "Wachtelei", "Eierspeise", "Eiersalat", "Rühreier", "Spiegeleier", "Gänseeier", "Enteneier",
      "Milchprodukte", "Sahne", "Schlagsahne", "Soja", "Sojasoße", "Laktoseunverträglichkeit", "Unverträglichkeit", "Unvertraeglichkeit",
      "rye", "rye bread", "barley", "oat", "oats", "oat milk", "SO2", "contains SO2",
    ];
    for (const w of words) {
      expect(mentionsAllergy(`kein ${w}`), w).toBe(true);
      expect(mentionsAllergy(`${w.toUpperCase()}!`), w).toBe(true);
    }
  });
  it("never flags these ordinary words, in English or German", () => {
    const controls = [
      "eggplant", "nutmeg", "butternut", "coconut", "doughnut", "chestnut", "extra cheese", "medium rare", "no onions",
      "Eis", "Reis", "Eimer", "Seife", "Eiswürfel", "Reiswein", "Eisbein", "Eiche", "goat", "goat cheese", "boat", "float",
      "Genuss", "Kokosnuss", "Muskatnuss", "Geburtstagsfeier", "Feiertag",
      "Feier", "Geier", "Meier", "Schleier", "Enteneintopf",
    ];
    for (const n of controls) expect(mentionsAllergy(n), n).toBe(false);
  });
  it("flags everything the list before the German stems flagged", () => {
    // The list as it stood before the German stems and the grains were added; every note it flagged still flags.
    const PREVIOUS = new RegExp(
      [
        "allerg|allergi|anaphyla|epipen|intoleran|coeliac|celiac|z[öo]liakie|\\bnuts?\\b|\\bpeanuts?\\b|\\btree ?nuts?\\b|n[üu]sse|erdn[üu]ss|gluten|lactose|laktose|dairy|shellfish|crustacean|sesame|sesam\\b",
        "\\bprawn|shrimp|\\bcrab|lobster|mollus[ck]|\\bsquid|\\bclam|oyster|mussel|scallop|fish",
        "\\beggs?\\b|\\bsoy(a|bean|beans)?\\b|milk",
        "wheat|mustard|celery|celeriac|lupin",
        "almond|cashew|walnut|hazelnut|pistachio|pecan|macadamia|brazil ?nut",
        "sea ?food|calamari|octopus|anchov|cockle|whelk|langoustine|abalone",
        "\\begg(?!plant)|groundnut|tahini",
        "sul(?:ph|f)ite|sul(?:ph|f)ur ?dioxide",
        "\\b(?:milch|fisch|senf|sellerie|weizen|soja|ei(?:er)?)\\b|meeresfr[üu]chte|krebstiere|schalentiere",
      ].join("|"),
      "i",
    );
    const notes = [
      "Nut allergy", "No nuts please", "severe peanut allergy, carries an EpiPen", "coeliac", "celiac", "gluten free", "Allergie: Sesam", "lactose intolerant", "shellfish",
      "prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "lobsters", "egg", "eggs", "soy", "soya", "soybean", "soybeans", "fish", "milk", "dairy", "wheat", "mustard", "celery",
      "mollusc", "molluscs", "mollusk", "squid", "squids", "clam", "clams", "oyster", "oysters", "almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "hazelnut", "hazelnuts", "pistachio", "pistachios",
      "egg-free", "fishcake, no sauce", "buttermilk dressing", "crabmeat", "anaphylaxis", "Zöliakie", "Zoliakie", "Nüsse", "Nusse", "Erdnuss", "tree nuts", "treenut", "crustacean", "Laktose", "celeriac", "lupin", "pecan", "macadamia", "brazil nut", "brazilnut",
      "seafood", "sea food", "sulphite", "sulfites", "sulphur dioxide", "sulfur dioxide", "eggless", "eggwhite", "egg white", "eggnog", "eggyolk", "groundnut", "tahini",
      "calamari", "octopus", "anchovy", "anchovies", "cockle", "whelk", "langoustine", "scallop", "mussel", "abalone",
      "Milch", "Fisch", "Senf", "Sellerie", "Weizen", "Soja", "Ei", "Eier", "Meeresfrüchte", "Meeresfruchte", "Krebstiere", "Schalentiere", "intolerance", "allergic", "Allergiker",
    ];
    for (const n of notes) {
      for (const v of [n, n.toUpperCase(), `no ${n} please`, `${n}!`]) {
        expect(PREVIOUS.test(v), `previously flagged: ${v}`).toBe(true);
        expect(mentionsAllergy(v), v).toBe(true);
      }
    }
  });
  it("uses no lookbehind, which older Safari cannot parse", () => {
    // Safari and iOS before 16.4 throw a SyntaxError on a RegExp with lookbehind when the module loads, which would break
    // the whole page (till, kitchen display, guest ordering) on an older iPhone or iPad.
    expect(ALLERGY_PATTERN_SOURCE).not.toMatch(/\(\?<[=!]/);
  });
  it("answers at once on a long note with no match (linear time)", () => {
    const long = "a".repeat(200_000) + " eis reis goat ".repeat(2_000);
    const t = performance.now();
    expect(mentionsAllergy(long)).toBe(false);
    expect(performance.now() - t).toBeLessThan(200);
  });
  it("leaves ordinary notes alone", () => {
    for (const n of ["Less spicy", "No ice", "Doughnut on the side", "Extra sauce", "", null, undefined]) expect(mentionsAllergy(n), String(n)).toBe(false);
  });
});
