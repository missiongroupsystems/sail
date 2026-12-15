import { ACCESS_LEVELS } from "./roles.js";

/** The parts of a layout's pages the access-level rule reads: pages > tiles (a folder's tiles one level down). */
export type AccessTile = { id: string; kind: string; product_id?: string; access_level: string; tiles?: AccessTile[] };
export type AccessPage = { tiles: AccessTile[] };

/** The level a new button or folder gets: for everyone. */
export const DEFAULT_ACCESS_LEVEL = ACCESS_LEVELS[0];

const flat = (pages: AccessPage[]) => pages.flatMap((p) => p.tiles.flatMap((t) => [t, ...(t.tiles ?? [])]));

/**
 * Below Admin, who may use a button follows the stored layout (all pages, folders included), per product:
 * - a button whose id and product are both unchanged keeps its stored level;
 * - any other product button takes one of the levels that product's stored buttons have (only the default for a product
 *   with none stored);
 * - a product with a stored button above the default keeps at least one button;
 * - a folder keeps its stored level by id; a new one takes the default.
 * Returns what breaks the rule (the button, or the product that lost its last button), or null.
 */
export function layoutAccessViolation(stored: AccessPage[], next: AccessPage[]): { tile_id?: string; product_id?: string } | null {
  const key = (id: string, product: string) => `${id}\u0000${product}`;
  // Old layouts can repeat an id: every level stored under the same id and product is that button's.
  const sameButton = new Map<string, Set<string>>();
  const productLevels = new Map<string, Set<string>>();
  const otherById = new Map<string, string>();
  for (const t of flat(stored)) {
    if (t.kind === "product" && t.product_id) {
      const k = key(t.id, t.product_id);
      sameButton.set(k, (sameButton.get(k) ?? new Set()).add(t.access_level));
      productLevels.set(t.product_id, (productLevels.get(t.product_id) ?? new Set()).add(t.access_level));
    } else if (!otherById.has(t.id)) otherById.set(t.id, t.access_level);
  }
  const kept = new Set<string>();
  for (const t of flat(next)) {
    let ok: boolean;
    if (t.kind === "product" && t.product_id) {
      kept.add(t.product_id);
      const allowed = sameButton.get(key(t.id, t.product_id)) ?? productLevels.get(t.product_id) ?? new Set([DEFAULT_ACCESS_LEVEL]);
      ok = allowed.has(t.access_level);
    } else ok = t.access_level === (otherById.get(t.id) ?? DEFAULT_ACCESS_LEVEL);
    if (!ok) return { tile_id: t.id };
  }
  for (const [product, levels] of productLevels) if (!kept.has(product) && [...levels].some((l) => l !== DEFAULT_ACCESS_LEVEL)) return { product_id: product };
  return null;
}
