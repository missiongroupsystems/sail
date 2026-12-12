import type { CheckSnapshot, SnapshotLine } from "../api/types";
import type { Screen } from "../state/nav";

/**
 * A station's own auto-lock (`auto_lock_seconds`): seconds without a touch, 0 for "After each order", null for the
 * register's idle limit. The register's limit stays the ceiling: a longer station value would only meet the session's
 * own expiry, so the smaller of the two wins. "After each order" keeps the register's limit for a station left alone.
 */
export function idleLockSeconds(stationSeconds: number | null | undefined, registerSeconds: number): number {
  if (stationSeconds == null || stationSeconds <= 0) return registerSeconds;
  return Math.min(stationSeconds, registerSeconds);
}

/** The screen dims for the last 10 s only on a timer long enough for it: on a shorter one it would dim most of the wait. */
export function idleWarns(seconds: number): boolean {
  return seconds >= 30;
}

/**
 * "After each order": whether the station locks now, after a Send (`sent`), on leaving the paid screen (`paid`) or on
 * leaving the order for the floor (`left`). Never with a line still unsent, or a bill part paid; after a payment, not
 * while another bill of the order still owes money (Next bill).
 */
export function locksAfterOrder(
  stationSeconds: number | null | undefined,
  event: "sent" | "paid" | "left",
  order: { lines: Pick<SnapshotLine, "status">[]; checks: Pick<CheckSnapshot, "status" | "paid_total" | "balance">[] } | null | undefined,
): boolean {
  if (stationSeconds !== 0 || !order) return false;
  if (order.lines.some((l) => l.status === "pending")) return false;
  const open = order.checks.filter((c) => c.status === "open" && c.balance > 0);
  if (open.some((c) => c.paid_total > 0)) return false;
  return event !== "paid" || open.length === 0;
}

/**
 * The order a move between screens leaves, if any: from an order, its bill or its pay screen to anywhere that is not
 * that order (the sub-header's back, a top tab, another order). Moving between an order's own screens leaves nothing.
 */
export function orderLeft(from: Screen, to: Screen): string | null {
  if (from.kind !== "order" && from.kind !== "bill" && from.kind !== "pay") return null;
  return "orderId" in to && to.orderId === from.orderId ? null : from.orderId;
}
