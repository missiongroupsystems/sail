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
    // More German, inside longer words ("Walnusskern", "Hummerkrabben", "Schlagsahne", "Sojasoße"). Nuss alone only at a
    // word's start ("Nuss", "Nusskuchen"), so not "Genuss", nor "Kokosnuss" and "Muskatnuss" (coconut and nutmeg).
    "walnuss|haselnuss|mandel|\\bnuss|garnele|krabbe|hummer|auster|muschel|tintenfisch|scampi",
    // Egg in German compounds: "eier" at a word's start ("Eiernudeln", "Eierspeise"), so not "Feier", "Geier", "Meier" or
    // "Schleier", and the egg compounds by name ("Wachteleier", "Hühnereier"). No lookbehind: Safari before 16.4 throws
    // on it when the module loads, which would break the till, the kitchen display and guest ordering on an older iPad.
    "eigelb|eiwei|r(?:ü|ue?)hrei|spiegelei|\\beier|wachtelei|h(?:ü|ue?)hnerei|g(?:ä|ae?)nseei|enteneier|milchprod|sahne|soja|unvertr(?:ä|ae)gl",
    // Grains and sulphur dioxide, as whole words: "rye", "barley", "oat" and "oats" (not "goat", "boat" or "float"), "SO2".
    "\\b(?:rye|barley|oats?|so2)\\b",
  ].join("|"),
  "i",
);

/** The pattern's source, for the test that keeps it free of syntax older browsers cannot parse. */
export const ALLERGY_PATTERN_SOURCE = ALLERGY.source;

export function mentionsAllergy(note: string | null | undefined): boolean {
  return !!note && ALLERGY.test(note);
}

/** The emphasis: the note upright, semibold and in the alert colour, in place of a note's usual italic colour and weight. */
export const ALLERGY_NOTE_CLASS = "font-semibold text-status-alert";
