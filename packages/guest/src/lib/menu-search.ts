import { foldForSearch } from "@sail/ui";
import type { CompiledMenu, CompiledProduct, CompiledSection } from "./types";

/** An open-price item needs staff to key its price (and a manager to approve it), so a guest never sees it. */
export function guestOrderable(p: CompiledProduct | undefined): p is CompiledProduct {
  return p !== undefined && !p.open_price;
}

/** The menu's items whose name holds `q` (from `foldQuery`), in menu order, each once, with the section it is listed in. */
export function searchGuestMenu(menu: CompiledMenu, q: string): { p: CompiledProduct; section: CompiledSection }[] {
  if (!q) return [];
  const seen = new Set<string>();
  const out: { p: CompiledProduct; section: CompiledSection }[] = [];
  for (const section of menu.menu.sections)
    for (const i of [...section.items].sort((a, b) => a.sort - b.sort)) {
      const p = menu.products[i.product_id];
      if (!p || seen.has(p.id) || !guestOrderable(p) || !foldForSearch(p.name).includes(q)) continue;
      seen.add(p.id);
      out.push({ p, section });
    }
  return out;
}
