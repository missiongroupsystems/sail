"use client";

import { Button, Checkbox, Icon, Money, SegmentedControl, Sheet, Skeleton, taxRows, type BillCardLine, type BillCardRow, useLocale, modifierLabel } from "@sail/ui";
import { KeyRound } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { CheckSnapshot, OrderSnapshot, PaymentIntent, SnapshotLine } from "../api/types";
import { Frame } from "../components/Frame";
import { usePos } from "../components/PosContext";
import { GREY_PILL, PANEL, PANEL_LABEL } from "../components/styles";
import { CheckBillCard } from "../components/TipLeft";
import { RefundSheet } from "../components/RefundSheet";
import { posKeys, useOrder, usePaymentIntents } from "../hooks/queries";
import { dropHeldWrite, flushHeldWrite, holdWrite, landHeldWrite, roleAtLeast, useOrderActions } from "../hooks/useOrderActions";
import { ORDER_TYPE_LABEL } from "../lib/format";
import { useNavStore } from "../state/nav";
import { useUiStore } from "../state/ui";

type Mode = "one" | "even" | "seat" | "item";

const MODE_LABEL: Record<Mode, string> = { one: "One bill", even: "Even", seat: "By seat", item: "By item" };
const FRACTIONS: Record<string, string> = { "1/2": "½", "1/3": "⅓", "1/4": "¼", "1/5": "⅕", "1/6": "⅙", "1/8": "⅛" };

/** How the bills are currently split, read from the register's allocations. */
function detectMode(order: OrderSnapshot): Mode {
  const checks = order.checks;
  if (checks.length <= 1) return "one";
  if (checks.every((c) => c.seat_no != null)) return "seat";
  const n = checks.length;
  const live = order.lines.filter((l) => l.status !== "voided");
  const even = live.length > 0 && live.every((l) => checks.every((c) => c.allocations.some((a) => a.line_id === l.id && a.share === `1/${n}`)));
  return even ? "even" : "item";
}

/** A bill with no line and no payment: a place to move lines to while splitting by item, never one to pay. */
export const isEmptyBill = (check: CheckSnapshot) => check.allocations.length === 0 && check.payments.length === 0;

/** The bills that count: an empty one is not a bill yet. */
export const billCount = (checks: CheckSnapshot[]) => checks.filter((c) => !isEmptyBill(c)).length;

export const shareText = (share: string) => FRACTIONS[share] ?? (share === "1" ? "" : share);

/** The register's label already names the seat of a by-seat bill ("Bill 1 · Seat 1"). */
export function billLabel(check: CheckSnapshot): string {
  return check.label;
}

/** Rows under a bill's lines: every figure as the register returned it. */
export function billRows(check: CheckSnapshot, taxMode: string): BillCardRow[] {
  const tax = taxRows(check.totals.taxes, taxMode);
  const rows: BillCardRow[] = [];
  if (check.totals.discount_total !== 0) rows.push({ key: "discount", label: "Discounts", cents: check.totals.discount_total });
  if (check.totals.fee_total !== 0) rows.push({ key: "fee", label: "Service and fees", cents: check.totals.fee_total });
  for (const t of tax.before) rows.push({ key: t.key, label: t.label, cents: t.amount });
  rows.push({ key: "total", label: "Total", cents: check.totals.total, kind: "total" });
  for (const t of tax.after) rows.push({ key: t.key, label: t.label, cents: t.amount });
  if (check.paid_total > 0) rows.push({ key: "paid", label: "Paid", cents: check.paid_total, kind: "paid" });
  if (check.rounding_total !== 0) rows.push({ key: "rounding", label: "Cash rounding", cents: check.rounding_total });
  if (check.refunded_total > 0) rows.push({ key: "refunded", label: "Refunded", cents: -check.refunded_total });
  if (check.paid_total > 0 && check.status === "open") rows.push({ key: "balance", label: "Balance", cents: check.balance, kind: "balance" });
  return rows;
}

/** A paid bill: paid or part paid, or closed. */
const holdsSplit = (c: CheckSnapshot) => c.locked || c.payments.some((p) => p.status === "recorded") || c.status !== "open";

/**
 * Why the register would refuse a new split now, else null: the one rule for every split control and for a count of
 * bills still held when the screen is left. `lines`: moving lines between bills, which a paid bill does not stop (its
 * own lines stay put). `bills`: making the bills again (One, Even, By seat), which a tax invoice also stops.
 */
function splitLock(o: OrderSnapshot, intents: readonly PaymentIntent[] | undefined, scope: "lines" | "split" | "bills" = "split"): string | null {
  if (o.status === "completed" || o.status === "cancelled") return "The order is closed.";
  const held = scope !== "lines" && o.checks.find(holdsSplit);
  if (held) return `${held.label} is paid. Refund it to change the split.`;
  if (intents?.some((i) => i.state === "pending")) return "A card payment is waiting on the terminal. Cancel it or wait for it to finish, then split the bill.";
  const invoiced = scope === "bills" && o.checks.find((c) => c.invoice_no);
  if (invoiced) return `${invoiced.label} has tax invoice ${invoiced.invoice_no}. Keep the bills as they are: the invoice records this split.`;
  return null;
}

/**
 * The Bill screen: One / Even / By seat / By item, bills as
 * cards with the register's figures, "Order total … across N bills", Pre-bill and Pay
 * per bill, and the lock on paid bills.
 */
export function BillScreen({ orderId }: { orderId: string }) {
  const { money } = useLocale();
  const { tablesById, offline, staff } = usePos();
  const back = useNavStore((s) => s.back);
  const openPay = useNavStore((s) => s.openPay);
  const notify = useUiStore((s) => s.notify);
  const inFlight = useUiStore((s) => (s.inFlight[orderId] ?? 0) > 0);
  const order = useOrder(orderId);
  const intents = usePaymentIntents(orderId);
  const actions = useOrderActions(orderId);
  const snap = order.data;

  const [mode, setMode] = useState<Mode | null>(null);
  const [shared, setShared] = useState<"even" | "manual">("even");
  const [selectedLine, setSelectedLine] = useState<string | null>(null);
  const [sharing, setSharing] = useState<SnapshotLine | null>(null);
  const [refundCheck, setRefundCheck] = useState<CheckSnapshot | null>(null);
  const [evenN, setEvenN] = useState<number | null>(null);
  /**
   * A count of bills chosen on Even is held back 250 ms, so a run of taps sends only the last; a mode chosen in between
   * drops it. Any other write to the order (Pre-bill, a payment) sends it first, and leaving the screen sends it, unless
   * the register would refuse the split by then (`splitLock`): then it is dropped.
   */
  const qc = useQueryClient();
  const dropPendingEven = () => dropHeldWrite(orderId);
  useEffect(
    () => () => {
      const now = qc.getQueryData<OrderSnapshot>(posKeys.order(orderId));
      if (now && splitLock(now, qc.getQueryData<PaymentIntent[]>(posKeys.paymentIntents(orderId)), "bills")) dropHeldWrite(orderId);
      else flushHeldWrite(orderId);
    },
    [orderId, qc],
  );
  /** Counts of bills sent and not landed yet: Pay and Pre-bill are busy meanwhile. */
  const [countsSending, setCountsSending] = useState(0);
  /** The bill whose Pay waits for a count of bills to land. */
  const [payWaiting, setPayWaiting] = useState<string | null>(null);
  /** The last count of bills chosen; an earlier one that fails leaves the chips alone. */
  const lastCount = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (snap && mode === null) setMode(detectMode(snap));
  }, [snap, mode]);
  useEffect(() => {
    if (snap && (snap.status === "cancelled" || snap.status === "completed")) back();
  }, [snap, back]);

  const live = useMemo(() => (snap?.lines ?? []).filter((l) => l.status !== "voided" && !l.optimistic), [snap]);
  const linesById = useMemo(() => new Map(live.map((l) => [l.id, l])), [live]);
  const paidChecks = useMemo(() => (snap?.checks ?? []).filter(holdsSplit), [snap]);
  const lockReason = snap ? splitLock(snap, intents.data) : null;
  const billsLock = snap ? splitLock(snap, intents.data, "bills") : null;
  const linesLock = snap ? splitLock(snap, intents.data, "lines") : null;
  // A bill whose invoice was cancelled by a credit note stays on the order through any re-split (review 5 W2): with more
  // than one, the order cannot go back to fewer bills than that.
  const keepAtLeast = (snap?.checks ?? []).filter((c) => c.cancelled_invoices?.length).length;
  // By seat makes one bill per seat (and one Shared bill for lines without a seat when they are assigned by hand).
  const seatBills = new Set((snap?.lines ?? []).filter((l) => l.status !== "voided" && l.seat_no != null).map((l) => l.seat_no)).size;
  const keepReason = keepAtLeast > 1 ? `This order keeps ${keepAtLeast} bills: each had an invoice that was cancelled.` : null;
  const lockedLineIds = useMemo(() => new Set(paidChecks.flatMap((c) => c.allocations.map((a) => a.line_id))), [paidChecks]);
  const canPay = roleAtLeast(staff.role, "cashier");
  /** The bill whose Pay is the screen's one primary: the first one still owing. */
  const nextToPay = snap?.checks.find((c) => c.status === "open" && c.balance > 0)?.id ?? null;

  if (!snap || mode === null) {
    return (
      <Frame sub={{ back: { label: "Order", onPress: back }, title: "Bill" }}>
        <div className="flex flex-1 gap-4 p-4">
          <Skeleton className="h-full w-[300px]" />
          <Skeleton className="h-full flex-1" />
        </div>
      </Frame>
    );
  }

  const table = snap.table_id ? tablesById.get(snap.table_id) : null;
  const backLabel = snap.order_type === "dine_in" ? `Table ${table?.name ?? ""}` : snap.order_no;
  // The total is in the foot; the header names the order.
  const title = [snap.pax ? `${snap.pax} ${snap.pax === 1 ? "guest" : "guests"}` : ORDER_TYPE_LABEL[snap.order_type], `Order ${snap.order_no}`].join(" · ");

  const switchMode = async (next: Mode) => {
    if (next === mode) return;
    dropPendingEven();
    setSelectedLine(null);
    const prev = mode;
    setMode(next);
    let ok: OrderSnapshot | null = null;
    if (next === "one") ok = await actions.unsplit();
    else if (next === "even") {
      const n = Math.min(20, Math.max(2, keepAtLeast, snap.pax ?? 2));
      setEvenN(n);
      ok = await actions.splitEven(n);
    } else if (next === "seat") ok = await actions.splitBySeat(shared);
    // By item from one bill: a second, empty bill beside it, every line still whole on Bill 1, not an even ½/½ (review 3, S8).
    else if (snap.checks.length < 2) ok = await actions.allocate([], 1);
    // From an even split every line is on every bill, so no bill could take one: the lines go whole onto Bill 1 and the
    // other bills wait, empty, for the lines moved onto them.
    else if (prev === "even") {
      const first = snap.checks.find((c) => !c.locked);
      const onABill = live.filter((l) => snap.checks.some((c) => c.allocations.some((a) => a.line_id === l.id)));
      ok = first ? await actions.allocate(onABill.map((l) => ({ line_id: l.id, check_ids: [first.id] }))) : null;
    } else ok = snap;
    if (!ok) setMode(prev);
  };

  /** Adds one empty bill; the register keeps it and the current allocation stays as it is. */
  const addBill = async () => {
    // The new bill appears beside the others; the Lines panel already says what to do next.
    await actions.allocate([], 1);
  };

  const changeEven = (n: number) => {
    setEvenN(n);
    const mine = ++lastCount.current;
    holdWrite(orderId, 250, async () => {
      setCountsSending((k) => k + 1);
      try {
        const ok = await actions.splitEven(n, { held: true });
        // The last count chosen did not go through: the chips show the register's count again.
        if (!ok && lastCount.current === mine) setEvenN(null);
        return ok;
      } finally {
        setCountsSending((k) => k - 1);
      }
    });
  };

  const changeShared = async (s: "even" | "manual") => {
    setShared(s);
    await actions.splitBySeat(s);
  };

  const moveTo = async (check: CheckSnapshot) => {
    if (!selectedLine) return;
    setSelectedLine(null);
    // The line shows on its new bill at once; a toast would only cover the Lines panel's buttons (review 5 W5).
    await actions.allocate([{ line_id: selectedLine, check_ids: [check.id] }]);
  };

  const shareBetween = async (line: SnapshotLine, checkIds: string[]) => {
    setSharing(null);
    setSelectedLine(null);
    await actions.allocate([{ line_id: line.id, check_ids: checkIds }]);
  };

  const whereIs = (lineId: string): string => {
    const on = snap.checks.filter((c) => c.allocations.some((a) => a.line_id === lineId));
    if (on.length === 0) return "Not on a bill";
    if (on.length === 1) return on[0]!.label;
    // "Shared · ½ on Bill 1, ½ on Bill 2": each bill's own share, named.
    return `Shared · ${on.map((c) => { const sh = c.allocations.find((a) => a.line_id === lineId)?.share ?? ""; return `${shareText(sh) || sh} on ${c.label}`; }).join(", ")}`;
  };

  const canPick = (mode === "item" || (mode === "seat" && shared === "manual")) && !offline && !linesLock;
  const modeOptions = (["one", "even", "seat", "item"] as Mode[]).map((m) => ({
    id: m,
    label: MODE_LABEL[m],
    isDisabled: (Boolean(m === "item" ? lockReason : billsLock) || ((m === "one" || (m === "seat" && seatBills < keepAtLeast)) && Boolean(keepReason))) && m !== mode,
    reason: (m === "item" ? lockReason : billsLock) ?? (m === "one" || m === "seat" ? keepReason : null),
  }));

  /**
   * With a line picked, a bill that does not hold it is where it can go: a tap anywhere on that bill, on one of its
   * lines too, moves it there (review 5 W3). A tap on the bill that holds it picks another of its lines; on the picked
   * line again, it lets go.
   */
  // A bill that holds any share of the picked line is its own bill (a shared line has several).
  const holdsPicked = (check: CheckSnapshot) => Boolean(selectedLine) && check.allocations.some((a) => a.line_id === selectedLine);
  const isMoveTarget = (check: CheckSnapshot) => Boolean(selectedLine) && !linesLock && !check.locked && !holdsPicked(check);
  const cardLines = (check: CheckSnapshot): BillCardLine[] =>
    [...check.allocations]
      .sort((a, b) => lineOrder(snap, a.line_id) - lineOrder(snap, b.line_id))
      .map((a) => ({ a, line: linesById.get(a.line_id) }))
      .filter((x) => x.line)
      .map(({ a, line }) => ({
        id: a.line_id,
        name: line!.quantity > 1 ? `${line!.quantity} × ${line!.name}` : line!.name,
        share: shareText(a.share) || null,
        detail: line!.modifiers.length ? line!.modifiers.map(modifierLabel).join(", ") : null,
        // The line's share of its menu price, as the receipt prints it; discounts, fees and tax are the rows below.
        amountCents: a.base,
        isSelected: selectedLine === a.line_id,
        isDisabled: check.locked || (lockedLineIds.has(a.line_id) && !isMoveTarget(check)),
        onPress: !canPick || check.locked ? undefined : isMoveTarget(check) ? () => void moveTo(check) : () => setSelectedLine(selectedLine === a.line_id ? null : a.line_id),
      }));

  /**
   * Pay opens once a count of bills just chosen has landed, so the amount it offers is the bill's after it; not when it
   * failed, and not when the cashier has left this bill meanwhile. While it waits Pay is busy, so a second tap does nothing.
   */
  const payFor = async (check: CheckSnapshot) => {
    if (offline) return;
    setPayWaiting(check.id);
    let landed: boolean;
    try {
      landed = await landHeldWrite(orderId);
    } finally {
      setPayWaiting(null);
    }
    const screen = useNavStore.getState().screen;
    if (!mounted.current || screen.kind !== "bill" || screen.orderId !== orderId) return;
    if (!landed) return;
    if (!qc.getQueryData<OrderSnapshot>(posKeys.order(orderId))?.checks.some((c) => c.id === check.id)) {
      notify({ text: `${check.label} is no longer on the order`, tone: "info", orderId }, 5000);
      return;
    }
    openPay(orderId, check.id, "bill");
  };
  const busy = countsSending > 0 || payWaiting !== null;

  return (
    <Frame
      sub={{
        back: { label: backLabel, onPress: back },
        title: "Bill",
        meta: title,
        actions: <SegmentedControl aria-label="Split mode" options={modeOptions} selectedId={mode} onSelect={(id) => void switchMode(id as Mode)} onDisabledPress={(o) => notify({ text: o.reason ?? "This split is locked", tone: "info", orderId }, 5000)} />,
      }}
    >
      <div className="flex min-h-0 flex-1">
        {mode === "item" || (mode === "seat" && shared === "manual") ? (
          <section className={PANEL + " mb-4 ml-4 flex w-[320px] shrink-0 flex-col overflow-hidden max-[960px]:w-[260px]"} aria-label="Lines">
            <header className="px-4 pt-4 pb-2">
              <h2 className={PANEL_LABEL}>Lines</h2>
              <p className="text-caption text-ink-2">{selectedLine ? "Now tap the bill to move it to." : "Tap a line, then a bill."}</p>
            </header>
            <ul className="min-h-0 flex-1 overflow-y-auto px-2">
              {live.map((l) => {
                const locked = lockedLineIds.has(l.id);
                const selected = selectedLine === l.id;
                return (
                  <li key={l.id}>
                    <AriaButton
                      onPress={() => setSelectedLine(selected ? null : l.id)}
                      isDisabled={locked || offline || Boolean(linesLock)}
                      aria-pressed={selected}
                      aria-description={(locked ? lockReason : linesLock) ?? undefined}
                      className={
                        "press pos-touch flex min-h-14 w-full items-center gap-2 rounded-tile px-3 py-2 text-left outline-none data-[pressed]:bg-surface-2 data-[hovered]:bg-surface-2 data-[disabled]:opacity-45 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-status-seated " +
                        (selected ? "bg-[color-mix(in_srgb,var(--status-seated)_14%,transparent)] shadow-[inset_0_0_0_1.5px_var(--status-seated)]" : "")
                      }
                    >
                      <span className="w-6 shrink-0 text-line tabular text-ink">{l.quantity}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 text-line text-ink">
                          <span className="truncate">{l.name}</span>
                          {l.seat_no != null ? <span className="shrink-0 rounded-chip bg-surface-2 px-2 text-caption text-ink-2 tabular">S{l.seat_no}</span> : null}
                        </span>
                        <span className="block truncate text-caption text-ink-2">{whereIs(l.id)}</span>
                      </span>
                      <Money cents={l.amounts.base} size="line" className="text-ink" />
                    </AriaButton>
                  </li>
                );
              })}
            </ul>
            <footer className="flex flex-col gap-2 border-t border-rule p-3">
              <Button size="lg" variant="quiet" className={GREY_PILL} isDisabled={!selectedLine || offline || snap.checks.length < 2 || Boolean(linesLock)} onPress={() => setSharing(selectedLine ? (linesById.get(selectedLine) ?? null) : null)}>
                Share between bills…
              </Button>
              <Button size="lg" variant="quiet" isDisabled={offline || snap.checks.length >= 20 || Boolean(lockReason)} onPress={() => void addBill()}>
                Add a bill
              </Button>
            </footer>
          </section>
        ) : null}

        <section className="flex min-w-0 flex-1 flex-col">
          {mode === "even" ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-1">
              {/* Each bill's Pay names its share; the footer says when the register is still working it out. */}
              <EvenChips value={evenN ?? snap.checks.length} min={Math.max(2, keepAtLeast)} isDisabled={Boolean(billsLock)} onChange={changeEven} />
            </div>
          ) : null}
          {mode === "seat" ? (
            <div className="flex items-center gap-4 px-4 pt-1">
              <span className="text-line text-ink">Shared lines</span>
              <SegmentedControl aria-label="Shared lines" options={[{ id: "even", label: "Split evenly", isDisabled: Boolean(billsLock), reason: billsLock }, { id: "manual", label: "Assign by hand", isDisabled: Boolean(billsLock), reason: billsLock }]} selectedId={shared} onSelect={(id) => void changeShared(id as "even" | "manual")} onDisabledPress={() => notify({ text: billsLock ?? "", tone: "info", orderId }, 5000)} />
            </div>
          ) : null}
          {/* Landscape: bills side by side, scrolling sideways. Portrait: they wrap and scroll down, so no Pay is hidden off the edge. */}
          {/* Bills wrap onto the next row and the area scrolls down, so no bill's Pay is ever cut off at the right edge. */}
          <div className="flex min-h-0 flex-1 flex-wrap content-start items-start gap-3 overflow-y-auto px-4 py-3">
            {snap.checks.map((check) => {
              const paid = check.status !== "open";
              // An empty bill waits for lines: nothing to pay or print on it, and no figures to show.
              if (isEmptyBill(check))
                return <CheckBillCard check={check} key={check.id} label={billLabel(check)} status={check.status} lines={[]} rows={[]} isTarget={isMoveTarget(check)} onPress={isMoveTarget(check) ? () => void moveTo(check) : undefined} />;
              return (
                <CheckBillCard
                  check={check}
                  key={check.id}
                  label={billLabel(check)}
                  status={check.status}
                  partPaid={check.status === "open" && check.payments.some((p) => p.status === "recorded")}
                  lines={cardLines(check)}
                  rows={[{ key: "subtotal", label: "Subtotal", cents: check.totals.subtotal }, ...billRows(check, snap.totals.tax_mode)]}
                  tenders={check.payments
                    .filter((p) => p.status === "recorded")
                    .flatMap((p) => [{ id: p.id, label: p.tender, cents: p.amount }, ...(p.tip_cents ? [{ id: `${p.id}:tip`, label: `Tip on ${p.tender}`, cents: p.tip_cents }] : [])])}
                  isTarget={isMoveTarget(check)}
                  onPress={isMoveTarget(check) ? () => void moveTo(check) : undefined}
                  actions={
                    paid ? (
                      <>
                        <Button size="md" variant="quiet" isDisabled={offline} onPress={() => void actions.printReceipt(check.id)}>
                          Receipt
                        </Button>
                        <Button
                          size="md"
                          variant="quiet"
                          isDisabled={offline}
                          // The invoice opens wherever it is shown: issued first when the bill has none yet (M19).
                          onPress={() => void actions.getInvoice(check.id, check.invoice_no)}
                        >
                          {check.invoice_no ? `Invoice ${check.invoice_no} · PDF` : "Get invoice"}
                        </Button>
                        <Button size="md" variant="secondary" isDisabled={offline || check.status === "refunded"} onPress={() => setRefundCheck(check)}>
                          Refund
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button size="lg" variant="quiet" isDisabled={offline || busy} onPress={() => void actions.prebill(check.id)} className={GREY_PILL}>
                          Print bill
                        </Button>
                        {/* One primary on the screen: the next bill to pay; the other bills' Pay is secondary (review 3, S7). */}
                        <Button size="lg" variant={check.id === nextToPay ? "primary" : "secondary"} isDisabled={offline || busy || check.balance <= 0 || live.length === 0} isPending={payWaiting === check.id} onPress={() => void payFor(check)} className="flex-1">
                          Pay {money(check.balance)}
                          {/* The approval as the dock shows it, a key and the role, so the pill fits a narrow bill (T7 B3). */}
                          {!canPay ? (
                            <span className={check.id === nextToPay ? "ml-1 inline-flex items-center gap-1 rounded-chip bg-on-primary/15 px-1.5 text-[12px] leading-[20px] font-medium whitespace-nowrap text-on-primary" : "ml-1 inline-flex items-center gap-1 rounded-chip bg-status-bill-tint px-1.5 text-[12px] leading-[20px] font-medium whitespace-nowrap text-status-bill"}>
                              <Icon icon={KeyRound} size={12} />
                              Cashier<span className="sr-only"> approval</span>
                            </span>
                          ) : null}
                        </Button>
                      </>
                    )
                  }
                />
              );
            })}
          </div>
          <footer className={PANEL + " mx-4 mb-4 flex min-h-[68px] shrink-0 items-center gap-3 px-5 py-2.5 max-[960px]:gap-2 max-[960px]:px-3"}>
            {inFlight ? (
              <span className="text-line text-ink-2" role="status" aria-live="polite">
                Checking…
              </span>
            ) : (
              // The register keeps the invariant (bills always add up to the order); the figure shown is its order total, never a client sum.
              <span className="inline-flex items-baseline gap-2.5 whitespace-nowrap text-ink" role="status" aria-live="polite">
                <span className="text-line text-ink-2">Order total</span>
                <Money cents={snap.totals.total} size="title" className="font-heading text-[24px] font-semibold text-ink" />
                <span className="text-body text-ink-2">
                  across {billCount(snap.checks)} {billCount(snap.checks) === 1 ? "bill" : "bills"}
                </span>
              </span>
            )}
            <div className="flex-1" />
            {/* One bill prints from its own "Print bill" button. */}
            {snap.checks.filter((c) => c.status === "open" && !isEmptyBill(c)).length > 1 ? (
              <Button size="lg" variant="quiet" isDisabled={offline || busy} onPress={() => void actions.prebill(null)} className={GREY_PILL}>
                Print all bills
              </Button>
            ) : null}
            <Button size="lg" variant="quiet" onPress={back} className={GREY_PILL + " min-w-[120px] max-[960px]:min-w-0"}>
              Done
            </Button>
          </footer>
        </section>
      </div>

      <ShareSheet line={sharing} checks={snap.checks} onClose={() => setSharing(null)} onShare={shareBetween} />
      <RefundSheet isOpen={Boolean(refundCheck)} onClose={() => setRefundCheck(null)} order={snap} actions={actions} initialCheckId={refundCheck?.id ?? null} />
    </Frame>
  );
}

/** "Even 2 3 4 5 6": the number of bills as chips; past six the next count is one more chip, up to the register's 20. */
function EvenChips({ value, min, isDisabled, onChange }: { value: number; min: number; isDisabled: boolean; onChange: (n: number) => void }) {
  const top = Math.min(20, Math.max(6, value + 1));
  const counts = Array.from({ length: top - 1 }, (_, i) => i + 2).filter((n) => n >= min);
  return (
    <div role="group" aria-label="Number of bills" className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-body text-ink-2">Even</span>
      {counts.map((n) => (
        <AriaButton
          key={n}
          aria-pressed={n === value}
          aria-label={`${n} bills`}
          isDisabled={isDisabled}
          onPress={() => onChange(n)}
          className={
            "press pos-touch flex size-12 items-center justify-center rounded-full text-line font-medium tabular outline-none transition-colors duration-[120ms] data-[pressed]:scale-[0.97] data-[disabled]:opacity-45 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus " +
            (n === value ? "bg-primary text-on-primary" : "bg-surface-2 text-ink data-[hovered]:bg-surface-3")
          }
        >
          {n}
        </AriaButton>
      ))}
    </div>
  );
}

/** "Share between bills…": pick the bills for an equal share, such as the wine three ways. */
function ShareSheet({ line, checks, onClose, onShare }: { line: SnapshotLine | null; checks: CheckSnapshot[]; onClose: () => void; onShare: (line: SnapshotLine, checkIds: string[]) => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (line) setPicked(new Set(checks.filter((c) => !c.locked && c.allocations.some((a) => a.line_id === line.id)).map((c) => c.id)));
  }, [line, checks]);
  const open = checks.filter((c) => !c.locked);
  return (
    <Sheet labelledClose
      isOpen={Boolean(line)}
      onOpenChange={(o) => (!o ? onClose() : undefined)}
      title={line ? `Share ${line.name}` : ""}
      description="Equal shares between the bills you pick. The register works out each share."
      footer={
        <Button variant="primary" size="lg" isDisabled={!line || picked.size === 0} onPress={() => line && onShare(line, [...picked])}>
          {picked.size <= 1 ? (picked.size === 1 ? `Move to ${checks.find((c) => picked.has(c.id))?.label ?? "the bill"}` : "Pick at least one bill") : `Share between ${picked.size} bills`}
        </Button>
      }
    >
      <div className="flex flex-col gap-1">
        {open.map((c) => (
          <Checkbox
            key={c.id}
            isSelected={picked.has(c.id)}
            onChange={(on) => {
              const next = new Set(picked);
              if (on) next.add(c.id);
              else next.delete(c.id);
              setPicked(next);
            }}
          >
            <span className="text-line">{billLabel(c)}</span>
          </Checkbox>
        ))}
        {checks.some((c) => c.locked) ? <p className="pt-2 text-caption text-ink-2">Paid bills are locked and not listed.</p> : null}
      </div>
    </Sheet>
  );
}

/** Bill lines in the order's own line order, so the order panel and the pay screen list them alike at every size (C-10). */
export function lineOrder(snap: OrderSnapshot, lineId: string): number {
  const i = snap.lines.findIndex((l) => l.id === lineId);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}
