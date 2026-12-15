import { roleAtLeast, type Role } from "@sail/shared";
import { TILE_COLOURS, type TileColour } from "@sail/ui";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import type { CompiledMenu, Layout, LayoutPage, LayoutTile, ProductTile } from "../api/types";
import { onMenuIds, reconcileLayout } from "./menu";

/** Editing the menu buttons on the POS: pure changes to a draft of the station's pages, saved in one go. */

/** Who may edit: "direct" from the role, "approval" with a Manager's PIN (the register's `layouts.edit`). */
export function editAccess(role: Role): "direct" | "approval" {
  return roleAtLeast(role, OP_MIN_ROLE["layouts.update"] ?? "manager") ? "direct" : "approval";
}

/** A price is the product's: a Manager or above changes it from here (the register's `products.set_pos_price`), by role only. */
export function canReprice(role: Role): boolean {
  return roleAtLeast(role, OP_MIN_ROLE["products.set_pos_price"] ?? "admin");
}

/** The longest label a button takes, as the register does. */
export const LABEL_MAX = 40;
const DEFAULT_COLOUR = "stone";

/**
 * What the editor edits and saves: the stored buttons, a button whose product is off the menu for now (archived,
 * seasonal, another station's menu) kept as it is, and a button added for a product on the menu that has none.
 */
export function editorDraft(stored: Layout, menu: CompiledMenu | undefined): Layout {
  return menu ? reconcileLayout(stored, menu, { keepOffMenu: true }) : stored;
}

/** The buttons the editor shows: those whose product is on the menu now, a folder with its own shown. */
export function shownTiles(tiles: LayoutTile[], menu: CompiledMenu | undefined): LayoutTile[] {
  if (!menu) return tiles;
  const on = onMenuIds(menu);
  return tiles.flatMap((t): LayoutTile[] => (t.kind === "folder" ? [{ ...t, tiles: t.tiles.filter((x) => on.has(x.product_id)) }] : on.has(t.product_id) ? [t] : []));
}

export const isTileColour = (c: string): c is TileColour => (TILE_COLOURS as readonly string[]).includes(c);

const mapTiles = (pages: LayoutPage[], f: (t: LayoutTile) => LayoutTile): LayoutPage[] =>
  pages.map((p) => ({ ...p, tiles: p.tiles.map((t) => f(t.kind === "folder" ? { ...t, tiles: t.tiles.map((x) => f(x) as ProductTile) } : t)) }));

export function findTile(pages: LayoutPage[], id: string): LayoutTile | null {
  for (const p of pages) for (const t of p.tiles) {
    if (t.id === id) return t;
    if (t.kind === "folder") for (const x of t.tiles) if (x.id === id) return x;
  }
  return null;
}

/** A button's own label or colour: the product, its name on bills and tickets, and its price are untouched. */
export function updateTile(pages: LayoutPage[], id: string, patch: { label?: string; color?: string }): LayoutPage[] {
  if (patch.color !== undefined && !isTileColour(patch.color)) return pages;
  const label = patch.label?.trim().slice(0, LABEL_MAX);
  if (patch.label !== undefined && !label) return pages;
  return mapTiles(pages, (t) => (t.id === id ? { ...t, ...(label ? { label } : {}), ...(patch.color ? { color: patch.color } : {}) } : t));
}

/** Every button of a page, its folders and what is in them, in one colour. */
export function colourPage(pages: LayoutPage[], pageId: string, color: string): LayoutPage[] {
  if (!isTileColour(color)) return pages;
  return pages.map((p) => (p.id === pageId ? mapTiles([p], (t) => ({ ...t, color }))[0]! : p));
}

/** The list a button sits in (a page's, or a folder's) moved to `to`, clamped to the list. */
export function moveTile(pages: LayoutPage[], id: string, to: number): LayoutPage[] {
  const move = <T extends LayoutTile>(list: T[]): T[] => {
    const from = list.findIndex((t) => t.id === id);
    if (from < 0) return list;
    const next = [...list];
    const [t] = next.splice(from, 1);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, t!);
    return next;
  };
  return pages.map((p) => ({ ...p, tiles: move(p.tiles).map((t) => (t.kind === "folder" ? { ...t, tiles: move(t.tiles) } : t)) }));
}

/** A button moved to where another of its list is now: the hidden buttons between them stay where they are. */
export function moveTo(pages: LayoutPage[], id: string, targetId: string): LayoutPage[] {
  for (const list of pages.flatMap((p) => [p.tiles, ...p.tiles.map((t) => (t.kind === "folder" ? t.tiles : []))])) {
    if (!list.some((t) => t.id === id)) continue;
    const to = list.findIndex((t) => t.id === targetId);
    return to < 0 ? pages : moveTile(pages, id, to);
  }
  return pages;
}

/** Reset: the product's own name and the default colour. */
export function resetTile(pages: LayoutPage[], id: string, productName: string): LayoutPage[] {
  return mapTiles(pages, (t) => (t.id === id ? { ...t, label: productName.slice(0, LABEL_MAX), color: DEFAULT_COLOUR } : t));
}

/**
 * The station's buttons as the register has them now, after a refused save: the station's own layout id read again
 * (this device's record of it can lag another device's first save), then that layout. None: the menu's own buttons.
 */
export async function reloadStationButtons(io: { stations: () => Promise<{ id: string; layout_id: string | null }[]>; layout: (id: string) => Promise<Layout> }, stationId: string): Promise<{ layoutId: string | null; layout: Layout | null }> {
  const layoutId = (await io.stations()).find((s) => s.id === stationId)?.layout_id ?? null;
  return { layoutId, layout: layoutId ? await io.layout(layoutId) : null };
}

/** Where a button is in its list, and how long the list is. */
export function positionOf(pages: LayoutPage[], id: string): { index: number; count: number } | null {
  for (const p of pages) {
    const i = p.tiles.findIndex((t) => t.id === id);
    if (i >= 0) return { index: i, count: p.tiles.length };
    for (const t of p.tiles) if (t.kind === "folder") {
      const j = t.tiles.findIndex((x) => x.id === id);
      if (j >= 0) return { index: j, count: t.tiles.length };
    }
  }
  return null;
}

/** A second button for the same product at the end of a page: no new product. */
export function duplicateTile(pages: LayoutPage[], id: string, pageId: string, newId: string): LayoutPage[] {
  const t = findTile(pages, id);
  if (!t || t.kind !== "product") return pages;
  return pages.map((p) => (p.id === pageId ? { ...p, tiles: [...p.tiles, { ...t, id: newId }] } : p));
}

/** A button can be taken off only while its product has another: the menu decides what is sold, not the buttons. */
export function canRemove(pages: LayoutPage[], id: string): boolean {
  const t = findTile(pages, id);
  if (!t || t.kind !== "product") return false;
  let n = 0;
  mapTiles(pages, (x) => {
    if (x.kind === "product" && x.product_id === t.product_id) n++;
    return x;
  });
  return n > 1;
}

export function removeTile(pages: LayoutPage[], id: string): LayoutPage[] {
  if (!canRemove(pages, id)) return pages;
  return pages.map((p) => ({ ...p, tiles: p.tiles.filter((t) => t.id !== id).map((t) => (t.kind === "folder" ? { ...t, tiles: t.tiles.filter((x) => x.id !== id) } : t)) }));
}
