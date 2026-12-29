import type { RoutingPrinter } from "@sail/shared/routing-cases";
import { ORDER_TYPE_LABEL } from "./labels";
import { SOURCE_LABEL } from "./register";

type Order = { orderType: string; source: string; stationId: string | null };

/** Does a kitchen printer take a line with these tags? `order` left out skips the order type, source and station checks. */
function matches(p: RoutingPrinter, tags: string[], order?: Order): boolean {
  if (p.archived || p.role !== "kitchen") return false;
  // The default kitchen printer with no include tags is a pure fallback: it takes only what no other printer matched.
  if (p.include_tags.length === 0 && p.is_default_kitchen) return false;
  if (p.include_tags.length > 0 && !tags.some((t) => p.include_tags.includes(t))) return false;
  if (p.exclude_tags.length > 0 && tags.some((t) => p.exclude_tags.includes(t))) return false;
  if (!order) return true;
  if (p.station_id && p.station_id !== order.stationId) return false;
  if (p.order_types.length > 0 && !p.order_types.includes(order.orderType)) return false;
  if (p.sources.length > 0 && !p.sources.includes(order.source)) return false;
  return true;
}

const fallbackOf = <P extends RoutingPrinter>(printers: P[]) => printers.find((p) => !p.archived && p.is_default_kitchen && p.role === "kitchen") ?? null;
const limited = (p: RoutingPrinter) => p.station_id !== null || p.order_types.length > 0 || p.sources.length > 0;

/**
 * Which kitchen printers one line of one order prints to, by the register's routing (server services/kitchen-routing.ts),
 * for one outlet's printers. Both are tested against @sail/shared/routing-cases.
 */
export function printsTo<P extends RoutingPrinter>(printers: P[], line: { tags: string[] } & Order): P[] {
  const hit = printers.filter((p) => matches(p, line.tags, line));
  const fallback = fallbackOf(printers);
  return hit.length ? hit : fallback ? [fallback] : [];
}

/** Lower case for the middle of a sentence; initials (POS, the QR of QR ordering) stay as they are. */
const lower = (s: string) => s.split(" ").map((w) => (w === w.toUpperCase() ? w : w.toLowerCase())).join(" ");

/** What limits a printer to some orders, e.g. "delivery only". */
function limitOf(p: RoutingPrinter): string {
  const parts = [...p.order_types.map((t) => lower(ORDER_TYPE_LABEL[t] ?? t)), ...p.sources.map((s) => lower(SOURCE_LABEL[s] ?? s)), ...(p.station_id ? ["one station"] : [])];
  return `${parts.join(", ")} only`;
}

/**
 * Where an item with these tags prints, over every kind of order, for one outlet's printers: e.g. "Kitchen", or
 * "Delivery kitchen (delivery only), otherwise Pass" when the printers it matches take only some orders and the
 * default kitchen printer takes the rest.
 */
export function printsToText(printers: (RoutingPrinter & { name: string })[], tags: string[]): string {
  const hit = printers.filter((p) => matches(p, tags));
  const fallback = fallbackOf(printers);
  // The default kitchen printer takes the orders its limit leaves out too, as the fallback: it takes every order.
  const names = hit.map((p) => (limited(p) && p !== fallback ? `${p.name} (${limitOf(p)})` : p.name));
  if (!hit.length) return fallback?.name ?? "no printer";
  if (hit.some((p) => !limited(p) || p === fallback)) return names.join(", ");
  return `${names.join(", ")}, otherwise ${fallback?.name ?? "no printer"}`;
}

/** The tags kitchen printers route by, to offer as one-click tags. */
export function routedTags(printers: RoutingPrinter[]): string[] {
  return [...new Set(printers.filter((p) => !p.archived && p.role === "kitchen").flatMap((p) => p.include_tags))].sort();
}
