/** A choice group as the compiled menu gives it: only what the lowest price needs. */
export type FromPriceGroup = { min_select: number; max_per_modifier: number; options: { price: number }[] };

/**
 * The lowest price an item can be ordered at, for a menu tile that would otherwise read $0.00: an item whose own price
 * is zero and whose price comes from its required choices (a drink sold by serving size). Each required group (at least
 * one to pick) adds its cheapest picks, as many as it needs, each option up to its own limit; optional groups add
 * nothing. Null when the item has a price of its own or no required group, so the tile shows its own price.
 * Display only: the register prices the line.
 */
export function fromPrice(price: number, groups: (FromPriceGroup | undefined)[]): number | null {
  if (price !== 0) return null;
  const required = groups.filter((g): g is FromPriceGroup => Boolean(g) && g!.min_select > 0);
  if (required.length === 0) return null;
  let total = 0;
  for (const g of required) {
    const prices = g.options.map((o) => o.price).sort((a, b) => a - b);
    const each = Math.max(1, g.max_per_modifier);
    let left = g.min_select;
    for (const p of prices) {
      if (left <= 0) break;
      const take = Math.min(each, left);
      total += p * take;
      left -= take;
    }
  }
  return total;
}
