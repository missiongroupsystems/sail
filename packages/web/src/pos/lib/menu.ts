import { foldForSearch, foldQuery } from "@sail/shared";
import type { CompiledMenu, CompiledProduct, FolderTile, Layout, LayoutTile, OrderType, ProductTile } from "../api/types";

/** The register's price for the order type (display only; the register prices the line). */
export function priceFor(product: CompiledProduct, orderType: OrderType): number {
  return product.prices_by_order_type[orderType] ?? product.price;
}

/** Does the product need the modifier sheet before it can be added with one tap? */
export function needsChoices(menu: CompiledMenu, product: CompiledProduct): boolean {
  if (product.open_price) return true;
  return product.modifier_groups.some((gid) => (menu.modifier_groups[gid]?.min_select ?? 0) > 0);
}

/** The layout's tile for each product (colour and access level), so search results keep the same look and the same role gate as the grid. */
export function tileIndex(layout: Layout | undefined): Map<string, Pick<ProductTile, "color" | "access_level">> {
  const m = new Map<string, Pick<ProductTile, "color" | "access_level">>();
  if (!layout) return m;
  const walk = (tiles: LayoutTile[]) => {
    for (const t of tiles) {
      if (t.kind === "product") {
        if (!m.has(t.product_id)) m.set(t.product_id, { color: t.color, access_level: t.access_level });
      } else walk(t.tiles);
    }
  };
  for (const p of layout.pages) walk(p.tiles);
  return m;
}

/**
 * Search the channel's menu, never the whole catalogue, accents and case left out. Starts after one character; only
 * spaces or only accent marks is no search (`foldQuery`). Each product is folded once a search.
 */
export function searchMenu(menu: CompiledMenu, query: string, limit = 60): CompiledProduct[] {
  const q = foldQuery(query);
  if (!q) return [];
  const onMenu = new Set<string>();
  for (const s of menu.menu.sections) for (const it of s.items) onMenu.add(it.product_id);
  const out: { p: CompiledProduct; first: boolean }[] = [];
  for (const id of onMenu) {
    const p = menu.products[id];
    if (!p) continue;
    const name = foldForSearch(p.name);
    if (name.includes(q) || foldForSearch(p.sku ?? "").includes(q) || foldForSearch(p.kitchen_name ?? "").includes(q)) out.push({ p, first: name.startsWith(q) });
  }
  // Rank every match, then cut, so a name that starts with the query is never left out by the limit.
  return out
    .sort((a, b) => Number(b.first) - Number(a.first) || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((r) => r.p);
}

/** When the station has no layout, build pages from the menu's top-level sections. */
export function layoutFromMenu(menu: CompiledMenu): Layout {
  const top = menu.menu.sections.filter((s) => !s.parent_id);
  const children = (id: string) => menu.menu.sections.filter((s) => s.parent_id === id);
  // One button per section a product is in, each with an id of its own: editing one never edits the other.
  // A product listed twice in one section: the second is `p:<section>:<product>:2`.
  const tilesFor = (sectionId: string, items: { product_id: string }[]): ProductTile[] => {
    const n = new Map<string, number>();
    return items
      .filter((i) => menu.products[i.product_id])
      .map((i) => {
        const k = (n.get(i.product_id) ?? 0) + 1;
        n.set(i.product_id, k);
        return { id: `p:${sectionId}:${i.product_id}${k > 1 ? `:${k}` : ""}`, kind: "product" as const, label: menu.products[i.product_id]!.name, color: "stone", access_level: "everyone" as const, product_id: i.product_id };
      });
  };
  return {
    id: `menu:${menu.menu.id}`,
    brand_id: menu.brand.id,
    name: menu.menu.name,
    version: 0,
    pages: top.map((s) => ({
      id: s.id,
      name: s.name,
      tiles: [
        ...tilesFor(s.id, s.items),
        ...children(s.id).map((c) => ({ id: c.id, kind: "folder" as const, label: c.name, color: "stone", access_level: "everyone" as const, tiles: tilesFor(c.id, c.items) })),
      ],
    })),
  };
}

/**
 * The saved buttons against the live menu, on every read: a button whose product is no longer on the menu (archived,
 * removed) goes, and a product on the menu without a button gets one, in menu order, at the end of its section's page
 * or folder (a page or folder named after the section is added when the layout has none). Sold-out products stay on
 * the menu, so their buttons stay. Edits (colours, labels, order, duplicates) are kept as saved.
 */
export function reconcileLayout(layout: Layout, menu: CompiledMenu, opts: { keepOffMenu?: boolean } = {}): Layout {
  const onMenu = onMenuIds(menu);
  const placed = new Set<string>();
  const keep = <T extends LayoutTile>(tiles: T[]): T[] =>
    tiles.flatMap((t): T[] => {
      if (t.kind === "folder") return [{ ...t, tiles: keep(t.tiles) }];
      // The editor keeps them (hidden) so a save never drops a button whose product is only off the menu for now.
      if (!onMenu.has(t.product_id)) return opts.keepOffMenu ? [t] : [];
      placed.add(t.product_id);
      return [t];
    });
  const pages = layout.pages.map((p) => ({ ...p, tiles: keep(p.tiles) }));
  const missing = (tiles: ProductTile[]) => tiles.filter((t) => !placed.has(t.product_id));
  for (const section of layoutFromMenu(menu).pages) {
    let page = pages.find((p) => p.id === section.id);
    const ensurePage = () => {
      if (!page) pages.push((page = { id: section.id, name: section.name, tiles: [] }));
      return page;
    };
    for (const t of section.tiles) {
      if (t.kind === "product") {
        if (!placed.has(t.product_id)) ensurePage().tiles.push(t);
        continue;
      }
      const add = missing(t.tiles);
      if (!add.length) continue;
      const folder = pages.flatMap((p) => p.tiles).find((x): x is FolderTile => x.kind === "folder" && x.id === t.id);
      if (folder) folder.tiles.push(...add);
      else ensurePage().tiles.push({ ...t, tiles: add });
    }
  }
  return { ...layout, pages };
}

/** The products the station's menu sells now. */
export function onMenuIds(menu: CompiledMenu): Set<string> {
  return new Set(menu.menu.sections.flatMap((s) => s.items.map((i) => i.product_id)).filter((id) => menu.products[id]));
}

/** Required-role label for a tile the signed-in role cannot use, or null. */
export function tileRestriction(level: ProductTile["access_level"] | "everyone", role: string): string | null {
  const rank: Record<string, number> = { server: 10, cashier: 20, manager: 30, finance: 40, admin: 50 };
  const need: Record<string, number> = { everyone: 0, cashier: 20, manager: 30, admin: 50 };
  if ((rank[role] ?? 0) >= (need[level] ?? 0)) return null;
  return level === "cashier" ? "Cashier" : level === "manager" ? "Manager" : "Admin";
}
