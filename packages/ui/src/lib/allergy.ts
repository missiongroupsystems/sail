/**
 * Whether a kitchen note speaks of an allergy or intolerance ("Nut allergy", "no gluten, coeliac", "Allergie: Sesam").
 * Such a note gets the same quiet emphasis wherever staff decide on it: the order panel, the Now card and the kitchen
 * ticket (final review C-11). A miss only loses the emphasis; the note itself is always shown in full.
 */
const ALLERGY = new RegExp(
  [
    // The original words, unchanged.
    "allerg|allergi|anaphyla|epipen|intoleran|coeliac|celiac|z[öo]liakie|\\bnuts?\\b|\\bpeanuts?\\b|\\btree ?nuts?\\b|n[üu]sse|erdn[üu]ss|gluten|lactose|laktose|dairy|shellfish|crustacean|sesame|sesam\\b",
    // Shellfish and molluscs, by name, each with its plural. Most match inside longer words ("fishcake", "crabmeat"): a false alarm is safer than a miss.
    "\\bprawn|shrimp|\\bcrab|lobster|mollus[ck]|\\bsquid|\\bclam|oyster|mussel|scallop|fish",
    // Egg as a word, so not "eggplant"; soy and soya; milk anywhere ("buttermilk").
    "\\beggs?\\b|\\bsoy(a|bean|beans)?\\b|milk",
    // Wheat, mustard, celery, lupin.
    "wheat|mustard|celery|celeriac|lupin",
    // Tree nuts by name; each matches its plural.
    "almond|cashew|walnut|hazelnut|pistachio|pecan|macadamia|brazil ?nut",
    // Seafood and more molluscs by name; "anchov" covers anchovy and anchovies.
    "sea ?food|calamari|octopus|anchov|cockle|whelk|langoustine|abalone",
    // Egg in a compound ("eggless", "eggwhites", "eggnog"), never "eggplant"; groundnut; tahini (sesame paste).
    "\\begg(?!plant)|groundnut|tahini",
    // Sulphites, either spelling, and sulphur dioxide.
    "sul(?:ph|f)ite|sul(?:ph|f)ur ?dioxide",
    // German, as the first words are, each as a whole word: "Ei" and "Eier" are egg, "Eis" (ice) and "Ein" are not.
    "\\b(?:milch|fisch|senf|sellerie|weizen|soja|ei(?:er)?)\\b|meeresfr[üu]chte|krebstiere|schalentiere",
  ].join("|"),
  "i",
);

export function mentionsAllergy(note: string | null | undefined): boolean {
  return !!note && ALLERGY.test(note);
}

/** The emphasis: the note upright, semibold and in the alert colour, in place of a note's usual italic colour and weight. */
export const ALLERGY_NOTE_CLASS = "font-semibold text-status-alert";
