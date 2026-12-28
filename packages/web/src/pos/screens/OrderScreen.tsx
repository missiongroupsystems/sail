"use client";

import { Button, Money, Pill, Sheet, Skeleton, useLocale, type PillTone } from "@sail/ui";
import { Check, ChefHat, Circle, CircleX, Flame, Receipt, Truck, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import type { GuestRound, SnapshotLine } from "../api/types";
import { ButtonEditor } from "../components/ButtonEditor";
import { Catalogue } from "../components/Catalogue";
import { DiscountSheet } from "../components/DiscountSheet";
import { Frame } from "../components/Frame";
import { LineSheet } from "../components/LineSheet";
import { OrderMenu } from "../components/OrderMenu";
import { OrderSheet } from "../components/OrderSheet";
import { usePos } from "../components/PosContext";
import { PANEL, PANEL_LABEL } from "../components/styles";
import { TipLeftNote } from "../components/TipLeft";
import { ReceiptChooser } from "../components/ReceiptChooser";
import { RefundSheet } from "../components/RefundSheet";
import { RejectRoundSheet, ReopenSheet, WaitingRoundSheet } from "../components/ReasonSheets";
import { ReprintSheet } from "../components/ReprintSheet";
import { useLateCourses, useLateJobs, useManualRules, useOrder, useOrderPrintJobs, usePendingRounds, useReadyLineIds } from "../hooks/queries";
import { roleAtLeast, useOrderActions } from "../hooks/useOrderActions";
import { useNow } from "../lib/device";
import { countItems, formatElapsed, ORDER_TYPE_LABEL } from "../lib/format";
import { useNavStore } from "../state/nav";
import { endEditModeUnlessOpen, useUiStore } from "../state/ui";

type SheetState = { kind: "line"; lineId: string } | { kind: "discount" } | { kind: "refund"; checkId?: string | null } | { kind: "reprint"; round: { number: number; firedAt: string | null } | null } | { kind: "reopen" } | { kind: "reject"; round: GuestRound } | { kind: "waiting"; round: GuestRound } | { kind: "receipt"; checkId: string } | null;

/** Order entry: rail + catalogue, the order sheet, and the sheets that hang off them. Closed orders stay readable for Reopen, Refund and receipts. */
export function OrderScreen({ orderId }: { orderId: string }) {
  const { money, clock } = useLocale();
  const { tablesById, station, offline, staff } = usePos();
  const screen = useNavStore((s) => s.screen);
  const back = useNavStore((s) => s.back);
  const openBill = useNavStore((s) => s.openBill);
  const openPay = useNavStore((s) => s.openPay);
  const order = useOrder(orderId);
  const rules = useManualRules();
  const actions = useOrderActions(orderId);
  const activeSeat = useUiStore((s) => s.activeSeat[orderId] ?? null);
  const editingButtons = useUiStore((s) => s.editingButtons);
  const setActiveSeat = useUiStore((s) => s.setActiveSeat);
  const [sheet, setSheet] = useState<SheetState>(null);
  const now = useNow(1000);

  const snap = order.data;
  const closed = snap?.status === "completed";
  const rounds = usePendingRounds(station.outlet_id);
  const pendingRounds = useMemo(() => (rounds.data ?? []).filter((r) => r.order_id === orderId), [rounds.data, orderId]);
  const waitingLineIds = useMemo(() => new Set(pendingRounds.flatMap((r) => r.line_ids)), [pendingRounds]);
  const jobs = useOrderPrintJobs(station.outlet_id, orderId, Boolean(snap && snap.round_count > 0));
  const ready = useReadyLineIds(station.outlet_id, orderId, Boolean(snap && snap.round_count > 0));
  const late = useLateJobs(station.outlet_id);
  const lateJobIds = useMemo(() => new Set((late.data ?? []).map((j) => j.id)), [late.data]);
  // A course sent longer ago than the kitchen display's late minutes, by the register's clock, and still on a display.
  const lateCourses = useLateCourses(station.outlet_id, orderId, snap);

  // The order closing under edit mode (paid on another till, a stream update) ends it, and its approval with it.
  const status = snap?.status;
  useEffect(() => {
    if (status) endEditModeUnlessOpen(orderId, status !== "completed" && status !== "cancelled");
  }, [status, orderId]);

  // A cancelled order leaves the screen; a completed one stays readable (Reopen, Refund).
  useEffect(() => {
    if (snap && snap.status === "cancelled") back();
  }, [snap, back]);

  const from = screen.kind === "order" ? screen.from : "floor";
  const table = snap?.table_id ? tablesById.get(snap.table_id) : null;
  const title = snap ? (snap.order_type === "dine_in" ? `Table ${table?.name ?? "…"}` : snap.order_no) : "";
  const meta = snap
    ? [
        snap.pax ? `${snap.pax} ${snap.pax === 1 ? "guest" : "guests"}` : null,
        // A table already says dine-in; a takeaway, pickup or delivery keeps its type.
        snap.order_type === "dine_in" ? null : ORDER_TYPE_LABEL[snap.order_type],
        snap.customer_ref?.name ?? null,
        closed ? `Completed ${snap.completed_at ? clock(snap.completed_at) : ""}` : snap.ready_by ? `ready by ${clock(snap.ready_by)}` : formatElapsed((now - new Date(snap.opened_at).getTime()) / 1000),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const receiptCheck = sheet?.kind === "receipt" ? (snap?.checks.find((c) => c.id === sheet.checkId) ?? null) : null;
  const line: SnapshotLine | null = sheet?.kind === "line" ? (snap?.lines.find((l) => l.id === sheet.lineId) ?? null) : null;

  /** QR rounds whose accept is on the wire (a lost answer can take a while): a second tap sends nothing. */
  const [accepting, setAccepting] = useState<ReadonlySet<string>>(new Set());
  const payNow = (s = snap) => {
    if (!s) return;
    const open = s.checks.filter((c) => c.status === "open");
    if (s.checks.length === 1 && open[0]) openPay(orderId, open[0].id, "order");
    else openBill(orderId);
  };
  // A QR order waiting for acceptance is on no bill: Pay asks about it first, and only this sheet goes on to the payment.
  // With nothing to pay, the order's primary accepts the waiting round itself and stays on the order (review 4 U5).
  const pay = () => {
    if (pendingRounds[0]) setSheet({ kind: "waiting", round: pendingRounds[0] });
    else payNow();
  };

  // Edit mode takes the screen: the order waits, untouched, until the buttons are saved or the edit is cancelled.
  if (editingButtons?.orderId === orderId && snap && !closed) return <ButtonEditor order={snap} />;

  return (
    <Frame
      sub={{
        back: { label: from === "orders" ? "Orders" : "Floor", onPress: back },
        title,
        meta,
        actions: snap ? (
          <div className="flex items-center gap-2">
            <OrderStatusPill status={snap.status} billAsked={snap.bill_requested_at != null} />
            <OrderMenu order={snap} actions={actions} waitingRounds={pendingRounds.length} onOpen={(k) => setSheet(k === "refund" ? { kind: "refund" } : k === "reopen" ? { kind: "reopen" } : { kind: "reprint", round: null })} />
          </div>
        ) : null,
      }}
    >
      {!snap ? (
        <div className="flex flex-1 gap-4 px-4 pb-4">
          <Skeleton className="h-full w-[140px]" />
          <Skeleton className="h-full flex-1" />
          <Skeleton className="h-full w-[400px]" />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4 px-4 pb-4">
          {closed ? (
            <section className={PANEL + " flex min-w-0 flex-1 flex-col items-center justify-center gap-6 px-8"} aria-label="Order completed">
              <div className="flex flex-col items-center gap-1">
                <p className={PANEL_LABEL}>Completed</p>
                <Money cents={snap.paid_total} size="display" className="text-ink" />
                <p className="text-body text-ink-2">
                  {snap.checks.length} {snap.checks.length === 1 ? "bill" : "bills"} · paid {lastPaidAt(snap) ? clock(lastPaidAt(snap)!) : snap.completed_at ? clock(snap.completed_at) : ""}
                  {refundWord(snap.checks)}
                </p>
              </div>
              <ul className="flex flex-col gap-2">
                {snap.checks.map((c) => (
                  <li key={c.id} className="flex min-h-14 flex-wrap items-center gap-x-3 rounded-tile bg-surface-2 py-1 pr-1.5 pl-4">
                    {/* With under 6rem left for the label (a narrow column), the actions go to a second line rather than squeeze it. */}
                    <span className="min-w-[6rem] flex-1 text-line text-ink">
                      {c.label}
                      <span className="block text-caption text-ink-2">
                        {c.payments.filter((p) => p.status === "recorded").map((p) => `${p.tender}\u00a0${money(p.amount)}${p.tip_cents ? ` + tip ${money(p.tip_cents)}` : ""}`).join(", ")}
                        {c.refunded_total > 0 ? ` · refunded ${money(c.refunded_total)}` : ""}
                        {c.invoice_no ? ` · Invoice ${c.invoice_no}` : ""}
                        <TipLeftNote check={c} />
                      </span>
                    </span>
                    <span className="ml-auto flex items-center gap-3">
                      <Button size="md" variant="quiet" isDisabled={offline} onPress={() => setSheet({ kind: "receipt", checkId: c.id })}>
                        Receipt
                      </Button>
                      {c.invoice_no && !actions.mayReadInvoice ? null : (
                        // A role that may not read the PDF sees the number in the line above, not a control that does nothing.
                        <Button size="md" variant="quiet" isDisabled={offline} onPress={() => void actions.getInvoice(c.id, c.invoice_no)}>
                          {c.invoice_no ? `Invoice ${c.invoice_no}` : "Create tax invoice"}
                        </Button>
                      )}
                      <Button size="md" variant="secondary" isDisabled={offline || c.status === "refunded" || c.paid_total === 0} onPress={() => setSheet({ kind: "refund", checkId: c.id })}>
                        Refund
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              {/* The register refuses to reopen an order with any refund, so the hint is only for one without. */}
              {refundWord(snap.checks) ? null : <p className="text-body text-ink-2">To change this order, reopen it. A Manager approves, same day only.</p>}
            </section>
          ) : (
            <Catalogue order={snap} actions={actions} activeSeat={activeSeat} waitingLineIds={waitingLineIds} />
          )}
          <OrderSheet
            order={snap}
            // The register's own read has arrived (until then the station's cached copy shows): the sheet's late course follows it.
            loaded={order.isFetchedAfterMount}
            actions={actions}
            rules={rules.data}
            activeSeat={activeSeat}
            onSeat={(seat) => setActiveSeat(orderId, seat)}
            onLine={(l) => setSheet({ kind: "line", lineId: l.id })}
            // The sheet lists the rules as the register has them now: one made in the back office a moment ago is there,
            // on every station alike, not only after the five-minute cache runs out (review 5 W5).
            onDiscount={() => {
              void rules.refetch();
              setSheet({ kind: "discount" });
            }}
            onBill={() => openBill(orderId)}
            onPay={pay}
            onReprintRound={(round) => setSheet({ kind: "reprint", round })}
            pendingRounds={pendingRounds}
            onAcceptRound={(r, opts) => {
              if (accepting.has(r.id)) return;
              setAccepting((a) => new Set(a).add(r.id));
              void actions.acceptRound(r.id, opts).finally(() => setAccepting((a) => new Set([...a].filter((x) => x !== r.id))));
            }}
            accepting={accepting}
            onRejectRound={(r) => setSheet({ kind: "reject", round: r })}
            jobs={jobs.data ?? []}
            lateJobIds={lateJobIds}
            readyLineIds={ready.data}
            lateCourses={lateCourses}
            onReopen={() => setSheet({ kind: "reopen" })}
            onRefund={() => setSheet({ kind: "refund" })}
          />
        </div>
      )}
      {snap ? <LineSheet order={snap} line={line && !line.optimistic ? line : null} onClose={() => setSheet(null)} actions={actions} /> : null}
      {snap ? <DiscountSheet isOpen={sheet?.kind === "discount"} onClose={() => setSheet(null)} order={snap} rules={rules.data} actions={actions} /> : null}
      {snap ? <RefundSheet isOpen={sheet?.kind === "refund"} onClose={() => setSheet(null)} order={snap} actions={actions} initialCheckId={sheet?.kind === "refund" ? (sheet.checkId ?? null) : null} /> : null}
      {snap ? <ReprintSheet isOpen={sheet?.kind === "reprint"} onClose={() => setSheet(null)} order={snap} actions={actions} round={sheet?.kind === "reprint" ? sheet.round : null} /> : null}
      {/* After the paid screen has gone: print the receipt, show it as a QR code, or send it. */}
      <Sheet labelledClose isOpen={sheet?.kind === "receipt"} onOpenChange={(o) => (!o ? setSheet(null) : undefined)} title={receiptCheck ? `Receipt · ${receiptCheck.label}` : "Receipt"} width="lg">
        {snap && receiptCheck ? <ReceiptChooser order={snap} check={receiptCheck} actions={actions} caption={`Paid · ${receiptCheck.label}`} amount={receiptCheck.paid_total} sub={receiptCheck.charged_total !== receiptCheck.paid_total ? { main: null, minor: [receiptCheck.tip_total ? `Tip ${money(receiptCheck.tip_total)}` : null, receiptCheck.rounding_total ? `Cash rounding ${money(receiptCheck.rounding_total)}` : null, `Charged ${money(receiptCheck.charged_total)}`].filter(Boolean).join(" · ") } : null} onDone={() => setSheet(null)} doneLabel="Done" /> : null}
      </Sheet>
      <ReopenSheet isOpen={sheet?.kind === "reopen"} onClose={() => setSheet(null)} onReopen={(reason) => actions.reopen(reason)} checkRefusal={actions.reopenRefusal} invoices={(order.data?.checks ?? []).flatMap((c) => (c.invoice_no ? [c.invoice_no] : []))} payments={(order.data?.checks ?? []).flatMap((c) => c.payments.filter((p) => p.status === "recorded").map((p) => `${money(p.amount)} ${p.tender}`))} />
      <WaitingRoundSheet
        isOpen={sheet?.kind === "waiting"}
        roundLabel={sheet?.kind === "waiting" ? `${countItems(sheet.round.lines)}${sheet.round.guest_name ? ` · ${sheet.round.guest_name}` : ""}` : null}
        lines={sheet?.kind === "waiting" ? sheet.round.lines : undefined}
        canPayRest={Boolean(snap && snap.balance > 0)}
        onClose={() => setSheet(null)}
        onAccept={async () => {
          if (sheet?.kind !== "waiting") return null;
          const ok = await actions.acceptRound(sheet.round.id);
          // Opened from Pay: once accepted, ask about the next waiting round, else carry on to the payment (review 2, N11).
          const next = pendingRounds.find((r) => r.id !== sheet.round.id);
          if (ok && next) setTimeout(() => setSheet({ kind: "waiting", round: next }), 0);
          else if (ok && ok.balance > 0) payNow(ok);
          return ok;
        }}
        onReject={() => (sheet?.kind === "waiting" ? setSheet({ kind: "reject", round: sheet.round }) : undefined)}
        onPayRest={() => {
          setSheet(null);
          payNow();
        }}
      />
      <RejectRoundSheet isOpen={sheet?.kind === "reject"} roundLabel={sheet?.kind === "reject" ? `${countItems(sheet.round.lines)}${sheet.round.guest_name ? ` · ${sheet.round.guest_name}` : ""}` : null} lines={sheet?.kind === "reject" ? sheet.round.lines : undefined} onClose={() => setSheet(null)} onReject={(reason, soldOut) => (sheet?.kind === "reject" ? actions.rejectRound(sheet.round.id, reason, soldOut) : Promise.resolve(null))} canMarkSoldOut={roleAtLeast(staff.role, OP_MIN_ROLE["stock.mark_sold_out"] ?? "cashier")} />
    </Frame>
  );
}

const STATUS_PILL: Record<string, { label: string; tone: PillTone; icon: LucideIcon }> = {
  open: { label: "Open", tone: "seated", icon: Circle },
  // Amber with a flame, as the floor legend's Sent.
  fired: { label: "Sent", tone: "sent", icon: Flame },
  ready: { label: "Ready", tone: "paid", icon: ChefHat },
  out_for_delivery: { label: "Out for delivery", tone: "sent", icon: Truck },
  completed: { label: "Completed", tone: "neutral", icon: Check },
  cancelled: { label: "Cancelled", tone: "alert", icon: CircleX },
};

/** The floor legend's own words and colour (final review C Low: the header said "Sent" beside a "Bill asked" tile). */
const BILL_ASKED = { label: "Bill asked", tone: "bill" as PillTone, icon: Receipt };

/** The order's status in the header: "Open", "Sent", "Completed"; "Bill asked" as on the floor's tile once the bill is asked for. */
function OrderStatusPill({ status, billAsked }: { status: string; billAsked?: boolean }) {
  const p = billAsked && ["open", "fired", "ready"].includes(status) ? BILL_ASKED : STATUS_PILL[status];
  return p ? (
    <Pill tone={p.tone} icon={p.icon}>
      {p.label}
    </Pill>
  ) : null;
}

/**
 * " · refunded" when every bill that took money has had all of it back (bills that took nothing do not count), else
 * " · partly refunded" when any has (live-test B-F8: a fully refunded order read "partly refunded"). The register's
 * figures are compared, never added up.
 */
function refundWord(checks: { status: string; paid_total: number; refunded_total: number }[]): string {
  const paid = checks.filter((c) => c.paid_total > 0);
  if (paid.length && paid.every((c) => c.status === "refunded" || c.refunded_total >= c.paid_total)) return " · refunded";
  return checks.some((c) => c.refunded_total > 0 || c.status === "partially_refunded") ? " · partly refunded" : "";
}

/** When the order was paid: its last recorded payment, not the moment it completed (a takeaway paid early completes on send). */
function lastPaidAt(snap: { checks: { payments: { status: string; created_at: string }[] }[] }): string | null {
  const at = snap.checks.flatMap((c) => c.payments.filter((p) => p.status === "recorded").map((p) => p.created_at)).sort();
  return at.length ? at[at.length - 1]! : null;
}
