"use client";

import { ArrowRight, ChevronDown, Pause, Percent, ReceiptText, Utensils } from "lucide-react";
import { ActionDock, ALLERGY_NOTE_CLASS, Button, cx, GroupHeader, Icon, LineRow, Menu, MenuItem, MenuTrigger, mentionsAllergy, SeatStrip, taxRows, TotalsBlock, type TaxRow, type TotalsRow, useLocale, modifierLabel } from "@sail/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { GuestRound, ManualRule, OrderSnapshot, PrintJob, SnapshotLine } from "../api/types";
import { roleAtLeast, type OrderActions } from "../hooks/useOrderActions";
import { useUiStore } from "../state/ui";
import { ApprovalNote } from "./ApprovalNote";
import { OfflineTap } from "./OfflineTap";
import { usePos } from "./PosContext";
import { jobsForRound } from "./ReprintSheet";
import { PANEL } from "./styles";
import { ReopenedNote } from "./ReopenedNote";
import { roundPrintStatus } from "../lib/print-status";
import { acceptFirstCourse, courseChip, groupByCourse, lineMark, roundCourseCaptions, showsCourses, type CourseChip } from "../lib/courses";
import { opensLineSheet } from "../lib/waiting-lines";
import { CourseHeader } from "./CourseHeader";
import { OrderNoteSheet } from "./OrderMenu";

export type OrderSheetProps = {
  order: OrderSnapshot;
  actions: OrderActions;
  rules: ManualRule[] | undefined;
  activeSeat: number | null;
  onSeat: (seat: number | null) => void;
  onLine: (line: SnapshotLine) => void;
  onDiscount: () => void;
  onBill: () => void;
  onPay: () => void;
  /** Tap a sent round's header: Reprint. */
  onReprintRound: (round: { number: number; firedAt: string | null }) => void;
  /** QR rounds waiting for acceptance on this order. */
  pendingRounds: GuestRound[];
  /** `holdLater`: send the round's first course and hold the rest (offered when its lines span more than one course). */
  onAcceptRound: (round: GuestRound, opts?: { holdLater?: boolean }) => void;
  /** Rounds whose accept is on the wire: their Accept waits rather than sending a second one. */
  accepting?: ReadonlySet<string>;
  onRejectRound: (round: GuestRound) => void;
  /** Print jobs for this order and the ids the register lists as late (⚠ instead of ✓). */
  jobs: PrintJob[];
  lateJobIds: Set<string>;
  /** Sent lines the kitchen display has bumped (ready). */
  readyLineIds?: Set<string>;
  /** Courses sent longer ago than the kitchen's late minutes (see `lateCourseNos`): their chip reads Late. */
  lateCourses?: ReadonlySet<number>;
  /** False while the order shown is the station's cached copy, true once the register's own read of it has arrived. */
  loaded?: boolean;
  /** Closed order (Reopen, Refund; receipts are per bill on the closed order's summary). */
  onReopen: () => void;
  onRefund: () => void;
};

/** "pricing" after 150 ms of waiting for the register. */
function usePricing(orderId: string): boolean {
  const n = useUiStore((s) => s.inFlight[orderId] ?? 0);
  const [pricing, setPricing] = useState(false);
  useEffect(() => {
    if (n > 0) {
      const t = setTimeout(() => setPricing(true), 150);
      return () => clearTimeout(t);
    }
    setPricing(false);
    return undefined;
  }, [n]);
  return pricing;
}

/**
 * The order sheet: lines grouped NEW / HELD / SENT rounds, guest
 * lines with a QR chip and a waiting QR round above them, print
 * status per sent round, the totals block with every adjustment by
 * name plus Paid and Balance once money has been taken, and the action dock.
 */
const NONE: ReadonlySet<string> = new Set();
const NO_COURSES: ReadonlySet<number> = new Set();
/** How long after an order opens its late course is still brought into view (the open tickets are read after it). */
const LATE_SCROLL_MS = 5000;

/** How far a list scrolls to bring a row into view at its nearer edge (0 when it is in view already). */
function nearestOffset(list: { top: number; bottom: number }, row: { top: number; bottom: number }): number {
  if (row.top < list.top || row.bottom - row.top > list.bottom - list.top) return row.top - list.top;
  if (row.bottom > list.bottom) return row.bottom - list.bottom;
  return 0;
}

export function OrderSheet({ order, loaded = true, actions, rules, activeSeat, onSeat, onLine, onDiscount, onBill, onPay, onReprintRound, pendingRounds, onAcceptRound, accepting = NONE, onRejectRound, jobs, lateJobIds, readyLineIds, lateCourses = NO_COURSES, onReopen, onRefund }: OrderSheetProps) {
  const { money, clock } = useLocale();
  const { station, offline, staff, menu } = usePos();
  const pricing = usePricing(order.id);
  const closed = order.status === "completed";
  const [editingNote, setEditingNote] = useState(false);

  const pendingLineIds = useMemo(() => new Set(pendingRounds.flatMap((r) => r.line_ids)), [pendingRounds]);
  const live = order.lines.filter((l) => l.status !== "voided");
  const newLines = [...live.filter((l) => l.status === "pending" && !pendingLineIds.has(l.id))].reverse();
  const held = live.filter((l) => l.status === "held" && !pendingLineIds.has(l.id));
  const rounds = useMemo(() => {
    const m = new Map<number, SnapshotLine[]>();
    for (const l of order.lines) if (l.fire_round != null && (l.status === "fired" || l.status === "voided")) (m.get(l.fire_round) ?? m.set(l.fire_round, []).get(l.fire_round)!).push(l);
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [order.lines]);
  const removed = order.lines.filter((l) => l.status === "voided" && l.fire_round == null);

  // A line shows its menu price (base, as the receipt prints it): every discount, fee and tax is a totals row below, so
  // the column adds up to the subtotal instead of counting service and tax twice. Flash a row whose price changed;
  // slide in a row we have not seen.
  const prevAmounts = useRef(new Map<string, number>());
  const seen = useRef(new Set<string>());
  const flashes = new Set<string>();
  const entering = new Set<string>();
  for (const l of order.lines) {
    const prev = prevAmounts.current.get(l.id);
    if (prev !== undefined && prev !== l.amounts.base && !l.optimistic) flashes.add(l.id);
    if (!seen.current.has(l.id)) entering.add(l.id);
  }
  useEffect(() => {
    prevAmounts.current = new Map(order.lines.map((l) => [l.id, l.amounts.base]));
    for (const l of order.lines) seen.current.add(l.id);
  });

  // Items, not lines: a line of 5 sends 5.
  const sendable = live.filter((l) => l.status === "pending" && !l.optimistic && !pendingLineIds.has(l.id)).reduce((n, l) => n + l.quantity, 0);
  // Lines tapped in that the register has not answered for yet: the total and the Send count would be behind, so both
  // show as updating until they land (round 8, 4).
  const unpriced = live.some((l) => l.optimistic);
  // Nothing to send or pay and a QR order waits: the dock's primary accepts it (review 4 U5).
  const acceptIsPrimary = order.balance === 0 && !unpriced && sendable === 0 && live.length > 0 && pendingRounds.length > 0;
  // The seat chosen with + shows (and reads as chosen) before any line is on it.
  const seats = Math.max(order.pax ?? 0, ...live.map((l) => l.seat_no ?? 0), activeSeat ?? 0, 1);

  const tax = taxRows(order.totals.taxes, order.totals.tax_mode);
  const taxRow = (t: TaxRow): TotalsRow => ({ key: t.key, label: t.label, cents: t.amount, kind: "tax" });
  const rows: TotalsRow[] = [
    { key: "subtotal", label: "Subtotal", cents: order.totals.subtotal, kind: "subtotal" },
    ...order.adjustments.map<TotalsRow>((a) => {
      const manual = order.manual_applications.find((m) => m.id === a.manual_application_id);
      const rule = rules?.find((r) => r.rule_key === a.rule_key);
      return {
        key: `adj:${a.id}`,
        label: a.name,
        cents: a.total,
        kind: "adjustment",
        note: a.capped ? "Capped" : null,
        onRemove: manual && !a.frozen && !closed ? () => void actions.removeDiscount(manual.id, { name: a.name, min_role: rule?.min_role ?? "server", override_allowed: rule?.override_allowed ?? true }) : undefined,
        removeDisabled: offline,
      };
    }),
    ...tax.before.map(taxRow),
    { key: "total", label: "Total", cents: order.totals.total, kind: "total" },
    ...tax.after.map(taxRow),
    ...(order.paid_total > 0 ? [{ key: "paid", label: "Paid", cents: order.paid_total, kind: "adjustment" as const, note: order.pricing_status === "frozen" ? "Prices locked" : null }] : []),
    // The balance is always under the total, the register's figure, equal to the total until money is taken. A negative
    // balance is money taken beyond the order's total: said as owed to the guest, never carried onto later items.
    order.balance < 0 ? { key: "owed", label: "Owed to the guest", cents: -order.balance, kind: "total" as const } : { key: "balance", label: "Balance", cents: order.balance, kind: "total" as const },
  ];

  /** ✓ printed, ◷ waiting or ⚠ not printed for a round, from the register's jobs. */
  const printStatusFor = (firedAt: string | null) => roundPrintStatus(jobsForRound(jobs, firedAt), lateJobIds, jobs);

  // `marks`: under a course header, the line's Held mark (always, as a held line with no course has) and its ready mark
  // where the course's pill does not say it.
  const row = (l: SnapshotLine, status: "new" | "held" | "sent" | "voided" | "removed", printStatus: "printed" | "waiting" | "late" | null = null, noAmount = false, marks?: { held: boolean; ready: boolean }) => (
    <LineRow
      key={l.id}
      quantity={l.quantity}
      name={l.name}
      modifiers={l.modifiers.map(modifierLabel)}
      notes={l.notes}
      allergies={l.allergy_flags}
      seat={station.seats_enabled ? l.seat_no : null}
      amountCents={l.optimistic ? null : l.amounts.base}
      noAmount={noAmount}
      status={l.optimistic ? "pending" : marks && status === "held" && !marks.held ? "new" : status}
      voidReason={l.void_reason}
      flash={flashes.has(l.id)}
      entering={entering.has(l.id)}
      printStatus={printStatus}
      ready={status === "sent" && (marks ? marks.ready : (readyLineIds?.has(l.id) ?? false))}
      chip={l.source === "guest" && !noAmount ? "QR" : null}
      onPress={opensLineSheet(l.id, status, closed, pendingLineIds) ? () => onLine(l) : undefined}
    />
  );

  const canRefund = order.checks.some((c) => c.paid_total > 0 && c.status !== "refunded");
  const managerPlus = ["manager", "finance", "admin"].includes(staff.role);
  const canPay = roleAtLeast(staff.role, "cashier");
  // The dock's primary when nothing is left to send: Pay, which a Server's Cashier approves.
  const payIsPrimary = !closed && order.balance >= 0 && !unpriced && sendable === 0 && live.length > 0 && !(order.balance <= 0 && pendingRounds.length > 0);
  // Who approves the dock's primary, under it; a discount says so on its own sheet.
  const approver = offline ? null : (closed || order.balance < 0) && !managerPlus ? "manager" : payIsPrimary && !canPay ? "cashier" : null;
  const empty = live.length === 0 && rounds.length === 0 && pendingRounds.length === 0 && order.paid_total === 0;

  // Courses (a dine-in order whose merchant has them, once a line has one): a header per course instead of the sent
  // rounds, with the lines that have no course as before (New, Held, then the ones sent). Without them everything below
  // renders exactly as before courses existed.
  const courseNames = useMemo(() => new Map((menu?.courses ?? []).map((c) => [c.course_no, c.name])), [menu?.courses]);
  const byCourse = showsCourses(order, courseNames) ? groupByCourse(order, pendingLineIds, courseNames) : null;
  const coursedRow = (l: SnapshotLine, chip: CourseChip | null) =>
    l.status === "voided"
      ? row(l, l.fired_at ? "voided" : "removed", l.fired_at ? printStatusFor(l.fired_at) : null)
      : l.status === "fired"
        ? row(l, "sent", printStatusFor(l.fired_at), false, lineMark(l, readyLineIds?.has(l.id) ?? false, chip))
        : l.status === "held"
          ? row(l, "held", null, false, lineMark(l, false, chip))
          : row(l, "new");
  const looseSent = byCourse?.loose.filter((l) => l.fire_round != null) ?? [];
  const looseNew = [...(byCourse?.loose.filter((l) => l.fire_round == null && l.status === "pending") ?? [])].reverse();
  const looseHeld = byCourse?.loose.filter((l) => l.fire_round == null && l.status === "held") ?? [];

  // Opening an order with a late course: that course is brought into view, so it is never left scrolled away. The order
  // on screen may first be the copy this station had cached; when the register's own read of it arrives (`loaded`),
  // lines added elsewhere since can push the course down, so it is brought into view once more. That is all it
  // follows: within its first seconds, a touch on the list or any line action of the person's own (an add from the
  // menu, a change, a send) stops it, and a course that turns late later leaves the list where it is. Only the list's
  // own scroll position moves: `scrollIntoView` could scroll the page or a panel around the list too.
  const scroller = useRef<HTMLDivElement>(null);
  const opened = useRef<{ id: string; at: number; touched: boolean; local: Set<string>; busy: number } | null>(null);
  const busy = useUiStore((s) => s.inFlight[order.id] ?? 0);
  if (opened.current?.id !== order.id) opened.current = { id: order.id, at: Date.now(), touched: false, local: new Set(order.lines.filter((l) => l.optimistic).map((l) => l.id)), busy };
  {
    // A line of the person's own on screen (an add not yet answered) or a write of this order begun since opening.
    const o = opened.current;
    if (busy > o.busy || order.lines.some((l) => l.optimistic && !o.local.has(l.id))) o.touched = true;
    o.busy = busy;
  }
  const firstLate = byCourse ? (byCourse.groups.find((g) => lateCourses.has(g.course.course_no))?.course.course_no ?? null) : null;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const touched = () => {
      if (opened.current) opened.current.touched = true;
    };
    const events = ["pointerdown", "wheel", "touchstart", "keydown"] as const;
    for (const e of events) el.addEventListener(e, touched, { passive: true });
    return () => {
      for (const e of events) el.removeEventListener(e, touched);
    };
  }, []);
  useEffect(() => {
    const o = opened.current!;
    const el = scroller.current;
    if (firstLate == null || !el || o.touched || Date.now() - o.at > LATE_SCROLL_MS) return;
    const target = el.querySelector<HTMLElement>(`[data-course="${firstLate}"]`);
    if (target) el.scrollTop += nearestOffset(el.getBoundingClientRect(), target.getBoundingClientRect());
  }, [firstLate, order.id, loaded, pendingRounds.length]);

  return (
    <section className={PANEL + " flex h-full w-[400px] shrink-0 flex-col overflow-hidden max-[1100px]:w-[360px] max-[900px]:w-[340px]"} aria-label="Order">
      {station.seats_enabled && order.order_type === "dine_in" && !closed ? <SeatStrip seats={seats} active={activeSeat} onChange={onSeat} onAddSeat={() => onSeat(seats + 1)} className="shrink-0 border-b border-rule px-3" /> : null}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {/* A reopen's reversed payments: the first row of the order, in the flow of the lines, never over one (review 5 W4). */}
        {closed ? null : <ReopenedNote checks={order.checks} className="mx-2 mt-1 border-b border-rule-subtle" />}
        {/* The order's note first, as a round's note is shown (an allergy stands out); a tap edits it. */}
        {order.notes ? (
          <button type="button" aria-label={`Order note: ${order.notes}`} disabled={closed || offline} onClick={() => setEditingNote(true)} className="mx-2 mt-2 block w-[calc(100%-1rem)] rounded-tile px-2 py-2 text-left outline-none hover:enabled:bg-surface-2 focus-visible:outline-2 focus-visible:outline-focus">
            <span className={cx("block text-caption break-words whitespace-pre-wrap", mentionsAllergy(order.notes) ? ALLERGY_NOTE_CLASS : "text-ink-2 italic")}>{order.notes}</span>
          </button>
        ) : null}
        {empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <Icon icon={Utensils} size={22} className="text-ink-2" />
            <p className="max-w-[30ch] text-body text-ink-2">No items yet</p>
          </div>
        ) : null}
        {pendingRounds.map((r, i) => {
          const lines = live.filter((l) => r.line_ids.includes(l.id));
          // The dock's primary is this round's Accept when nothing is to pay: one Accept for it, not two.
          const dockAccepts = i === 0 && acceptIsPrimary;
          // Its lines span more than one course: a second way to accept, sending the first and holding the rest.
          const acceptFirst = order.order_type === "dine_in" && courseNames.size ? acceptFirstCourse(order, r.line_ids, courseNames) : null;
          return (
            <div key={r.id} className="mx-2 mt-2 rounded-tile bg-[color-mix(in_srgb,var(--status-seated)_8%,transparent)] pb-2">
              {/* With a second way to accept, the words take their own line above the buttons, so neither is cut. */}
              <div className={cx("flex min-h-9 items-center justify-between gap-2 px-3 pt-2 pb-1", acceptFirst && "flex-wrap gap-y-1")}>
                {/* One line next to the buttons (review 4 U7): what it is and when; the full name is in its title. */}
                {/* Short of room, the label gives way first, then the time: the guest's name stays whole at any time of day
                    (review 5 W5); only a name wider than the whole row is cut. */}
                <span className={cx("flex min-w-0 items-baseline text-caption", acceptFirst && "basis-full")} title={`QR order waiting · ${clock(r.submitted_at)}${r.guest_name ? ` · ${r.guest_name}` : ""}`}>
                  <span className="min-w-0 truncate whitespace-pre">
                    <span className="text-status-seated uppercase tracking-[0.04em]">QR order waiting</span>
                    <span className="text-ink-2"> · </span>
                  </span>
                  <span className="flex max-w-full shrink-0 items-baseline whitespace-pre text-ink-2">
                    <span className="min-w-0 truncate whitespace-pre">{clock(r.submitted_at)}</span>
                    {r.guest_name ? <span className="max-w-full shrink-0 truncate whitespace-pre"> · {r.guest_name}</span> : null}
                  </span>
                </span>
                <span className={cx("flex shrink-0 gap-1", acceptFirst && "ml-auto")}>
                  <Button size="md" variant="quiet" isDisabled={offline} onPress={() => onRejectRound(r)} className="text-ink-2">
                    Reject
                  </Button>
                  {/* The order's one primary is the dock's (Pay, or Accept QR order): Accept here is secondary (review 3, S7). */}
                  {dockAccepts ? null : (
                    <Button size="md" variant="secondary" isDisabled={offline || accepting.has(r.id)} isPending={accepting.has(r.id)} onPress={() => onAcceptRound(r)}>
                      Accept
                    </Button>
                  )}
                  {acceptFirst ? (
                    <MenuTrigger>
                      <Button size="md" variant="secondary" iconOnly aria-label="More ways to accept" isDisabled={offline || accepting.has(r.id)}>
                        <Icon icon={ChevronDown} size={18} />
                      </Button>
                      <Menu minWidth={280} onAction={() => onAcceptRound(r, { holdLater: true })}>
                        <MenuItem id="hold-later">{`Accept, send ${acceptFirst.name}, hold the rest`}</MenuItem>
                      </Menu>
                    </MenuTrigger>
                  ) : null}
                </span>
              </div>
              {(() => {
                // A round across more than one course names each of its courses over its lines, in the caption's type.
                const byRoundCourse = byCourse ? roundCourseCaptions(lines, courseNames) : null;
                if (!byRoundCourse || byRoundCourse.length < 2) return lines.map((l) => row(l, "new", null, true));
                return byRoundCourse.map((g) => (
                  <Fragment key={g.caption ?? "no-course"}>
                    {g.caption ? <p className="px-2.5 pt-1 text-caption text-ink-3">{g.caption}</p> : null}
                    {g.lines.map((l) => row(l, "new", null, true))}
                  </Fragment>
                ));
              })()}
              {r.notes ? <p className={cx("px-4 text-caption break-words", mentionsAllergy(r.notes) ? ALLERGY_NOTE_CLASS : "text-ink-2 italic")}>{r.notes}</p> : null}
            </div>
          );
        })}
        {byCourse ? (
          <>
            {looseSent.map((l) => coursedRow(l, null))}
            {looseNew.length ? (
              <>
                <GroupHeader label="To send" />
                {looseNew.map((l) => row(l, "new"))}
              </>
            ) : null}
            {looseHeld.length ? (
              <>
                <GroupHeader label="Held" action={closed ? undefined : { label: "Send all", onPress: () => void actions.fireHeld(pendingLineIds, { ids: looseHeld.map((l) => l.id) }), isDisabled: offline }} />
                {looseHeld.map((l) => row(l, "held"))}
              </>
            ) : null}
            {byCourse.groups.map(({ course, lines }) => {
              const late = lateCourses.has(course.course_no);
              const chip = courseChip(course, late);
              // A course already sent: what is added to it since is marked New, as the order's own new lines are.
              const firstNew = lines.some((l) => l.fire_round != null) ? lines.find((l) => l.fire_round == null && l.status === "pending") : undefined;
              return (
                <div key={`course-${course.course_no}`} role="group" aria-label={course.name} data-course={course.course_no}>
                  <CourseHeader
                    course={course}
                    courses={byCourse.groups.map((g) => g.course)}
                    late={late}
                    newBelow={firstNew !== undefined}
                    closed={closed}
                    offline={offline}
                    onSend={() => void actions.sendCourse(course.course_no, course.name)}
                    onMenu={(k) => void (k === "hold-rest" ? actions.sendCourse(course.course_no, course.name, { holdLater: true }) : actions.holdCourse(course.course_no, course.name))}
                  />
                  {lines.map((l) => (
                    <Fragment key={l.id}>
                      {l === firstNew ? <GroupHeader label="To send" /> : null}
                      {coursedRow(l, chip)}
                    </Fragment>
                  ))}
                </div>
              );
            })}
            {byCourse.removed.length ? (
              <>
                <GroupHeader label="Removed" />
                {byCourse.removed.map((l) => row(l, l.fired_at ? "voided" : "removed"))}
              </>
            ) : null}
          </>
        ) : (
          <>
            {newLines.length ? (
              <>
                <GroupHeader label="To send" />
                {newLines.map((l) => row(l, "new"))}
              </>
            ) : null}
            {held.length ? (
              <>
                <GroupHeader label="Held" action={closed ? undefined : { label: "Send all", onPress: () => void actions.fireHeld(pendingLineIds, { ids: held.map((l) => l.id) }), isDisabled: offline }} />
                {held.map((l) => row(l, "held"))}
              </>
            ) : null}
            {rounds.map(([round, lines]) => {
              const firedAt = lines[0]?.fired_at ?? null;
              const ps = printStatusFor(firedAt);
              return (
                <div key={round}>
                  {/* The round number only tells rounds apart, so it shows once there is a second one. */}
                  <GroupHeader label={`Sent ${firedAt ? clock(firedAt) : ""}`} detail={[rounds.length > 1 ? `round ${round}` : null, ps === "late" ? "⚠ not printed" : null].filter(Boolean).join(" · ") || undefined} action={{ label: "Reprint", onPress: () => onReprintRound({ number: round, firedAt }), isDisabled: offline }} />
                  {lines.map((l) => row(l, l.status === "voided" ? (l.fired_at ? "voided" : "removed") : "sent", ps))}
                </div>
              );
            })}
            {removed.length ? (
              <>
                <GroupHeader label="Removed" />
                {removed.map((l) => row(l, l.fired_at ? "voided" : "removed"))}
              </>
            ) : null}
          </>
        )}
      </div>
      {/* An empty order has nothing to total: the figures appear with the first line. */}
      {empty ? null : (
        <div className="shrink-0 border-t border-rule px-1 pt-1">
          <TotalsBlock rows={rows} pricing={pricing || unpriced} />
        </div>
      )}
      <OfflineTap button={'button[aria-label^="Pay "]'} className="shrink-0">
      {closed ? (
        <ActionDock
          offline={offline}
          primary={order.balance < 0 ? { id: "refund", label: `Refund ${money(-order.balance)}`, ariaLabel: `Refund ${money(-order.balance)} owed to the guest`, onPress: onRefund, isDisabled: !canRefund } : { id: "reopen", label: "Reopen", ariaLabel: "Reopen this order", onPress: onReopen }}
          // Refund is on each bill of the closed order's summary; the dock does not repeat it (review 4 U7).
          secondaries={order.balance < 0 ? [{ id: "reopen", label: "Reopen", onPress: onReopen }] : []}
        />
      ) : (
        <ActionDock
          offline={offline}
          primary={
            order.balance < 0
              ? { id: "refund", label: `Refund ${money(-order.balance)}`, ariaLabel: `Refund ${money(-order.balance)} owed to the guest`, onPress: onRefund, isDisabled: !canRefund }
              : unpriced
                ? { id: "send", label: "Send", ariaLabel: "Send to kitchen, updating", onPress: () => undefined, isPending: true, trailingIcon: ArrowRight }
              : sendable > 0
              ? { id: "send", label: `Send ${sendable}`, ariaLabel: `Send ${sendable} to kitchen`, onPress: () => void actions.send(), trailingIcon: ArrowRight }
              : live.length === 0
                ? // Nothing on the order yet: a disabled Send, not "Pay $0.00".
                  { id: "send", label: "Send", ariaLabel: "Send to kitchen", onPress: () => undefined, isDisabled: true, trailingIcon: ArrowRight }
                : order.balance <= 0 && pendingRounds.length > 0
                  ? // Nothing to pay but a QR order waits: the primary accepts it (its lines are in the block above, with Reject),
                    // sends it to the kitchen and stays on the order; payment comes later, from Pay (review 4 U5).
                    { id: "accept", label: "Accept QR order", ariaLabel: "Accept the QR order and send it to the kitchen", onPress: () => onAcceptRound(pendingRounds[0]!), isPending: accepting.has(pendingRounds[0]!.id) }
                : { id: "pay", label: `Pay ${money(order.balance)}`, ariaLabel: `Pay ${money(order.balance)}`, onPress: onPay, isDisabled: live.length === 0 || (order.balance <= 0 && pendingRounds.length === 0) }
          }
          secondaries={[
            // Hold goes with Send: once nothing new is waiting, Pay takes the space so the dock fits the order column.
            ...(sendable > 0 || unpriced ? [{ id: "hold", label: "Hold", isDisabled: unpriced, icon: Pause, onPress: () => void actions.holdAllNew() }] : []),
            { id: "discount", label: "Discount", icon: Percent, onPress: onDiscount, isDisabled: live.length === 0 || order.pricing_status === "frozen" },
            { id: "bill", label: "Bill", icon: ReceiptText, onPress: onBill, mutates: false, isDisabled: live.length === 0 },
          ]}
        />
      )}
      </OfflineTap>
      {approver ? <ApprovalNote role={approver} className="-mt-2 shrink-0 bg-surface px-4 pb-3 text-right" /> : null}
      <OrderNoteSheet isOpen={editingNote} onClose={() => setEditingNote(false)} order={order} actions={actions} />
    </section>
  );
}
