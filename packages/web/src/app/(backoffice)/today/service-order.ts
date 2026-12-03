import type { FloorTable } from "@/components/backoffice/register";

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const openedAt = (t: FloorTable) => (t.order ? Date.parse(t.order.opened_at) : Infinity);

/**
 * The Service card's order: tables with requests, then QR rounds, waiting, then the longest open first, then by name
 * (Table 2 before Table 10), then id, so equal rows always come out the same way. Time open compares the order's
 * opened_at, not elapsed_seconds, which is truncated to the second at the moment of the read.
 */
export function orderServiceTables(tables: FloorTable[]): FloorTable[] {
  return tables
    .slice()
    .sort((a, b) => (b.requests_waiting - a.requests_waiting) || ((b.order?.pending_rounds ?? 0) - (a.order?.pending_rounds ?? 0)) || (openedAt(a) - openedAt(b) || 0) || byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
