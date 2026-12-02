import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { allocateLine, currencyExponent, ownBillTax, resolveTaxRate, settleSplit, sumTaxes, type BaseRow, type BillTaxItem, type TaxSlot, type BillDocument, type Share, type TaxAmount, type TaxRate } from "@sail/shared";
import { asSystem, assertNotSettled, db, tx } from "../db/client.js";
import { brands, checkAllocations, checks, invoiceCancellations, merchantSettings, orderAdjustmentLines, orderAdjustments, orderLines, orders, outlets, payments, refundLines, refunds, tables } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { modifierLabel } from "../lib/modifier-label.js";
import { waitingLineIds } from "./orders.js";

/**
 * Checks (bills) and allocations. In v0.6 every order has one
 * check; the model already supports N checks and shares, which v0.7 uses for
 * splits. `syncAllocations` runs after every re-price: unlocked checks are
 * rebuilt from the current line components; a check with a payment is locked
 * and its allocations never change.
 */

export type CheckRow = typeof checks.$inferSelect;

export async function checksFor(orderId: string): Promise<CheckRow[]> {
  return db().select().from(checks).where(eq(checks.orderId, orderId)).orderBy(asc(checks.index));
}

/**
 * The number a new bill takes: one after the highest on the order, never a count. Closing an order drops an empty bill
 * and the others keep their numbers (a pre-bill may already have been printed with one), so Bill 1 and Bill 3 can be
 * all that is left, and a count would give a number already in use.
 */
export const nextBillIndex = (chks: readonly { index: number }[]): number => chks.reduce((n, c) => Math.max(n, c.index), 0) + 1;

export async function ensureFirstCheck(order: { id: string; merchantId: string; outletId: string }): Promise<CheckRow[]> {
  const existing = await checksFor(order.id);
  if (existing.length) return existing;
  const [row] = await db().insert(checks).values({ id: randomUUID(), merchantId: order.merchantId, outletId: order.outletId, orderId: order.id, index: 1, label: "Bill 1" }).returning();
  return [row!];
}

type LineComp = { id: string; taxClassId: string; base: number; discount: number; fee: number; feeTax: number; taxes: TaxAmount[]; taxAmount: number; total: number; adjustments: Record<string, { amount: number; tax: number }> };

async function lineComponents(orderId: string): Promise<LineComp[]> {
  const [all, adjLines, waiting] = await Promise.all([
    db().select().from(orderLines).where(and(eq(orderLines.orderId, orderId), sql`${orderLines.status} <> 'voided'`)).orderBy(asc(orderLines.sort), asc(orderLines.createdAt), asc(orderLines.id)),
    db().select({ adjustmentId: orderAdjustmentLines.adjustmentId, orderLineId: orderAdjustmentLines.orderLineId, amount: orderAdjustmentLines.amount, taxAmount: orderAdjustmentLines.taxAmount }).from(orderAdjustmentLines).innerJoin(orderAdjustments, eq(orderAdjustments.id, orderAdjustmentLines.adjustmentId)).where(eq(orderAdjustments.orderId, orderId)),
    waitingLineIds(orderId),
  ]);
  // A QR round staff have not accepted is on no bill.
  const lines = waiting.size ? all.filter((l) => !waiting.has(l.id)) : all;
  return lines.map((l) => ({
    id: l.id,
    taxClassId: l.taxClassId,
    base: l.baseAmount,
    discount: l.discountAmount,
    fee: l.feeAmount,
    feeTax: adjLines.filter((a) => a.orderLineId === l.id).reduce((n, a) => n + a.taxAmount, 0),
    taxes: l.taxes.map((t) => ({ name: t.name, bps: t.bps, amount: t.amount })),
    taxAmount: l.taxAmount,
    total: l.total,
    adjustments: Object.fromEntries(adjLines.filter((a) => a.orderLineId === l.id).map((a) => [a.adjustmentId, { amount: a.amount, tax: a.taxAmount }])),
  }));
}

/**
 * Rebuild allocations for unlocked checks from the current pricing. Lines with
 * no allocation yet go to the first unlocked check (a new one when every check
 * is locked). Empty bills are kept (staff add an empty bill, then move items
 * onto it); re-splitting or unsplitting replaces the set. Returns the checks
 * after the sync.
 */
export async function syncAllocations(orderId: string, opts: { sharesByLine?: Map<string, Share[]> } = {}): Promise<CheckRow[]> {
  assertNotSettled("syncAllocations");
  const [order] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) throw AppError.notFound("order", orderId);
  let chks = await ensureFirstCheck(order);
  const [comps, existing] = await Promise.all([lineComponents(orderId), db().select().from(checkAllocations).where(inArray(checkAllocations.checkId, chks.map((c) => c.id)))]);
  const lockedIds = new Set(chks.filter((c) => c.lockedAt).map((c) => c.id));
  const taxAdds = order.taxMode === "exclusive";

  // Lines whose allocations include a locked check are fixed.
  const fixedLines = new Set(existing.filter((a) => lockedIds.has(a.checkId)).map((a) => a.orderLineId));

  // Target for lines with no allocations: the first open, unlocked check, else a new one. A bill the order's close
  // marked paid without a payment (one kept for its digital receipt, or one whose items came to nothing) is listed but not
  // payable, so a line there could be neither paid nor moved once a void reopens the order.
  let target = chks.find((c) => !c.lockedAt && c.status === "open");
  const unallocated = comps.filter((l) => !existing.some((a) => a.orderLineId === l.id) && !opts.sharesByLine?.has(l.id));
  if (unallocated.length && !target) {
    const index = nextBillIndex(chks);
    const [row] = await db().insert(checks).values({ id: randomUUID(), merchantId: order.merchantId, outletId: order.outletId, orderId, index, label: `Bill ${index}` }).returning();
    chks = [...chks, row!];
    target = row!;
  }

  // Shares per line across the ordered checks.
  const sharesFor = (line: LineComp): Share[] => {
    const given = opts.sharesByLine?.get(line.id);
    if (given) return given;
    const mine = existing.filter((a) => a.orderLineId === line.id);
    if (mine.length === 0) return chks.map((c) => (c.id === target!.id ? { num: 1, den: 1 } : { num: 0, den: 1 }));
    return chks.map((c) => {
      const a = mine.find((x) => x.checkId === c.id);
      return a ? { num: a.shareNum, den: a.shareDen } : { num: 0, den: 1 };
    });
  };

  const unlockedCheckIds = chks.filter((c) => !c.lockedAt).map((c) => c.id);
  if (unlockedCheckIds.length) {
    // Every allocation on an unlocked check that is not pinned by a paid bill is rebuilt from scratch (this also drops voided lines).
    const rebuilt = comps.filter((l) => !fixedLines.has(l.id));
    const byLine = new Map(rebuilt.map((l) => [l.id, l]));
    const fixed = [...fixedLines];
    await db().delete(checkAllocations).where(and(inArray(checkAllocations.checkId, unlockedCheckIds), fixed.length ? notInArray(checkAllocations.orderLineId, fixed) : sql`true`));
    // One balance for the whole split: each line's odd cents go to the bill that has had the fewest, so even bills stay within a cent.
    const balance = chks.map(() => 0);
    const values = rebuilt.flatMap((line) => {
      const shares = sharesFor(line);
      const parts = allocateLine({ base: line.base, discount: line.discount, fee: line.fee, taxes: line.taxes, adjustments: line.adjustments }, shares, { taxAddsToTotal: taxAdds, balance });
      return chks
        .map((c, i) => ({ c, p: parts[i]!, s: shares[i]! }))
        .filter(({ s }) => s.num > 0)
        .map(({ c, p, s }) => ({ merchantId: order.merchantId, checkId: c.id, orderLineId: line.id, shareNum: s.num, shareDen: s.den, base: p.base, discount: p.discount, fee: p.fee, tax: p.tax, taxes: p.taxes, total: p.total, adjustments: p.adjustments }));
    });
    if (new Set(values.map((v) => v.checkId)).size > 1) {
      const rows: (BaseRow & { discount: number })[] = values.map((v) => ({ check: chks.findIndex((c) => c.id === v.checkId), lineId: v.orderLineId, shareNum: v.shareNum, shareDen: v.shareDen, taxes: v.taxes, tax: v.tax, total: v.total, base: v.base, discount: v.discount }));
      // A bill's own tax is its rate times its own amounts: its cents of each line's net amount and of each taxed fee,
      // each at its own rate (review 5, V1), so a bill whose own roundings already add up to the order moves nothing.
      const rates = await taxRatesOf(order);
      const items = (check: number): BillTaxItem[] =>
        billTaxItems(
          rows.flatMap((r, i) => (r.check === check ? [{ lineId: r.lineId, base: r.base, discount: r.discount, adjustments: values[i]!.adjustments }] : [])),
          rates,
        );
      // What each line can give: its tax on its own amount, and each taxed fee's tax on it, each at its own rate.
      const slots = (lineId: string): TaxSlot[] => {
        const l = byLine.get(lineId)!;
        const fees = Object.entries(l.adjustments).flatMap(([adjId, v]) => {
          const cls = rates.feeClass.get(adjId);
          return cls ? [{ id: adjId, group: rates.groupOf(cls), tax: v.tax }] : [];
        });
        return [{ id: "net", group: rates.groupOf(l.taxClassId), tax: l.taxAmount - l.feeTax }, ...fees];
      };
      // Under per-rate rounding each bill's tax is its own rounding, but for the fewest cents the order's one rounding
      // needs (the order's tax always wins); with tax on top the bills' totals are then evened out.
      const moved = settleSplit(rows, { perRate: order.taxRounding === "per_rate", taxAddsToTotal: taxAdds, taxMode: taxAdds ? "exclusive" : "inclusive", items, slots });
      rows.forEach((r, i) => Object.assign(values[i]!, { base: r.base, taxes: r.taxes, tax: r.tax, total: r.total }));
      // A cent moved on a fee's tax moves on that fee's line too, and on the line's (whole) allocation of it.
      for (const [lineId, bySlot] of moved.slots) {
        for (const [slot, d] of bySlot) {
          if (slot === "net" || d === 0) continue;
          const v = values.find((x) => x.orderLineId === lineId)!;
          v.adjustments = { ...v.adjustments, [slot]: { amount: v.adjustments[slot]!.amount, tax: v.adjustments[slot]!.tax + d } };
          await db().update(orderAdjustmentLines).set({ taxAmount: sql`${orderAdjustmentLines.taxAmount} + ${d}` }).where(and(eq(orderAdjustmentLines.adjustmentId, slot), eq(orderAdjustmentLines.orderLineId, lineId)));
        }
      }
      // With tax in prices a taxed amount's taxable is its amount less its tax: a cent moved on one taxed amount changes the
      // taxable of that amount's rate only (a fee at 20% on 10% food leaves the line's 10% taxable as it was).
      const groupOf = (lineId: string, slot: string) => slots(lineId).find((x) => x.id === slot)?.group ?? "";
      for (const [lineId, byKey] of moved.lines) await moveLineTax(lineId, byKey, taxAdds, [...(moved.slots.get(lineId) ?? new Map<string, number>())].map(([slot, d]) => ({ group: groupOf(lineId, slot), d })));
    }
    if (values.length) await db().insert(checkAllocations).values(values);
  }

  // Recompute totals for unlocked checks from their allocations (tax by component is added up in code).
  const allocs = unlockedCheckIds.length ? await db().select({ checkId: checkAllocations.checkId, base: checkAllocations.base, discount: checkAllocations.discount, fee: checkAllocations.fee, tax: checkAllocations.tax, taxes: checkAllocations.taxes, total: checkAllocations.total }).from(checkAllocations).where(inArray(checkAllocations.checkId, unlockedCheckIds)) : [];
  const sums = unlockedCheckIds.map((checkId) => {
    const mine = allocs.filter((a) => a.checkId === checkId);
    const add = (k: "base" | "discount" | "fee" | "tax" | "total") => mine.reduce((s, a) => s + a[k], 0);
    return { checkId, base: add("base"), discount: add("discount"), fee: add("fee"), tax: add("tax"), taxes: sumTaxes(mine.map((a) => a.taxes)), total: add("total") };
  });
  const now = new Date();
  const refreshed: CheckRow[] = [];
  for (const c of chks) {
    if (c.lockedAt) {
      refreshed.push(c);
      continue;
    }
    const s = sums.find((x) => x.checkId === c.id)!;
    if (s.base === c.subtotal && s.discount === c.discountTotal && s.fee === c.feeTotal && s.tax === c.taxTotal && s.total === c.total && JSON.stringify(s.taxes) === JSON.stringify(c.taxes)) {
      refreshed.push(c);
      continue;
    }
    const [row] = await db()
      .update(checks)
      .set({ subtotal: s.base, discountTotal: s.discount, feeTotal: s.fee, taxTotal: s.tax, taxes: s.taxes, total: s.total, status: s.total === 0 && c.paidTotal === 0 ? "open" : c.status, updatedAt: now })
      .where(eq(checks.id, c.id))
      .returning();
    refreshed.push(row!);
  }
  return refreshed;
}

/**
 * Which of these bills a digital receipt names. Read as the register in the request's own transaction (as a re-split
 * moves receipts, splits.ts): an agent's database role has no access to receipts (a receipt's link is a credential),
 * and only the ids of bills the caller already reads are asked about.
 */
async function billsWithReceipts(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await asSystem(() => tx()<{ check_id: string }[]>`select distinct check_id from digital_receipts where check_id in ${tx()(ids)}`);
  return new Set(rows.map((r) => r.check_id));
}

/**
 * An empty bill holds no line and never took a payment: By item or Add a bill made it and nothing was moved onto it,
 * or its lines were moved off. It is a place to move lines to while the order is open, never a bill to pay, so the
 * order closes without it: the register drops it rather than record it as paid at 0. A bill with a document behind it
 * (an invoice, a cancelled one, a digital receipt) is kept, and so is the order's lowest-numbered bill when every bill is
 * empty. A print job does not keep it: a job carries its own copy of the bill it printed (the label too), which reprints
 * and reroutes use, and nothing reads the bill back by the job's `check_id`.
 */
export async function dropEmptyBills(orderId: string): Promise<void> {
  let empty = await db()
    .select({ id: checks.id })
    .from(checks)
    .where(
      and(
        eq(checks.orderId, orderId),
        isNull(checks.invoiceNo),
        sql`not exists (select 1 from check_allocations a where a.check_id = ${checks.id})`,
        sql`not exists (select 1 from payments p where p.check_id = ${checks.id})`,
        sql`not exists (select 1 from invoice_cancellations x where x.check_id = ${checks.id})`,
      ),
    )
    .orderBy(asc(checks.index));
  const receipted = await billsWithReceipts(empty.map((c) => c.id));
  empty = empty.filter((c) => !receipted.has(c.id));
  if (empty.length === 0) return;
  const [all] = await db().select({ n: sql<number>`count(*)::int` }).from(checks).where(eq(checks.orderId, orderId));
  const ids = empty.map((c) => c.id).slice(empty.length === (all?.n ?? 0) ? 1 : 0);
  if (ids.length) await db().delete(checks).where(inArray(checks.id, ids));
}

/**
 * A closed bill with no line, no payment and no document: an empty bill an older register closed as paid at 0 (one
 * kept at close because a print job named it, or from before empty bills were dropped). It is not shown. A bill with an invoice, a cancelled one or a digital
 * receipt is always shown, as `dropEmptyBills` always keeps it.
 */
const isClosedEmptyBill = (c: CheckRow, allocated: ReadonlySet<string>, paidOn: ReadonlySet<string>, documented: ReadonlySet<string>) => c.status !== "open" && !allocated.has(c.id) && !paidOn.has(c.id) && !documented.has(c.id) && !c.invoiceNo && c.paidTotal === 0 && c.refundedTotal === 0;

/** Apply a split's moved tax cents to a line (its order and its other figures are unchanged; the order's tax still adds up). */
async function moveLineTax(lineId: string, byKey: Map<string, number>, taxAdds: boolean, bySlot: { group: string; d: number }[]) {
  const [l] = await db().select().from(orderLines).where(eq(orderLines.id, lineId)).limit(1);
  if (!l) return;
  const d = [...byKey.values()].reduce((a, b) => a + b, 0);
  if (d === 0 && [...byKey.values()].every((x) => x === 0)) return;
  const taxableChange = (key: string) => bySlot.filter((x) => x.group.split("+").includes(key)).reduce((n, x) => n + x.d, 0);
  const taxes = l.taxes.map((t) => ({ ...t, amount: t.amount + (byKey.get(`${t.bps}|${t.name}`) ?? 0), taxable: taxAdds ? t.taxable : t.taxable - taxableChange(`${t.bps}|${t.name}`) }));
  await db().update(orderLines).set({ taxes, taxAmount: l.taxAmount + d, total: taxAdds ? l.total + d : l.total }).where(eq(orderLines.id, lineId));
}

/** Manual adjustments with a stored amount on a paid bill's line cannot be removed: refund the bill instead. */
export async function assertAdjustmentUnlocked(orderId: string, applicationId: string) {
  const [row] = await db()
    .select({ label: checks.label })
    .from(orderAdjustments)
    .innerJoin(orderAdjustmentLines, eq(orderAdjustmentLines.adjustmentId, orderAdjustments.id))
    .innerJoin(checkAllocations, eq(checkAllocations.orderLineId, orderAdjustmentLines.orderLineId))
    .innerJoin(checks, eq(checks.id, checkAllocations.checkId))
    .where(and(eq(orderAdjustments.orderId, orderId), eq(orderAdjustments.manualApplicationId, applicationId), isNotNull(checks.lockedAt)))
    .limit(1);
  if (row) throw AppError.invariant("check_locked_by_payment", `${row.label} is paid and includes this discount`, `Refund ${row.label} to change it.`);
}

/** Sum of recorded payments on the order (for pay-before-firing and change-type guards). */
export async function paidTotalFor(orderId: string): Promise<number> {
  const [row] = await db().select({ s: sql<number>`coalesce(sum(amount),0)::bigint` }).from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, "recorded")));
  return row?.s ?? 0;
}

/** A line on a locked (paid) check cannot be changed or voided; refund it instead. */
export async function assertLineUnlocked(lineId: string) {
  const [row] = await db()
    .select({ label: checks.label })
    .from(checkAllocations)
    .innerJoin(checks, eq(checks.id, checkAllocations.checkId))
    .where(and(eq(checkAllocations.orderLineId, lineId), isNotNull(checks.lockedAt)))
    .limit(1);
  if (row) throw AppError.invariant("check_locked_by_payment", `${row.label} is paid`, `Refund ${row.label} to change this item.`);
}

export type CheckSnapshot = {
  id: string;
  index: number;
  label: string;
  status: string;
  seat_no: number | null;
  totals: { subtotal: number; discount_total: number; fee_total: number; tax_total: number; taxes: TaxAmount[]; total: number };
  paid_total: number;
  rounding_total: number;
  /** Tips on the bill's recorded payments. */
  tip_total: number;
  /** What the guest was charged on the bill's recorded payments: amounts, cash rounding and tips. */
  charged_total: number;
  refunded_total: number;
  balance: number;
  locked: boolean;
  invoice_no: string | null;
  /** Invoices of this bill cancelled by a credit note when a reopen or void reversed its payment (oldest first). */
  cancelled_invoices: { id: string; invoice_no: string; credit_note_no: string; cancelled_at: string }[];
  /** The line the bill prints when its tax for a rate carries rounding so the bills add up to the order's tax (N2). */
  tax_note: string | null;
  /** `refunded_quantity` is how many units of the line were already refunded from this bill (a refund by amount refunds none). */
  allocations: { line_id: string; share: string; base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number; refunded_quantity: number }[];
  payments: { id: string; tender_type_id: string; tender: string; is_cash: boolean; amount: number; rounding_cents: number; tendered: number | null; change_cents: number; tip_cents: number; reference: string | null; status: string; recorded_by: string | null; created_at: string; reversal: "void" | "reopen" | null; reversed_at: string | null }[];
};

export async function checkSnapshots(orderId: string): Promise<CheckSnapshot[]> {
  const stored = await checksFor(orderId);
  if (stored.length === 0) return [];
  const ids = stored.map((c) => c.id);
  const refundedIds = stored.filter((c) => c.refundedTotal > 0).map((c) => c.id);
  const [allocs, pays, refunded, cancelled] = await Promise.all([
    db().select().from(checkAllocations).where(inArray(checkAllocations.checkId, ids)),
    db().select().from(payments).where(inArray(payments.checkId, ids)).orderBy(asc(payments.createdAt)),
    refundedIds.length
      ? db().select({ checkId: refunds.checkId, lineId: refundLines.orderLineId, quantity: sql<number>`sum(${refundLines.quantity})::int` }).from(refundLines).innerJoin(refunds, eq(refunds.id, refundLines.refundId)).where(inArray(refunds.checkId, refundedIds)).groupBy(refunds.checkId, refundLines.orderLineId)
      : Promise.resolve([]),
    db().select({ id: invoiceCancellations.id, checkId: invoiceCancellations.checkId, invoiceNo: invoiceCancellations.invoiceNo, creditNoteNo: invoiceCancellations.creditNoteNo, createdAt: invoiceCancellations.createdAt }).from(invoiceCancellations).where(inArray(invoiceCancellations.checkId, ids)).orderBy(asc(invoiceCancellations.createdAt)),
  ]);
  // An empty bill closed as paid at 0 (stored before the register dropped empty bills at close) loads, and is left out.
  const allocated = new Set(allocs.map((a) => a.checkId));
  const paidOn = new Set(pays.map((p) => p.checkId));
  const cancelledOn = new Set(cancelled.map((x) => x.checkId));
  const candidates = stored.filter((c) => isClosedEmptyBill(c, allocated, paidOn, cancelledOn));
  // Receipts are asked about only for a bill that would otherwise be left out (rare: one stored by an older version).
  const receipted = await billsWithReceipts(candidates.map((c) => c.id));
  const kept = stored.filter((c) => !candidates.includes(c) || receipted.has(c.id));
  const chks = kept.length ? kept : stored;
  const recorded = (checkId: string) => pays.filter((p) => p.checkId === checkId && p.status === "recorded");
  // The same note the printed bill and the invoice carry, so the POS Bill screen says it too (review 2, N2).
  const [order] = chks.length > 1 ? await db().select({ id: orders.id, taxRounding: orders.taxRounding, taxMode: orders.taxMode, taxRates: orders.taxRates, outletId: orders.outletId, orderType: orders.orderType }).from(orders).where(eq(orders.id, orderId)).limit(1) : [];
  const noteRates = order?.taxRounding === "per_rate" ? await taxRatesOf(order) : null;
  const skipFor = sharedWithPaid(chks, allocs);
  const taxNote = (c: (typeof chks)[number]) => (order && noteRates ? (splitTaxNote(allocs.filter((a) => a.checkId === c.id), noteRates, order.taxMode, skipFor(c.id)) ?? null) : null);
  return chks.map((c) => ({
    id: c.id,
    index: c.index,
    label: c.label,
    status: c.status,
    seat_no: c.seatNo,
    totals: { subtotal: c.subtotal, discount_total: c.discountTotal, fee_total: c.feeTotal, tax_total: c.taxTotal, taxes: c.taxes, total: c.total },
    paid_total: c.paidTotal,
    rounding_total: c.roundingTotal,
    tip_total: recorded(c.id).reduce((n, p) => n + p.tipCents, 0),
    charged_total: recorded(c.id).reduce((n, p) => n + p.amount + p.roundingCents + p.tipCents, 0),
    refunded_total: c.refundedTotal,
    balance: c.total - c.paidTotal,
    locked: c.lockedAt != null,
    invoice_no: c.invoiceNo,
    cancelled_invoices: cancelled.filter((x) => x.checkId === c.id).map((x) => ({ id: x.id, invoice_no: x.invoiceNo, credit_note_no: x.creditNoteNo, cancelled_at: x.createdAt.toISOString() })),
    tax_note: taxNote(c),
    allocations: allocs.filter((a) => a.checkId === c.id).map((a) => ({ line_id: a.orderLineId, share: a.shareNum === a.shareDen ? "1" : `${a.shareNum}/${a.shareDen}`, base: a.base, discount: a.discount, fee: a.fee, tax: a.tax, taxes: a.taxes, total: a.total, refunded_quantity: refunded.find((r) => r.checkId === c.id && r.lineId === a.orderLineId)?.quantity ?? 0 })),
    payments: pays.filter((p) => p.checkId === c.id).map((p) => ({ id: p.id, tender_type_id: p.tenderTypeId, tender: p.tenderName, is_cash: p.isCash, amount: p.amount, rounding_cents: p.roundingCents, tendered: p.tendered, change_cents: p.changeCents, tip_cents: p.tipCents, reference: p.reference, status: p.status, recorded_by: p.recordedByName, created_at: p.createdAt.toISOString(), reversal: p.status !== "reversed" ? null : p.reversedReason?.startsWith("reopened:") ? ("reopen" as const) : ("void" as const), reversed_at: p.reversedAt?.toISOString() ?? null })),
  }));
}

/** Build the bill document (pre-bill, receipt) for one check from stored data. */
export async function billDocumentFor(checkId: string, kind: "prebill" | "receipt", extra: { jobId?: string; stationName?: string | null; serverName?: string | null; digitalReceiptUrl?: string } = {}): Promise<BillDocument> {
  const [c] = await db().select().from(checks).where(eq(checks.id, checkId)).limit(1);
  if (!c) throw AppError.notFound("check", checkId);
  const [o] = await db().select().from(orders).where(eq(orders.id, c.orderId)).limit(1);
  if (!o) throw AppError.notFound("order", c.orderId);
  const [outlet] = await db().select().from(outlets).where(eq(outlets.id, o.outletId)).limit(1);
  const [brand] = await db().select().from(brands).where(eq(brands.id, o.brandId)).limit(1);
  const [settings] = await db().select().from(merchantSettings).where(eq(merchantSettings.merchantId, o.merchantId)).limit(1);
  if (!settings) throw AppError.notFound("merchant settings", o.merchantId);
  const table = o.tableId ? (await db().select({ name: tables.name }).from(tables).where(eq(tables.id, o.tableId)).limit(1))[0] : null;
  const allocs = await db().select().from(checkAllocations).where(eq(checkAllocations.checkId, checkId));
  const lines = allocs.length ? await db().select().from(orderLines).where(inArray(orderLines.id, allocs.map((a) => a.orderLineId))).orderBy(asc(orderLines.sort)) : [];
  const adjs = await db().select().from(orderAdjustments).where(eq(orderAdjustments.orderId, o.id)).orderBy(asc(orderAdjustments.sort));
  const pays = await db().select().from(payments).where(and(eq(payments.checkId, checkId), eq(payments.status, "recorded"))).orderBy(asc(payments.createdAt));
  const allChecks = await checksFor(o.id);
  const orderAllocs = allChecks.length > 1 ? await db().select({ checkId: checkAllocations.checkId, orderLineId: checkAllocations.orderLineId }).from(checkAllocations).where(inArray(checkAllocations.checkId, allChecks.map((x) => x.id))) : [];
  // "Bill 2 of 3" counts the bills the order lists that have something on them: an empty bill (a place to move items
  // to, or one closed at 0 and not listed) is not one of the bills the guests pay.
  const paidOn = allChecks.length > 1 ? new Set((await db().select({ checkId: payments.checkId }).from(payments).where(eq(payments.orderId, o.id))).map((p) => p.checkId)) : new Set<string>();
  const counted = allChecks.filter((x) => x.id === checkId || paidOn.has(x.id) || orderAllocs.some((a) => a.checkId === x.id));

  const adjustmentTotals = new Map<string, number>();
  for (const a of allocs) for (const [adjId, v] of Object.entries(a.adjustments)) adjustmentTotals.set(adjId, (adjustmentTotals.get(adjId) ?? 0) + v.amount);

  return {
    header: {
      outlet_name: outlet?.name ?? "Outlet",
      brand_name: brand?.name ?? "Brand",
      order_no: o.orderNo,
      order_type: o.orderType as BillDocument["header"]["order_type"],
      table_name: table?.name,
      pax: o.pax ?? undefined,
      customer_ref: o.customerRef ?? undefined,
      server_name: extra.serverName ?? o.openedByName ?? undefined,
      station_name: extra.stationName ?? undefined,
      printed_at: new Date().toISOString(),
      job_id: extra.jobId ?? "pending",
      time_zone: settings.timezone,
      locale: settings.locale,
    },
    kind,
    currency: settings.currency,
    currency_exponent: currencyExponent(settings.currency),
    // "Bill 2 of 3" only while the numbers run 1 to N: after an empty bill was dropped (Bill 1, Bill 3) a count would not match them.
    check_label: counted.length > 1 && counted.every((x, i) => x.index === i + 1) ? `${c.label} of ${counted.length}` : c.label,
    lines: lines.map((l) => {
      const a = allocs.find((x) => x.orderLineId === l.id)!;
      return { quantity: l.quantity, name: l.name, unit_price: l.unitPrice, amount: a.base, modifiers: l.modifiers.map((m) => ({ name: modifierLabel(m), price: m.price * m.quantity * l.quantity, unit_price: m.price * m.quantity })), seat_no: l.seatNo ?? undefined, share: a.shareNum === a.shareDen ? undefined : `${a.shareNum}/${a.shareDen}` };
    }),
    adjustments: adjs.filter((a) => (adjustmentTotals.get(a.id) ?? 0) !== 0).map((a) => ({ name: a.name, amount: adjustmentTotals.get(a.id)!, kind: a.kind as "fee" | "discount" })),
    totals: { subtotal: c.subtotal, discount_total: c.discountTotal, fee_total: c.feeTotal, tax_total: c.taxTotal, taxes: c.taxes, total: c.total, tax_mode: o.taxMode as "inclusive" | "exclusive" },
    payments: kind === "receipt" ? pays.map((p) => ({ tender: p.tenderName, amount: p.amount, rounding_cents: p.roundingCents || undefined, reference: p.reference ?? undefined, tip: p.tipCents || undefined, change: p.changeCents || undefined, tendered: p.changeCents && p.tendered ? p.tendered : undefined, charged: p.tipCents || p.roundingCents ? p.amount + p.roundingCents + p.tipCents : undefined })) : undefined,
    paid_total: kind === "receipt" && pays.length > 1 ? pays.reduce((n, p) => n + p.amount + p.roundingCents + p.tipCents, 0) : undefined,
    balance: c.total - c.paidTotal > 0 ? c.total - c.paidTotal : undefined,
    tax_note: o.taxRounding === "per_rate" && allChecks.length > 1 ? splitTaxNote(allocs, ratesFrom(o, lines, adjs), o.taxMode, sharedWithPaid(allChecks, orderAllocs)(checkId)) : undefined,
    invoice_no: c.invoiceNo ?? undefined,
    footer_lines: settings.receiptFooter ? settings.receiptFooter.split("\n") : undefined,
    outlet_phone: settings.receiptShowOutletPhone && outlet?.phone ? outlet.phone : undefined,
    ...registrations(settings, outlet),
    digital_receipt_url: extra.digitalReceiptUrl,
  };
}

/** What a bill's own tax needs: each line's and each taxed fee's rate on this order. */
type OrderRates = { lineClass: Map<string, string>; feeClass: Map<string, string>; components: (taxClassId: string) => BillTaxItem["components"]; groupOf: (taxClassId: string) => string };

async function taxRatesOf(order: Pick<typeof orders.$inferSelect, "id" | "taxRates" | "outletId" | "orderType">): Promise<OrderRates> {
  const [lines, adjs] = await Promise.all([
    db().select({ id: orderLines.id, taxClassId: orderLines.taxClassId }).from(orderLines).where(eq(orderLines.orderId, order.id)),
    db().select({ id: orderAdjustments.id, kind: orderAdjustments.kind, taxClassId: orderAdjustments.taxClassId }).from(orderAdjustments).where(eq(orderAdjustments.orderId, order.id)),
  ]);
  return ratesFrom(order, lines, adjs);
}

function ratesFrom(order: { taxRates: TaxRate[]; outletId: string; orderType: string }, lines: { id: string; taxClassId: string }[], adjs: { id: string; kind: string; taxClassId: string | null }[]): OrderRates {
  const cache = new Map<string, BillTaxItem["components"]>();
  const components = (cls: string) => {
    let c = cache.get(cls);
    if (!c) {
      try {
        c = resolveTaxRate(order.taxRates, cls, order.outletId, order.orderType as Parameters<typeof resolveTaxRate>[3]).components;
      } catch {
        c = [];
      }
      cache.set(cls, c);
    }
    return c;
  };
  return {
    lineClass: new Map(lines.map((l) => [l.id, l.taxClassId])),
    feeClass: new Map(adjs.filter((a) => a.kind === "fee" && a.taxClassId != null).map((a) => [a.id, a.taxClassId!])),
    components,
    groupOf: (cls) => components(cls).map((c) => `${c.bps}|${c.name}`).join("+"),
  };
}

/** A bill's taxed amounts: its cents of each line's net amount at the line's rate, and of each taxed fee at the fee's. */
function billTaxItems(allocs: { lineId: string; base: number; discount: number; adjustments: Record<string, { amount: number }> }[], rates: OrderRates): BillTaxItem[] {
  const out: BillTaxItem[] = [];
  for (const a of allocs) {
    const cls = rates.lineClass.get(a.lineId);
    if (cls) out.push({ components: rates.components(cls), amount: a.base + a.discount });
    for (const [adjId, v] of Object.entries(a.adjustments)) {
      const fee = rates.feeClass.get(adjId);
      if (fee && v.amount !== 0) out.push({ components: rates.components(fee), amount: v.amount });
    }
  }
  return out;
}

/**
 * When a split bill's tax for a rate is not its own rounding (the cent the order's single rounding leaves goes to one
 * bill), the bill says so in one line; otherwise nothing is printed. Its own rounding is `ownBillTax` of its amounts,
 * as `syncAllocations` reckons it, so the note is on a bill exactly when one of its rates carries such a cent (review 5, V1).
 */
function splitTaxNote(allocs: (typeof checkAllocations.$inferSelect)[], rates: OrderRates, taxMode: string, skip: ReadonlySet<string>): string | undefined {
  // Lines this bill shares with another, paid bill keep the figures that bill fixed: the split decided only the rest.
  const mine = allocs.filter((a) => !skip.has(a.orderLineId));
  const own = ownBillTax(billTaxItems(mine.map((a) => ({ lineId: a.orderLineId, base: a.base, discount: a.discount, adjustments: a.adjustments })), rates), taxMode === "inclusive" ? "inclusive" : "exclusive");
  const taxes = sumTaxes(mine.map((a) => a.taxes));
  for (const t of taxes) if ((own.get(`${t.bps}|${t.name}`)?.own ?? 0) !== t.amount) return "Tax includes rounding so the bills add up to the order's tax.";
  return undefined;
}

/** For each bill, the lines it shares with another bill that is paid (locked): their allocations were fixed there. */
function sharedWithPaid(chks: { id: string; lockedAt: Date | null }[], allocs: { checkId: string; orderLineId: string }[]) {
  const locked = new Set(chks.filter((c) => c.lockedAt).map((c) => c.id));
  return (checkId: string) => new Set(allocs.filter((a) => a.checkId !== checkId && locked.has(a.checkId) && allocs.some((b) => b.checkId === checkId && b.orderLineId === a.orderLineId)).map((a) => a.orderLineId));
}

/** The outlet's legal identity as printed: its legal name when it has one, and its registration numbers, each after the merchant's label for it. */
export function registrations(settings: typeof merchantSettings.$inferSelect, outlet: typeof outlets.$inferSelect | undefined): Pick<BillDocument, "legal_name" | "business_registration" | "tax_registration"> {
  return {
    legal_name: outlet?.legalName || undefined,
    business_registration: outlet?.businessRegistrationNo ? { label: settings.businessRegistrationLabel, value: outlet.businessRegistrationNo } : undefined,
    tax_registration: outlet?.taxRegistrationNo ? { label: settings.taxRegistrationLabel, value: outlet.taxRegistrationNo } : undefined,
  };
}

export { isNull };
