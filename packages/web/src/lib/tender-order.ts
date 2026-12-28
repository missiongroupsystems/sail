/**
 * The order the POS offers payment methods in, and each live method's place in it (1 first). The register lists them
 * by stored number, then name; the stored numbers may have gaps and repeats, so people see the place, never the number.
 * An archived method has no place. A saved place goes back to the register as the place counted from 0.
 */
type Ordered = { id: string; sort: number; archived: boolean };

/** The live methods in the register's order. The sort is stable, so ties keep the order the register sent. */
export function tenderOrder<T extends Ordered>(tenders: readonly T[]): T[] {
  return tenders.filter((t) => !t.archived).sort((a, b) => a.sort - b.sort);
}

export function tenderPlaces(tenders: readonly Ordered[]): Map<string, number> {
  return new Map(tenderOrder(tenders).map((t, i) => [t.id, i + 1] as const));
}
