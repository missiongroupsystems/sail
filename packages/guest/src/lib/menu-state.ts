import type { MenuItemState } from "@sail/ui";
import type { CompiledProduct, CompiledSection } from "./types";

/**
 * The line under a closed section's heading. The compiled menu gives a section no reason of its own, only whether it is
 * open now, so it is the plain one: a dish's own reason comes from the dish's schedule, not the section's.
 */
export const SECTION_CLOSED = "Not available right now";

/**
 * How a dish's row reads. In a closed section the heading says why once; a dish adds its own line only when its reason
 * differs. In search results there is no heading, so a dish there always carries the reason.
 */
export function itemState(product: CompiledProduct, section: CompiledSection, canOrder: boolean, inSearch = false): { state: MenuItemState; reason: string | null } {
  if (product.sold_out) return { state: "sold_out", reason: null };
  const own = product.available_now ? null : (product.unavailable_reason ?? null);
  if (!section.available_now) {
    const heading = SECTION_CLOSED;
    if (inSearch) return { state: "unavailable", reason: own ?? heading };
    return { state: "unavailable", reason: own && own !== heading ? own : null };
  }
  if (!product.available_now) return { state: "unavailable", reason: own ?? "Not available right now" };
  return { state: canOrder ? "orderable" : "browse", reason: null };
}
