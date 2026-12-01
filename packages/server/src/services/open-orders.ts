import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { guestRounds, orderLines } from "../db/schema/index.js";

/**
 * What the order and course services both read about an order, in a module that imports neither, so they import it
 * and not each other (an import cycle makes the order the two load in decide which exports exist when the other runs).
 */

export const OPEN_STATUSES = ["open", "fired", "ready", "out_for_delivery"] as const;

/**
 * Lines of a guest's QR round that staff have not accepted yet. They are not part of the order: not priced into its
 * total, on no bill, not payable, and never on a receipt or invoice. Accepting the round prices them; rejecting it
 * voids them.
 */
export async function waitingLineIds(orderId: string): Promise<Set<string>> {
  const rows = await db()
    .select({ id: orderLines.id })
    .from(orderLines)
    .innerJoin(guestRounds, eq(guestRounds.id, orderLines.roundId))
    .where(and(eq(orderLines.orderId, orderId), eq(guestRounds.status, "pending"), sql`${orderLines.status} <> 'voided'`));
  return new Set(rows.map((r) => r.id));
}
