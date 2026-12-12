import { allergenNames } from "@sail/shared";

/** The line a guest or a server reads under a dish: "Contains: Eggs, Milk". Null when it has no allergens. */
export function containsText(codes: readonly string[] | null | undefined): string | null {
  const names = allergenNames(codes ?? []);
  return names.length ? `Contains: ${names.join(", ")}` : null;
}
