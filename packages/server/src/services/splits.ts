import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { evenShares, sharedAmong, type Share } from "@sail/shared";
import { asSystem, db } from "../db/client.js";
import { checkAllocations, checks, digitalReceipts, invoiceCancellations, orderLines, paymentIntents, payments } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { checksFor, nextBillIndex, syncAllocations, type CheckRow } from "./checks.js";
import { assertNotWaiting } from "./orders.js";

/**
 * Bill splitting: evenly by N, by seat, or by item with equal
 * shares for shared lines. Every mode ends in `syncAllocations` with an explicit
 * share vector per line, so the allocator is the only place amounts are split.
 * Splits are free until the first payment; a paid bill's allocations are fixed.
 */

async function assertNoLockedChecks(orderId: string) {
  const [locked] = await db().select({ label: checks.label }).from(checks).where(and(eq(checks.orderId, orderId), isNotNull(checks.lockedAt))).limit(1);
  if (locked) throw AppError.invariant("check_locked_by_payment", `${locked.label} is paid`, `Refund ${locked.label} to change the split.`);
}

/**
 * A card payment waiting on the terminal is pinned to its bill. Bills keep their ids across a re-split, so moving items
 * under it would let the approval pay for a bill whose items changed: no split, unsplit or move until it has finished.
 */
async function assertNoPendingTerminalPayment(orderId: string) {
  const [pending] = await db().select({ id: paymentIntents.id }).from(paymentIntents).where(and(eq(paymentIntents.orderId, orderId), eq(paymentIntents.state, "pending"))).limit(1);
  if (pending) throw new AppError("state_conflict", "A card payment is waiting on the terminal", { remedy: "Cancel it or wait for it to finish, then split the bill.", details: { intent_id: pending.id } });
}

async function liveLines(orderId: string) {
  return db().select().from(orderLines).where(and(eq(orderLines.orderId, orderId), sql`${orderLines.status} <> 'voided'`));
}

/**
 * Make the order's checks `n` (labels Bill 1..n, optional seat numbers). The existing bills are reused in order, so a
 * voided or reversed payment keeps the bill it was taken on; a bill left over hands its reversed payments, their
 * digital receipts to Bill 1 before it goes (a bill that had an invoice cancelled is always kept). Payments are never deleted.
 */
async function resetChecks(order: { id: string; merchantId: string; outletId: string }, n: number, seats: (number | null)[] = []): Promise<CheckRow[]> {
  await assertNoLockedChecks(order.id);
  await assertNoPendingTerminalPayment(order.id);
  const existing = await checksFor(order.id);
  // A numbered tax invoice records its bill as it was; re-splitting would change or remove that bill under it.
  const invoiced = existing.find((c) => c.invoiceNo);
  if (invoiced) throw AppError.state(`${invoiced.label} has tax invoice ${invoiced.invoiceNo}`, [], "Keep the bills as they are: the invoice records this split.");
  // An invoice cancelled by a credit note (a reopen or a void reversed its bill's payment) does not hold the split: both
  // documents are stored as they were issued and rendered from that copy, never from the bill's lines, and the credit
  // note already reversed that bill in full (review 5 W2). The cancellation row is append-only and names its bill, so
  // that bill is kept: it takes the place of a bill without one when the new split has fewer bills.
  const holders = existing.length ? new Set((await db().select({ checkId: invoiceCancellations.checkId }).from(invoiceCancellations).where(inArray(invoiceCancellations.checkId, existing.map((c) => c.id)))).map((r) => r.checkId)) : new Set<string>();
  if (holders.size > n) throw AppError.state(`${holders.size} bills had a tax invoice that was cancelled`, [], `Split into ${holders.size} bills or more: a bill whose invoice was cancelled stays on the order.`); // plural-ok: holders.size exceeds n, which is at least 1, so it is never one.
  for (let i = n; i < existing.length; i++) {
    if (!holders.has(existing[i]!.id)) continue;
    const slot = existing.slice(0, n).findLastIndex((c) => !holders.has(c.id));
    [existing[slot], existing[i]] = [existing[i]!, existing[slot]!];
    // The bill that gives up its place is going; its number is freed first so the kept bill can take it.
    await db().update(checks).set({ index: 1000 + existing[i]!.index }).where(eq(checks.id, existing[i]!.id));
  }
  const rows: CheckRow[] = [];
  for (let i = 1; i <= n; i++) {
    const seatNo = seats[i - 1] ?? null;
    const values = { index: i, label: seatNo != null ? `Bill ${i} · Seat ${seatNo}` : `Bill ${i}`, seatNo };
    const old = existing[i - 1];
    const [row] = old ? await db().update(checks).set({ ...values, updatedAt: new Date() }).where(eq(checks.id, old.id)).returning() : await db().insert(checks).values({ id: randomUUID(), merchantId: order.merchantId, outletId: order.outletId, orderId: order.id, ...values }).returning();
    rows.push(row!);
  }
  const leftOver = existing.slice(n);
  if (leftOver.length) {
    const ids = leftOver.map((c) => c.id);
    await db().update(payments).set({ checkId: rows[0]!.id }).where(inArray(payments.checkId, ids));
    // An agent's role is denied receipts (a receipt's link is a credential). The bills are this order's, read under the
    // caller's own access, so the move runs as the register, in this transaction: a dry run or a refusal undoes it too.
    await asSystem(() => db().update(digitalReceipts).set({ checkId: rows[0]!.id }).where(inArray(digitalReceipts.checkId, ids)));
    await db().delete(checks).where(inArray(checks.id, ids));
  }
  return rows;
}

export async function splitEven(order: { id: string; merchantId: string; outletId: string }, n: number): Promise<CheckRow[]> {
  if (!Number.isInteger(n) || n < 1 || n > 20) throw AppError.validation("Split between 1 and 20 bills");
  await resetChecks(order, n);
  const lines = await liveLines(order.id);
  const shares = new Map<string, Share[]>(lines.map((l) => [l.id, evenShares(n)]));
  return syncAllocations(order.id, { sharesByLine: shares });
}

/** One bill per seat; shared lines (no seat) split evenly across the seats, or left on a separate "Shared" bill when `shared` is `manual`. */
export async function splitBySeat(order: { id: string; merchantId: string; outletId: string }, shared: "even" | "manual"): Promise<CheckRow[]> {
  await assertNoPendingTerminalPayment(order.id);
  const lines = await liveLines(order.id);
  const seats = [...new Set(lines.map((l) => l.seatNo).filter((s): s is number => s != null))].sort((a, b) => a - b);
  if (seats.length === 0) throw AppError.invariant("no_seats", "No items have a seat number", "Assign seats to the items first, or split evenly.");
  const hasShared = lines.some((l) => l.seatNo == null);
  const n = seats.length + (hasShared && shared === "manual" ? 1 : 0);
  const chks = await resetChecks(order, n, [...seats, ...(hasShared && shared === "manual" ? [null] : [])]);
  if (hasShared && shared === "manual") await db().update(checks).set({ label: "Shared" }).where(eq(checks.id, chks[n - 1]!.id));
  const sharesByLine = new Map<string, Share[]>();
  for (const l of lines) {
    if (l.seatNo != null) sharesByLine.set(l.id, sharedAmong(n, [seats.indexOf(l.seatNo)]));
    else if (shared === "even") sharesByLine.set(l.id, sharedAmong(n, seats.map((_, i) => i)));
    else sharesByLine.set(l.id, sharedAmong(n, [n - 1]));
  }
  return syncAllocations(order.id, { sharesByLine });
}

export type AllocationMove = { line_id: string; check_ids: string[] };

/**
 * By item: put each listed line wholly on one bill, or share it equally between
 * the listed bills (a bottle three ways). Unlisted lines keep their allocation.
 * `add_checks` appends empty bills first; they stay (empty) until items are
 * moved onto them or the order is re-split. Lines on a paid bill cannot move.
 */
export async function allocateLines(order: { id: string; merchantId: string; outletId: string }, moves: AllocationMove[], addChecks = 0): Promise<CheckRow[]> {
  await assertNoPendingTerminalPayment(order.id);
  await assertNotWaiting(order.id, moves.map((m) => m.line_id));
  let chks = await checksFor(order.id);
  for (let i = 0; i < addChecks; i++) {
    const index = nextBillIndex(chks);
    const [row] = await db().insert(checks).values({ id: randomUUID(), merchantId: order.merchantId, outletId: order.outletId, orderId: order.id, index, label: `Bill ${index}` }).returning();
    chks = [...chks, row!];
  }
  const locked = new Set(chks.filter((c) => c.lockedAt).map((c) => c.id));
  const lineIds = moves.map((m) => m.line_id);
  const existing = lineIds.length ? await db().select().from(checkAllocations).where(inArray(checkAllocations.orderLineId, lineIds)) : [];
  const sharesByLine = new Map<string, Share[]>();
  for (const m of moves) {
    if (existing.some((a) => a.orderLineId === m.line_id && locked.has(a.checkId))) {
      const lockedLabel = chks.find((c) => locked.has(c.id) && existing.some((a) => a.orderLineId === m.line_id && a.checkId === c.id))!.label;
      throw AppError.invariant("check_locked_by_payment", `${lockedLabel} is paid`, `Refund ${lockedLabel} to move items out of it.`);
    }
    const idx = m.check_ids.map((id) => chks.findIndex((c) => c.id === id));
    if (idx.some((i) => i < 0)) throw AppError.notFound("bill");
    // A bill closed without a payment (kept for its digital receipt; listed, but not payable) is no place for an item either.
    if (idx.some((i) => locked.has(chks[i]!.id) || chks[i]!.status !== "open")) throw AppError.invariant("check_locked_by_payment", "Items cannot be moved onto a paid bill", "Choose an unpaid bill.");
    sharesByLine.set(m.line_id, sharedAmong(chks.length, idx));
  }
  return syncAllocations(order.id, { sharesByLine });
}

export async function unsplit(order: { id: string; merchantId: string; outletId: string }): Promise<CheckRow[]> {
  await resetChecks(order, 1);
  const lines = await liveLines(order.id);
  return syncAllocations(order.id, { sharesByLine: new Map(lines.map((l) => [l.id, [{ num: 1, den: 1 }]])) });
}
