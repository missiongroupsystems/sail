/**
 * Which orders count as checks: in order counts, cover counts and anything worked out from them. Money is not counted
 * here; every amount comes from the register as it always did.
 *
 * An order is empty when nothing on it is still on the bill (every line removed or voided, or none added) and no
 * payment (recorded or reversed, so a tip too) or refund was ever recorded on it. An order with a payment or a refund
 * is never empty. An order whose lines were all voided after they were sent to the kitchen is empty: its voids stay in
 * the void figures, but it is not a check and its covers are not counted.
 *
 * A check is an order that is neither cancelled nor empty. The register says the same in SQL in the `report_orders`
 * view (`is_check`, migration 0076) and in `hasBillSql` (server `services/order-counts.ts`); a test holds the three
 * together. A day with a check has always traded (`tradedSql`: any order not cancelled is trading), so the two rules
 * never disagree; a day can trade with no check (an empty order left open, a drawer opened).
 */
export type CountableOrder = {
  status: string;
  lines: readonly { status: string }[];
  checks: readonly { payments: readonly unknown[]; refunded_total: number }[];
};

/** Nothing on the bill and no payment or refund ever recorded. */
export function isEmptyOrder(o: Omit<CountableOrder, "status">): boolean {
  return !o.lines.some((l) => l.status !== "voided") && !o.checks.some((c) => c.payments.length > 0 || c.refunded_total > 0);
}

/** Counts as a check (and its pax as covers): not cancelled and not empty. */
export function countsAsCheck(o: CountableOrder): boolean {
  return o.status !== "cancelled" && !isEmptyOrder(o);
}
