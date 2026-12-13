import { z } from "zod";

/**
 * The 14 allergens a dish can be marked with, in the order they are listed everywhere. A product stores the codes,
 * which never change; screens show the names.
 */
export const ALLERGENS = [
  { code: "gluten", name: "Gluten" },
  { code: "crustaceans", name: "Crustaceans" },
  { code: "eggs", name: "Eggs" },
  { code: "fish", name: "Fish" },
  { code: "peanuts", name: "Peanuts" },
  { code: "soy", name: "Soy" },
  { code: "milk", name: "Milk" },
  { code: "tree_nuts", name: "Tree nuts" },
  { code: "celery", name: "Celery" },
  { code: "mustard", name: "Mustard" },
  { code: "sesame", name: "Sesame" },
  { code: "sulphites", name: "Sulphites" },
  { code: "lupin", name: "Lupin" },
  { code: "molluscs", name: "Molluscs" },
] as const;

export type AllergenCode = (typeof ALLERGENS)[number]["code"];

export const ALLERGEN_CODES = ALLERGENS.map((a) => a.code) as [AllergenCode, ...AllergenCode[]];

export const AllergenCodeSchema = z.enum(ALLERGEN_CODES);

/**
 * A guest's allergies flagged on an order line, as codes from the same list, in any order. A code
 * sent twice is kept once: the register stores them once each, sorted (`sortAllergens`).
 */
export const AllergyFlagsSchema = z.array(AllergenCodeSchema).max(ALLERGENS.length);

/** Whether two sets of flags are the same, whatever their order or repeats. */
export function sameAllergens(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const x = [...new Set(a ?? [])].sort();
  const y = [...new Set(b ?? [])].sort();
  return x.length === y.length && x.every((c, i) => c === y[i]);
}

/** The codes once each, in the list's order. */
export function sortAllergens(codes: readonly string[]): AllergenCode[] {
  return ALLERGEN_CODES.filter((c) => codes.includes(c));
}

/**
 * The names of the codes in the list's order. A code not in the list (one added after this build) is shown as its own
 * text, capitalised, after the listed ones, so an older screen never shows such a dish as having no allergens.
 */
export function allergenNames(codes: readonly string[]): string[] {
  const listed: readonly string[] = ALLERGEN_CODES;
  const unknown = [...new Set(codes)].filter((c) => c.trim() && !listed.includes(c)).map((c) => {
    const text = c.trim().replace(/_/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  });
  return [...ALLERGENS.filter((a) => codes.includes(a.code)).map((a) => a.name), ...unknown];
}
