import type { MenuItemState } from "@sail/ui";
import type { CompiledProduct, CompiledSection } from "./types";

/**
 * The one reason a diner reads for a dish or a section that cannot be ordered now. The register's own reasons ("Not
 * available at this time", "Not available at this outlet or channel") are for staff; sold out has its own label.
 */
export const NOT_AVAILABLE = "Not available right now";

/**
 * How a dish's row reads. In a closed section the line under the heading says it once, so the dish adds nothing. In
 * search results there is no heading, so a dish there carries the plain reason.
 */
export function itemState(product: CompiledProduct, section: CompiledSection, canOrder: boolean, inSearch = false): { state: MenuItemState; reason: string | null } {
  if (product.sold_out) return { state: "sold_out", reason: null };
  if (!section.available_now) return { state: "unavailable", reason: inSearch ? NOT_AVAILABLE : null };
  if (!product.available_now) return { state: "unavailable", reason: NOT_AVAILABLE };
  return { state: canOrder ? "orderable" : "browse", reason: null };
}
