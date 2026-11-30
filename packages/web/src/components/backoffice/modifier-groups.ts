import { plural } from "./register";

type GroupLike = { id: string; name: string; archived?: boolean; options: { product_id: string; sort: number }[] };

/**
 * The quiet line under a modifier group's name where groups are picked: how many options it has and the first of them
 * ("2 options: Oat milk, Soy milk"), so two groups that share a name can be told apart. Options whose product is not
 * known (not loaded yet, or archived) are counted but not named.
 */
export function groupDetail(group: GroupLike, nameOf: (productId: string) => string | undefined, shown = 3): string {
  const count = plural(group.options.length, "option");
  const names = group.options
    .slice()
    .sort((a, b) => a.sort - b.sort)
    .map((o) => nameOf(o.product_id))
    .filter((n): n is string => Boolean(n));
  if (names.length === 0) return count;
  const first = names.slice(0, shown).join(", ");
  return `${count}: ${first}${group.options.length > shown ? ", …" : ""}`;
}

/** The ids of live groups whose name another live group also has (names compared without case or outer spaces). */
export function sharedNames(groups: GroupLike[]): Set<string> {
  const key = (g: GroupLike) => g.name.trim().toLocaleLowerCase();
  const live = groups.filter((g) => !g.archived);
  const counts = new Map<string, number>();
  for (const g of live) counts.set(key(g), (counts.get(key(g)) ?? 0) + 1);
  return new Set(live.filter((g) => (counts.get(key(g)) ?? 0) > 1).map((g) => g.id));
}
