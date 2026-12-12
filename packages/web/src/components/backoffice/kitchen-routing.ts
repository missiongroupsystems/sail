import type { RoutingPrinter } from "@sail/shared/routing-cases";

/**
 * Which kitchen printers an item prints to, by the register's routing (server services/kitchen-routing.ts), for one
 * outlet's printers. Both are tested against @sail/shared/routing-cases. An order type, source or station left out is
 * not checked: a printer limited to some of them still counts, as some orders reach it.
 */
export function printsTo<P extends RoutingPrinter>(printers: P[], line: { tags: string[]; orderType?: string; source?: string; stationId?: string | null }): P[] {
  const active = printers.filter((p) => !p.archived);
  const fallback = active.find((p) => p.is_default_kitchen && p.role === "kitchen") ?? null;
  const matches = active.filter((p) => {
    if (p.role !== "kitchen") return false;
    if (p.station_id && line.stationId !== undefined && p.station_id !== line.stationId) return false;
    // The default kitchen printer with no include tags is a pure fallback: it takes only what no other printer matched.
    if (p.include_tags.length === 0 && p.is_default_kitchen) return false;
    if (p.include_tags.length > 0 && !line.tags.some((t) => p.include_tags.includes(t))) return false;
    if (p.exclude_tags.length > 0 && line.tags.some((t) => p.exclude_tags.includes(t))) return false;
    if (line.orderType !== undefined && p.order_types.length > 0 && !p.order_types.includes(line.orderType)) return false;
    if (line.source !== undefined && p.sources.length > 0 && !p.sources.includes(line.source)) return false;
    return true;
  });
  return matches.length ? matches : fallback ? [fallback] : [];
}

/** The tags kitchen printers route by, to offer as one-click tags. */
export function routedTags(printers: RoutingPrinter[]): string[] {
  return [...new Set(printers.filter((p) => !p.archived && p.role === "kitchen").flatMap((p) => p.include_tags))].sort();
}
