import { roleAtLeast, type Role } from "@sail/shared";
import { TILE_COLOURS, type TileColour } from "@sail/ui";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import type { CompiledMenu, CompiledProduct, FolderTile, Layout, LayoutPage, LayoutTile, OrderType, ProductTile } from "../api/types";
import { ORDER_TYPE_LABEL } from "./format";
import { layoutFromMenu, onMenuIds, reconcileLayout } from "./menu";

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
 * seasonal, another station's menu) kept as it is, and a button added for a product on the menu that has none. Ids are
 * made unique (see uniqueTileIds), and the next save stores them so.
 */
export function editorDraft(stored: Layout, menu: CompiledMenu | undefined): Layout {
  return uniqueTileIds(menu ? reconcileLayout(stored, menu, { keepOffMenu: true }) : stored);
}

/**
 * Buttons saved before each had an id of its own (`p:<product>`) can share one. The first keeps it; a later one takes
 * the per-section form `p:<page or folder>:<product>` (with `:2`, `:3` for more in the same place). Nothing else changes.
 */
export function uniqueTileIds(layout: Layout): Layout {
  const seen = new Set<string>();
  const own = <T extends LayoutTile>(t: T, placeId: string): T => {
    if (!seen.has(t.id) || t.kind !== "product") return seen.add(t.id), t;
    const stem = `p:${placeId}:${t.product_id}`;
    let id = stem;
    for (let n = 2; seen.has(id); n++) id = `${stem}:${n}`;
    seen.add(id);
    return { ...t, id };
  };
  const pages = layout.pages.map((p) => ({ ...p, tiles: p.tiles.map((t) => own(t, p.id)).map((t) => (t.kind === "folder" ? { ...t, tiles: t.tiles.map((x) => own(x, t.id)) } : t)) }));
  return { ...layout, pages };
}

/** A button is shown while its product is on the menu; a folder while one of its buttons is (or it has none). */
const shownBy = (menu: CompiledMenu | undefined) => {
  const on = menu ? onMenuIds(menu) : null;
  const product = (t: ProductTile) => !on || on.has(t.product_id);
  return { product, folder: (t: FolderTile) => t.tiles.length === 0 || t.tiles.some(product) };
};

/** The buttons the editor shows: those whose product is on the menu now, a folder with its own shown. */
export function shownTiles(tiles: LayoutTile[], menu: CompiledMenu | undefined): LayoutTile[] {
  if (!menu) return tiles;
  const shown = shownBy(menu);
  return tiles.flatMap((t): LayoutTile[] => (t.kind === "folder" ? (shown.folder(t) ? [{ ...t, tiles: t.tiles.filter(shown.product) }] : []) : shown.product(t) ? [t] : []));
}

/** After a refused save: the buttons to start again from, or none yet (no layout, no menu) and the edit stays stale. */
export function afterReload(now: { layoutId: string | null; layout: Layout | null }, menu: CompiledMenu | undefined): { base: Layout | null; stale: boolean } {
  const base = now.layout ?? (menu ? layoutFromMenu(menu) : null);
  return { base, stale: base == null };
}

/** A press that goes this far from where it started moves a button; one that never does is a tap, even after a hold. */
export const DRAG_PX = 8;
export type PressTrack = { x0: number; y0: number; far: boolean };
export const pressStart = (x: number, y: number): PressTrack => ({ x0: x, y0: y, far: false });
export const pressMoved = (g: PressTrack, x: number, y: number): PressTrack => (g.far || Math.hypot(x - g.x0, y - g.y0) < DRAG_PX ? g : { ...g, far: true });
export const releasedAsTap = (g: PressTrack) => !g.far;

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

/** Every button of a page shown now, its folders and what is in them, in one colour; a hidden one stays as it is. */
export function colourPage(pages: LayoutPage[], pageId: string, color: string, menu?: CompiledMenu): LayoutPage[] {
  if (!isTileColour(color)) return pages;
  const shown = shownBy(menu);
  const paint = <T extends LayoutTile>(t: T): T => ({ ...t, color });
  return pages.map((p) =>
    p.id !== pageId ? p : { ...p, tiles: p.tiles.map((t) => (t.kind === "folder" ? (shown.folder(t) ? { ...paint(t), tiles: t.tiles.map((x) => (shown.product(x) ? paint(x) : x)) } : t) : shown.product(t) ? paint(t) : t)) },
  );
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

/** The one line under the editor's title: how to edit and move a button, by touch or with a mouse. */
export function editHint(mouse: boolean): string {
  return `Tap a button to edit it. ${mouse ? "Drag" : "Hold and drag"} to move it.`;
}

/**
 * A price change sets the base price only: a price the order type has of its own stays. Said in one line when it
 * differs from the base, so the button not changing on this order is no surprise.
 */
export function ownPriceNote(product: Pick<CompiledProduct, "price" | "prices_by_order_type">, orderType: OrderType, money: (cents: number) => string): string | null {
  const own = product.prices_by_order_type[orderType];
  return own == null || own === product.price ? null : `${ORDER_TYPE_LABEL[orderType]} has its own price, ${money(own)}, and keeps it.`;
}

/**
 * The price keypad opens on the current price: the first key replaces it (backspace clears it), so 1-6-0 on $16.00 is
 * $1.60. After that, keys add and remove as on any keypad.
 */
export function priceKeyed(cur: { digits: string; touched: boolean }, next: string): { digits: string; touched: boolean } {
  if (cur.touched) return { digits: next, touched: true };
  if (next.length < cur.digits.length) return { digits: "", touched: true };
  const typed = next.startsWith(cur.digits) ? next.slice(cur.digits.length) : next;
  return { digits: typed.replace(/^0+(?=\d)/, ""), touched: true };
}

/**
 * The editor's guard on a way out (a top tab, back, Switch user, Sign out). With a save in flight it does not ask: it
 * waits, then goes on if the save went through and stays if it did not (only the last way out tapped is followed).
 * Otherwise it asks, as Cancel does.
 */
export function guardLeave(saving: () => Promise<boolean> | null, ask: (proceed: () => void) => void): (proceed: () => void) => void {
  let wanted: (() => void) | null = null;
  return (proceed) => {
    const inFlight = saving();
    if (!inFlight) return ask(proceed);
    wanted = proceed;
    void inFlight.then((ok) => {
      if (ok && wanted === proceed) proceed();
    });
  };
}

/**
 * Why the editor has no buttons to show, or null while they are on their way (or there): the station's own layout not
 * read, or, with none, the menu its buttons come from (or the channel that names it).
 */
export function editorLoadError(q: { ready: boolean; layoutId: string | null; layout: unknown; link: unknown; menu: unknown }): unknown {
  if (q.ready) return null;
  return (q.layoutId ? q.layout : (q.link ?? q.menu)) ?? null;
}
