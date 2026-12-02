/** A choice group as the compiled menu gives it: only what the lowest price needs. */
export type FromPriceGroup = { min_select: number; max_per_modifier: number; options: { price: number; child_group_id: string | null }[] };

/** No valid path: the group cannot be satisfied. */
const NONE = Number.POSITIVE_INFINITY;

/**
 * The lowest price an item can be ordered at, for a menu tile that would otherwise read $0.00: an item whose own price
 * is zero and whose price comes from its required choices (a drink sold by serving size). Each required group (at least
 * one to pick) adds its cheapest picks, as many as it needs, each option up to its own limit; optional groups add
 * nothing. An option that opens a required child group costs its own price plus that group's cheapest picks, so a
 * one-pick group takes the cheapest whole path. A group the compiled menu leaves out (archived) is not asked for, as
 * the register does not ask for it; every option it lists can be chosen, so none is skipped.
 *
 * Null, so the tile shows the item's own price: when the item has a price of its own, when the required picks add
 * nothing or come to less (never "from $0.00", never below zero), when a required group cannot be satisfied, and when
 * a group needs several picks and one of its options opens a required child group (the cheapest mix is not worked out
 * here). Display only: the register prices the line.
 */
export function fromPrice(price: number, groupIds: readonly string[], groups: Readonly<Record<string, FromPriceGroup | undefined>>): number | null {
  if (price !== 0) return null;
  let total = 0;
  for (const id of groupIds) {
    const cost = groupCost(id, groups, new Set());
    if (cost === null || cost === NONE) return null;
    total += cost;
  }
  return total > 0 ? total : null;
}

/** The cheapest picks a group needs; NONE when it cannot be satisfied, null when that is not worked out here. */
function groupCost(id: string, groups: Readonly<Record<string, FromPriceGroup | undefined>>, seen: Set<string>): number | null {
  const g = groups[id];
  if (!g || g.min_select <= 0 || seen.has(id)) return 0;
  const inner = new Set(seen).add(id);
  const paths: number[] = [];
  for (const o of g.options) {
    const child = o.child_group_id ? groupCost(o.child_group_id, groups, inner) : 0;
    if (child === null) return null;
    if (child === NONE) continue;
    if (child !== 0 && g.min_select > 1) return null;
    paths.push(o.price + child);
  }
  paths.sort((a, b) => a - b);
  const each = Math.max(1, g.max_per_modifier);
  let left = g.min_select;
  let total = 0;
  for (const p of paths) {
    if (left <= 0) break;
    const take = Math.min(each, left);
    total += p * take;
    left -= take;
  }
  return left > 0 ? NONE : total;
}
