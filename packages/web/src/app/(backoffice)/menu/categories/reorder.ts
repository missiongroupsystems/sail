/** A row of a sibling list in its shown order, with the sort the register stored. */
export type Sorted = { id: string; sort: number };

/**
 * The writes for moving one sibling from `from` to `to`, in the order they should be sent: only rows whose stored sort
 * differs from the new one. When the stored sorts already put the siblings in a strict order (an import's 10, 20, 30, or
 * a list renumbered before), the new order takes those same values, so a move one place writes the two rows that swap.
 * Ties (the shown order then falls back to the name) cannot be kept by reusing values, so the siblings are renumbered
 * 0..n-1, writing only those not already there.
 */
export function reorderWrites(siblings: readonly Sorted[], from: number, to: number): Sorted[] {
  const next = siblings.slice();
  const [moved] = next.splice(from, 1);
  if (!moved) return [];
  next.splice(to, 0, moved);
  const strict = siblings.every((c, i) => i === 0 || siblings[i - 1]!.sort < c.sort);
  const values = strict ? siblings.map((c) => c.sort) : siblings.map((_, i) => i);
  return next.flatMap((c, i) => (c.sort === values[i] ? [] : [{ id: c.id, sort: values[i]! }]));
}
