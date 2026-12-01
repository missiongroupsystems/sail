import type { printers } from "../db/schema/index.js";

/**
 * Kitchen routing: which kitchen printers and kitchen display destinations a sent line goes to. Shared by the printing
 * service (services/printing.ts) and the kitchen display service (services/kitchen.ts), so neither imports the other.
 */

type PrinterRow = typeof printers.$inferSelect;

/** What routing reads from a target: a kitchen printer, or a kitchen display destination in the same shape. */
export type RouteTarget = Pick<PrinterRow, "id" | "role" | "archivedAt" | "stationId" | "includeTags" | "excludeTags" | "orderTypes" | "sources" | "isDefaultKitchen">;

/** Does a kitchen printer's routing rule match a line fired from `stationId`? */
export function printerMatches(p: RouteTarget, line: { tags: string[]; source: string }, order: { orderType: string }, stationId: string | null): boolean {
  if (p.role !== "kitchen" || p.archivedAt) return false;
  if (p.stationId && p.stationId !== stationId) return false;
  // The default kitchen printer with no include tags is a pure fallback: it takes only items no other printer matched.
  if (p.includeTags.length === 0 && p.isDefaultKitchen) return false;
  if (p.includeTags.length > 0 && !line.tags.some((t) => p.includeTags.includes(t))) return false;
  if (p.excludeTags.length > 0 && line.tags.some((t) => p.excludeTags.includes(t))) return false;
  if (p.orderTypes.length > 0 && !p.orderTypes.includes(order.orderType)) return false;
  if (p.sources.length > 0 && !p.sources.includes(line.source)) return false;
  return true;
}

/** Group lines by target printer following the routing rules; unmatched lines go to the default kitchen printer. */
export function routeLines<T extends RouteTarget, L extends { id: string; tags: string[]; source: string }>(all: T[], lines: L[], order: { orderType: string }, stationId: string | null): { printer: T; lines: L[] }[] {
  const active = all.filter((p) => !p.archivedAt);
  const fallback = active.find((p) => p.isDefaultKitchen && p.role === "kitchen") ?? null;
  const byPrinter = new Map<string, { printer: T; lines: L[] }>();
  for (const line of lines) {
    // Outlet printers match by tags; station printers additionally only for their station.
    let targets = active.filter((p) => (p.stationId ? p.stationId === stationId : true) && printerMatches(p, line, order, stationId));
    // A station printer that matched takes the line alongside any outlet printer that matched (bar station prints the drink at the bar too).
    if (targets.length === 0 && fallback) targets = [fallback];
    for (const p of targets) {
      const slot = byPrinter.get(p.id) ?? { printer: p, lines: [] };
      slot.lines.push(line);
      byPrinter.set(p.id, slot);
    }
  }
  return [...byPrinter.values()];
}
