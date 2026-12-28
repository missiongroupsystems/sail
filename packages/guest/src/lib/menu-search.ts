import { foldForSearch } from "@sail/ui";
import type { CompiledMenu, CompiledProduct, CompiledSection } from "./types";

/** An open-price item needs staff to key its price (and a manager to approve it), so a guest never sees it. */
export function guestOrderable(p: CompiledProduct | undefined): p is CompiledProduct {
  return p !== undefined && !p.open_price;
}

/**
 * The menu's items whose name holds `q` (from `foldQuery`), in menu order, each once, with the section it is listed in:
 * an open section that lists it if there is one, else the first. A dish that can be ordered from one section is not
 * shown as unavailable because a closed one lists it too.
 */
export function searchGuestMenu(menu: CompiledMenu, q: string): { p: CompiledProduct; section: CompiledSection }[] {
  if (!q) return [];
  const at = new Map<string, number>();
  const out: { p: CompiledProduct; section: CompiledSection }[] = [];
  for (const section of menu.menu.sections)
    for (const i of [...section.items].sort((a, b) => a.sort - b.sort)) {
      const p = menu.products[i.product_id];
      if (!guestOrderable(p) || !foldForSearch(p.name).includes(q)) continue;
      const n = at.get(p.id);
      if (n === undefined) {
        at.set(p.id, out.length);
        out.push({ p, section });
      } else if (section.available_now && !out[n]!.section.available_now) out[n] = { p, section };
    }
  return out;
}
