import { roleAtLeast, type Role } from "@sail/shared";
import { TILE_COLOURS, type TileColour } from "@sail/ui";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import type { LayoutPage, LayoutTile, ProductTile } from "../api/types";

/** Editing the menu buttons on the POS: pure changes to a draft of the station's pages, saved in one go. */

/** Who may edit: "direct" from the role, "approval" with a Manager's PIN (the register's `layouts.edit`). */
export function editAccess(role: Role): "direct" | "approval" {
  return roleAtLeast(role, OP_MIN_ROLE["layouts.update"] ?? "manager") ? "direct" : "approval";
}

/** A price is the product's, changed by the register's own rule for products (an Admin today), never widened here. */
export function canReprice(role: Role): boolean {
  return roleAtLeast(role, OP_MIN_ROLE["products.update"] ?? "admin");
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
  const label = patch.label?.trim();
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
