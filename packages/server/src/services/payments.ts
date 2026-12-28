import { and, eq, sql } from "drizzle-orm";
import { formatMoney, freezeFrom, frozenPlacesOf, percentOfCents, PERMISSIONS, roleAtLeast, roundCash, type Role } from "@sail/shared";
import { db, tx } from "../db/client.js";
import { businessDayCloses, checks, merchantSettings, orderLines, orders, paymentIntents, payments, refunds, shifts, tenderTypes } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { Principal } from "../auth/principal.js";
import { orderClosed, paidTotal, repriceOrder, waitingLineIds } from "./orders.js";
import { activeRules } from "./pricing-rules.js";
import { dropEmptyBills, syncAllocations } from "./checks.js";
import { assertBusinessDayOpen, currentBusinessDate } from "./business-day.js";
import { cancelInvoicesOfReversedBills } from "./documents.js";
import { readyIfKitchenDone } from "./kitchen.js";

/**
 * Payments: several tenders per check, part payments until the
 * balance is 0, cash rounding only on a cash tender that settles the balance,
 * the pricing freeze at the first payment, and auto-completion.
 */
export type RecordPaymentInput = {
  paymentId: string;
  checkId: string;
  tenderTypeId: string;
  /** Amount to apply to the balance. For cash, an amount above the balance is treated as the cash tendered. */
  amount: number;
  tendered?: number | null;
  tipCents?: number;
  /** A tip as a percentage (basis points) of the amount applied; the register works out the cents. Not with `tipCents`. */
  tipBps?: number;
  reference?: string | null;
  stationId?: string | null;
};

/** The role a payment with this tender needs: a Manager for a tender that requires approval, else the operation's own. */
export async function paymentRole(merchantId: string, tenderTypeId: string): Promise<Role> {
  const [t] = await db().select({ requiresApproval: tenderTypes.requiresApproval }).from(tenderTypes).where(and(eq(tenderTypes.id, tenderTypeId), eq(tenderTypes.merchantId, merchantId))).limit(1);
  const base = PERMISSIONS["payments.record"].minRole;
  return t?.requiresApproval && !roleAtLeast(base, "manager") ? "manager" : base;
}

export type RecordedPayment = { payment: typeof payments.$inferSelect; check: typeof checks.$inferSelect; changeDue: number; firstPayment: boolean; orderCompleted: boolean };

export async function recordPayment(order: typeof orders.$inferSelect, input: RecordPaymentInput, principal: Principal): Promise<RecordedPayment> {
  const loadCheck = async () => {
    const [row] = await db().select().from(checks).where(and(eq(checks.id, input.checkId), eq(checks.orderId, order.id))).limit(1);
    if (!row) throw AppError.notFound("bill", input.checkId);
    return row;
  };
  let check = await loadCheck();
  const [tender] = await db().select().from(tenderTypes).where(and(eq(tenderTypes.id, input.tenderTypeId), eq(tenderTypes.merchantId, order.merchantId))).limit(1);
  if (!tender || tender.archivedAt) throw AppError.notFound("payment method", input.tenderTypeId);
  if (tender.requiresReference && !input.reference?.trim()) throw AppError.validation(`${tender.name} needs a reference`, { remedy: `Enter the ${tender.name} reference (an account, a room or a voucher number).`, details: { tender_type_id: tender.id } });
  const [settings] = await db().select().from(merchantSettings).where(eq(merchantSettings.merchantId, order.merchantId)).limit(1);
  if (!settings) throw AppError.notFound("merchant settings", order.merchantId);
  const formatCents = (amount: number) => formatMoney(amount, settings);
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw AppError.validation("amount must be a positive number of cents");
  if (input.tipCents != null && (!Number.isInteger(input.tipCents) || input.tipCents < 0)) throw AppError.validation("tip_cents must be zero or a positive number of cents");
  if (input.tipBps != null && input.tipCents != null) throw AppError.validation("Give the tip as tip_cents or as tip_bps, not both", { remedy: "Send tip_bps to preview a percentage, then the tip_cents it returned." });

  const paymentsSoFar = await db().select({ n: sql<number>`count(*)::int` }).from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, "recorded")));
  const firstPayment = (paymentsSoFar[0]?.n ?? 0) === 0;
  const now = new Date();

  if (firstPayment && !order.pricingFrozenAt) {
    // Freeze order-level and minimum-spend results. The re-price runs with the rules
    // active now, so a scheduled rule that switched on since the last edit is reflected on the bill.
    // Each of those rules' places is stored from the same set, so no version written later moves a rule on this order.
    const rules = await activeRules(order.merchantId, now);
    const result = await repriceOrder(order.id, now, rules);
    // The places carry the freeze time, so places left by an earlier freeze are never read as this one's.
    await db().update(orders).set({ pricingFrozenAt: now, frozenAdjustments: freezeFrom(result, rules), frozenRulePlaces: { frozen_at: now.toISOString(), places: frozenPlacesOf(rules) } }).where(eq(orders.id, order.id));
    // Re-price under the frozen context so stored adjustments carry frozen=true. It prices with the same rule set, so a
    // rule saved between the two reads is in neither; with the same rules at their stored places the totals are unchanged.
    await repriceOrder(order.id, now, rules);
    // The bill may have been rebuilt by the re-price: validate the payment against its current balance, never a stale one.
    check = await loadCheck();
  }

  const balance = check.total - check.paidTotal;
  if (balance <= 0 && (await waitingLineIds(order.id)).size) throw new AppError("state_conflict", "A QR order is waiting for acceptance", { remedy: "Accept or reject the QR order first; its items are not on the bill until they are accepted.", details: { allowed_transitions: ["rounds.accept", "rounds.reject"], waiting_round: true } });
  if (balance <= 0) throw AppError.state(`${check.label} is already paid`, [], "Nothing is owed on this bill.");

  let applied = input.amount;
  let tendered: number | null = input.tendered ?? null;
  let rounding = 0;
  let change = 0;
  let tip = input.tipCents ?? 0;
  if (tender.isCash) {
    if (applied > balance) {
      tendered = tendered ?? applied;
      applied = balance;
    }
    // A percentage tip in cash is rounded to the smallest cash amount, so the change can be paid.
    if (input.tipBps != null) tip = roundCash(percentOfCents(tipBasis(applied, check), input.tipBps), settings.cashRoundingIncrement ?? 1).rounded;
    if (applied === balance && settings.cashRoundingIncrement && settings.cashRoundingIncrement > 1) {
      rounding = roundCash(balance, settings.cashRoundingIncrement).roundingCents;
    }
    // A cash tip stays in the drawer: it is part of what the guest hands over, never part of the change.
    // A tip above the bill is a slip of the keypad: say so before any check of the cash it would need.
    assertTipAllowed(settings, tip, check.total, await tipsOn(check.id));
    const step = settings.cashRoundingIncrement ?? 1;
    if (tip % step !== 0) throw AppError.validation(`A cash tip must be a multiple of ${formatCents(step)}, the smallest cash amount`, { remedy: `Round the tip to a multiple of ${formatCents(step)}.`, details: { tip_cents: tip, cash_rounding_increment: step } });
    const due = applied + rounding + tip;
    if (tendered != null) {
      if (tendered < due) throw AppError.validation(`Cash tendered (${formatCents(tendered)}) is less than the amount due (${formatCents(due)})`, { remedy: `Take at least ${formatCents(due)}, or record a part payment of ${formatCents(tendered)}.`, details: { due_cents: due, tendered_cents: tendered, balance } });
      change = tendered - due;
    }
  } else {
    if (input.tipBps != null) tip = percentOfCents(tipBasis(applied, check), input.tipBps);
    if (applied > balance) throw AppError.validation(`${tender.name} payments cannot exceed the balance of ${formatCents(balance)}`, { remedy: "Enter the balance or a smaller part payment.", details: { balance, check_id: check.id, check_total: check.total } });
  }

  if (!tender.isCash) assertTipAllowed(settings, tip, check.total, await tipsOn(check.id));

  const [openShift] = await openShiftFor(order.outletId, input.stationId ?? null);
  // Cash goes into a drawer, and a drawer is counted at a shift's close: cash with no shift open would count nowhere.
  if (tender.isCash && !openShift) throw AppError.invariant("no_open_shift", "No shift is open here to take cash into", "Open a shift (with its float) first, or take the payment by card.");
  // A payment counts on its shift's business day, so the shift's count and the day's Z-report agree across the cutoff.
  const businessDate = openShift?.businessDate ?? (await currentBusinessDate(order.merchantId, order.outletId, now));

  const [payment] = await db()
    .insert(payments)
    .values({
      id: input.paymentId,
      merchantId: order.merchantId,
      outletId: order.outletId,
      orderId: order.id,
      checkId: check.id,
      tenderTypeId: tender.id,
      tenderName: tender.name,
      isCash: tender.isCash,
      amount: applied,
      roundingCents: rounding,
      tendered,
      changeCents: change,
      tipCents: tip,
      reference: input.reference ?? null,
      recordedBy: principal.type === "staff" ? principal.id : null,
      recordedByName: "name" in principal ? principal.name : null,
      stationId: input.stationId ?? null,
      shiftId: openShift?.id ?? null,
      businessDate,
    })
    .returning();

  const newPaid = check.paidTotal + applied;
  const settled = newPaid >= check.total;
  const [updatedCheck] = await db()
    .update(checks)
    .set({ paidTotal: newPaid, roundingTotal: check.roundingTotal + rounding, lockedAt: check.lockedAt ?? now, status: settled ? "paid" : check.status, paidAt: settled ? now : check.paidAt, updatedAt: now })
    .where(eq(checks.id, check.id))
    .returning();

  const completed = await maybeComplete(order.id, now);
  return { payment: payment!, check: updatedCheck!, changeDue: change, firstPayment, orderCompleted: completed };
}

/**
 * What a percentage tip is a percentage of: one base everywhere, the bill's items after discounts, as their prices
 * read (review 5, V8). Fees are left out: a service charge is already paid for service, and a tip on it would tip twice;
 * and so is tax where it is added on top (the US preset). A part payment tips its own share: the amount applied times
 * the items' part of the bill over the bill's total, rounded half up. Where prices include tax, the items' prices
 * include it, as the guest sees them.
 */
export function tipBasis(applied: number, check: { total: number; subtotal: number; discountTotal: number }): number {
  if (check.total <= 0) return applied;
  const items = Math.min(check.total, check.subtotal + check.discountTotal);
  const num = BigInt(applied) * BigInt(Math.max(0, items));
  const den = BigInt(check.total);
  const q = num / den;
  return Number((num - q * den) * 2n >= den ? q + 1n : q);
}

/**
 * A tip is taken only where the merchant has tips on, and a bill's tips together are never more than the bill (a 100% tip): a
 * larger figure is a slip of the keypad, not a tip. The register decides, not the pay screen.
 */
export function assertTipAllowed(settings: { tipsEnabled: boolean; currency: string; locale: string }, tip: number, billTotal: number, tipsSoFar = 0) {
  if (tip > 0 && !settings.tipsEnabled) throw AppError.validation("Tips are turned off for this business", { remedy: "Take the payment without a tip, or ask an Admin to turn tips on in Settings.", details: { tip_cents: tip } });
  if (tipsSoFar + tip <= billTotal) return;
  const max = Math.max(0, billTotal - tipsSoFar);
  const message = tipsSoFar > 0 ? `With the ${formatMoney(tipsSoFar, settings)} already tipped, a tip of ${formatMoney(tip, settings)} is more than the bill of ${formatMoney(billTotal, settings)}` : `A tip of ${formatMoney(tip, settings)} is more than the bill of ${formatMoney(billTotal, settings)}`;
  throw AppError.validation(message, { remedy: `Enter a tip of ${formatMoney(max, settings)} or less.`, details: { tip_cents: tip, max_tip_cents: max } });
}

/** Tips already taken on a bill, by its recorded payments: all of a bill's tips together are capped by the bill. */
export async function tipsOn(checkId: string): Promise<number> {
  const [r] = await db().select({ n: sql<number>`coalesce(sum(${payments.tipCents}),0)::bigint` }).from(payments).where(and(eq(payments.checkId, checkId), eq(payments.status, "recorded")));
  return Number(r?.n ?? 0);
}

/** The open shift a payment or refund at this station counts in: the station's own, else the outlet's shared drawer. */
export function openShiftFor(outletId: string, stationId: string | null) {
  return db()
    .select({ id: shifts.id, businessDate: shifts.businessDate, stationId: shifts.stationId })
    .from(shifts)
    .where(and(eq(shifts.outletId, outletId), eq(shifts.status, "open"), stationId ? sql`(${shifts.stationId} = ${stationId} or ${shifts.stationId} is null)` : sql`${shifts.stationId} is null`))
    .orderBy(sql`${shifts.stationId} nulls last`)
    .limit(1);
}

/** Complete the order when every check is paid and every line is fired or voided. */
export async function maybeComplete(orderId: string, now = new Date()): Promise<boolean> {
  const [o] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!o || o.status === "completed" || o.status === "cancelled") return false;
  const chks = await db().select().from(checks).where(eq(checks.orderId, orderId));
  if (chks.length === 0) return false;
  if (!chks.every((c) => c.total - c.paidTotal <= 0)) return false;
  const [pending] = await db().select({ n: sql<number>`count(*)::int` }).from(orderLines).where(and(eq(orderLines.orderId, orderId), sql`${orderLines.status} in ('pending','held')`));
  if ((pending?.n ?? 0) > 0) return false;
  // An empty bill is a place to move lines to, never a bill: the order closes without it, not with it paid at 0.
  await dropEmptyBills(orderId);
  await db().update(checks).set({ status: "paid", paidAt: now }).where(and(eq(checks.orderId, orderId), eq(checks.status, "open")));
  await db().update(orders).set({ status: "completed", completedAt: now, updatedAt: now }).where(eq(orders.id, orderId));
  await orderClosed(orderId);
  return true;
}

/**
 * An order paid before its last item went completes once nothing is left to send: when that item is sent
 * (`orders.fire`), or when the last unsent line is taken away (`lines.void` before sending, `rounds.reject`), by the
 * same rule as a payment (`maybeComplete`). Pickup and delivery keep their own steps (ready, collected or out for
 * delivery), so only dine-in and takeaway complete here.
 */
export async function completeIfPaid(order: { id: string; orderType: string }, now = new Date()): Promise<boolean> {
  return (order.orderType === "dine_in" || order.orderType === "takeaway") && (await paidTotal(order.id)) > 0 && (await maybeComplete(order.id, now));
}

/**
 * After a write that took away an unsent line: an order that waited only for its unsent lines is settled by the rules
 * that settle it otherwise. Paid in full, it completes as sending its last item would complete it (`completeIfPaid`);
 * else, its kitchen done, it turns ready as the last bump would have made it (`readyIfKitchenDone`). Both do nothing
 * while an unsent line is left. Under the order lock, before the events.
 */
export async function settleWithNothingUnsent(o: { id: string; orderType: string }, now: Date): Promise<"completed" | "ready" | null> {
  if (await completeIfPaid(o, now)) return "completed";
  if (await readyIfKitchenDone(o.id, now)) return "ready";
  return null;
}

/**
 * May this payment be voided? Only a recorded payment on a bill nothing has been refunded from, while the shift it
 * counts in is open and its business day is not closed. Later corrections are refunds.
 */
export async function assertVoidable(order: typeof orders.$inferSelect, payment: typeof payments.$inferSelect) {
  if (payment.status !== "recorded") throw AppError.state(`This payment is already ${payment.status}`, []);
  if (order.status === "cancelled") throw AppError.state("The order is cancelled", []);
  const [refunded] = await db().select({ n: sql<number>`count(*)::int` }).from(refunds).where(eq(refunds.checkId, payment.checkId));
  if ((refunded?.n ?? 0) > 0) throw AppError.invariant("payment_refunded", "Money has already been refunded from this bill", "Correct it with a further refund instead.");
  await assertReversible(payment);
}

/**
 * A recorded payment may be reversed (by a void or a reopen) only while the shift it counts in is open and its business
 * day is not closed: after that its cash has been counted and its day reported, so a correction is a refund.
 */
async function assertReversible(payment: typeof payments.$inferSelect) {
  // Locks, so a void and a shift or business-day close at the same moment run one after the other, never both.
  await tx()`select id from outlets where id = ${payment.outletId} for share`;
  if (payment.shiftId) {
    const [shift] = await tx()<{ status: string }[]>`select status from shifts where id = ${payment.shiftId} for update`;
    if (shift?.status !== "open") throw AppError.invariant("shift_closed", "The shift this payment was taken in is closed", "Use a refund instead (for a terminal payment, give it back on the terminal too).");
  }
  const [closed] = await db().select({ id: businessDayCloses.id }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, payment.outletId), eq(businessDayCloses.businessDate, payment.businessDate))).limit(1);
  if (closed) throw AppError.invariant("business_day_closed", `Business day ${payment.businessDate} is closed`, "Use a refund instead.");
}

/**
 * Reverse a payment taken in error. The bill owes the amount again; an order it completed goes back to open; when no
 * recorded payment is left, the bills unlock and pricing unfreezes, as on a reopen. Returns whether it took a completed
 * order back to open: the caller then appends `order.reopened` as well, so the order's history says so for every reader.
 */
export async function reversePayment(order: typeof orders.$inferSelect, payment: typeof payments.$inferSelect, reason: string, by: Principal, now = new Date()): Promise<{ reopened: boolean }> {
  const reopened = order.status === "completed";
  await db()
    .update(payments)
    .set({ status: "reversed", reversedAt: now, reversedBy: by.type === "staff" ? by.id : null, reversedReason: `voided: ${reason}` })
    .where(eq(payments.id, payment.id));
  const [left] = await db().select({ n: sql<number>`count(*)::int` }).from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, "recorded")));
  const [hasFired] = await db().select({ n: sql<number>`count(*)::int` }).from(orderLines).where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, "fired")));
  const status = order.status === "completed" ? ((hasFired?.n ?? 0) > 0 ? "fired" : "open") : order.status;
  if ((left?.n ?? 0) === 0) {
    await db().update(checks).set({ paidTotal: 0, roundingTotal: 0, status: "open", paidAt: null, lockedAt: null, updatedAt: now }).where(eq(checks.orderId, order.id));
    await db().update(orders).set({ status, completedAt: null, pricingFrozenAt: null, frozenAdjustments: null, frozenRulePlaces: null, updatedAt: now }).where(eq(orders.id, order.id));
    await repriceOrder(order.id, now);
    await syncAllocations(order.id);
    await cancelInvoicesOfReversedBills(order.id, `Payment voided: ${reason}`, by, now);
    return { reopened };
  }
  await db()
    .update(checks)
    .set({ paidTotal: sql`${checks.paidTotal} - ${payment.amount}`, roundingTotal: sql`${checks.roundingTotal} - ${payment.roundingCents}`, status: "open", paidAt: null, updatedAt: now })
    .where(eq(checks.id, payment.checkId));
  if (status !== order.status) await db().update(orders).set({ status, completedAt: null, updatedAt: now }).where(eq(orders.id, order.id));
  await cancelInvoicesOfReversedBills(order.id, `Payment voided: ${reason}`, by, now);
  return { reopened };
}

/**
 * Everything that would refuse a reopen, checked before anyone is asked for a reason or a Manager's PIN (the route runs it
 * ahead of the approval, and the POS asks with a dry run before it shows the sheet).
 */
export async function assertReopenable(order: typeof orders.$inferSelect, now = new Date()) {
  if (order.status !== "completed") throw AppError.state(`Only completed orders can be reopened; this one is ${order.status}`, ["completed → open"]);
  const today = await currentBusinessDate(order.merchantId, order.outletId, now);
  if (order.businessDate !== today) throw AppError.invariant("reopen_same_business_day", `The order belongs to business day ${order.businessDate}`, "Orders can only be reopened on the same business day. Use a refund instead.");
  // A refund has already handed money back against these payments; reversing them as well would double-count.
  const [refunded] = await db().select({ n: sql<number>`count(*)::int` }).from(refunds).where(eq(refunds.orderId, order.id));
  if ((refunded?.n ?? 0) > 0) throw AppError.invariant("order_has_refunds", "This order already has a refund", "Reopening would reverse payments that were partly refunded. Correct the order with a further refund instead.");
  // Every payment it reverses must be one a void could reverse: its shift still open, its day not closed.
  await assertBusinessDayOpen(order.outletId, order.businessDate);
  for (const payment of await db().select().from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, "recorded")))) await assertReversible(payment);
  // Reopening reverses payments in the register only. A terminal payment would stay charged while the order is paid again.
  const [onTerminal] = await db().select({ id: payments.id }).from(payments).innerJoin(paymentIntents, eq(paymentIntents.paymentId, payments.id)).where(and(eq(payments.orderId, order.id), eq(payments.status, "recorded"))).limit(1);
  if (onTerminal) throw AppError.invariant("terminal_payment", "This order was paid on a card terminal, so it cannot be reopened", "Void the terminal payment (it is given back at the provider), or refund it in the register and give it back on the terminal by hand.");
}

/** Reopen a completed order on the same business day: payments reversed, checks unlocked, pricing unfrozen, order back to fired/open. */
export async function reopenOrder(order: typeof orders.$inferSelect, principal: Principal, reason: string, now = new Date()) {
  await assertReopenable(order, now);
  const reversed = await db()
    .update(payments)
    .set({ status: "reversed", reversedAt: now, reversedBy: principal.type === "staff" ? principal.id : null, reversedReason: `reopened: ${reason}` })
    .where(and(eq(payments.orderId, order.id), eq(payments.status, "recorded")))
    .returning({ id: payments.id, amount: payments.amount, tender: payments.tenderName });
  await db().update(checks).set({ paidTotal: 0, roundingTotal: 0, status: "open", paidAt: null, lockedAt: null, updatedAt: now }).where(eq(checks.orderId, order.id));
  const [hasFired] = await db().select({ n: sql<number>`count(*)::int` }).from(orderLines).where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, "fired")));
  await db().update(orders).set({ status: (hasFired?.n ?? 0) > 0 ? "fired" : "open", completedAt: null, pricingFrozenAt: null, frozenAdjustments: null, frozenRulePlaces: null, updatedAt: now }).where(eq(orders.id, order.id));
  await repriceOrder(order.id, now);
  await syncAllocations(order.id);
  const cancelled = await cancelInvoicesOfReversedBills(order.id, `Order reopened: ${reason}`, principal, now);
  return { reversed, cancelled };
}
