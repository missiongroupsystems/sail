"use client";

import { AllergyPills, BrandButton, cx, Icon, InlineError, Money, Pill, RoundTimeline, useLocale, type PillTone, type RoundStage } from "@sail/ui";
import { Ban, Check, CheckCheck, ChefHat, ChevronRight, CircleAlert, ReceiptText, Send, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { ApiError } from "@/lib/api";
import { roundRemoved, roundStage, showsPayPrompt } from "@/lib/status";
import type { GuestStreamStatus } from "@/lib/stream";
import type { GuestLine, GuestRound, GuestSession, OrderView } from "@/lib/types";
import { Dock, PageHeader } from "./Shell";
import { TotalsPanel } from "./TotalsPanel";

export type StatusViewProps = {
  session: GuestSession;
  orderView: OrderView | null;
  loading: boolean;
  /** The register's error when the order view could not be read (shown with its remedy). */
  error: ApiError | null;
  lastRoundId: string | null;
  streamStatus: GuestStreamStatus | null;
  onOrderMore: () => void;
  onCallStaff: () => void;
  onOurTable: () => void;
};

/** "1 × Noodle soup (Chicken, Less spicy)" from a guest line, with its note under it and the register's amount at the right. Long text wraps inside the card. */
export function LineText({ line, struck = false }: { line: GuestLine; struck?: boolean }) {
  return (
    <span className="flex items-start gap-4">
      <LineWords line={line} struck={struck} />
      {line.amount != null && !struck ? <Money cents={line.amount} size="body" className="shrink-0 text-[15.5px] leading-snug text-ink" /> : null}
    </span>
  );
}

function LineWords({ line, struck }: { line: GuestLine; struck: boolean }) {
  return (
    <span className={cx("block min-w-0 flex-1 wrap-anywhere", struck && "text-ink-3 line-through")}>
      <span className={cx("block text-[15.5px] leading-snug", struck ? "text-ink-3" : "text-ink")}>
        <span className="font-medium tabular">{line.quantity} ×</span> {line.name}
        {/* One text node, names trimmed: WebKit showed a gap before ")" when the brackets were nodes of their own (review 5 W5). */}
        {line.modifiers.length ? <span className="text-ink-2">{` (${line.modifiers.map((m) => m.trim()).join(", ")})`}</span> : null}
      </span>
      {struck ? null : <AllergyPills codes={line.allergy_flags} className="mt-1" />}
      {line.notes ? <span className="block text-[13.5px] leading-snug text-ink-2 italic">Note: {line.notes}</span> : null}
    </span>
  );
}

/** The word, tone and icon for a round's stage, as a status pill. */
export function stagePill(stage: RoundStage): { label: string; tone: PillTone; icon: LucideIcon } {
  switch (stage) {
    case "sent":
      return { label: "Sent", tone: "seated", icon: Send };
    case "accepted":
      return { label: "Confirmed", tone: "seated", icon: Check };
    case "preparing":
      return { label: "Preparing", tone: "sent", icon: ChefHat };
    case "done":
      return { label: "Ready", tone: "paid", icon: CheckCheck };
    case "rejected":
      return { label: "Not accepted", tone: "alert", icon: Ban };
  }
}

/** The order status page: the round's timeline, live, in a card with its items, earlier rounds, and what happens next. */
export function StatusView({ session, orderView, loading, error, lastRoundId, streamStatus, onOrderMore, onCallStaff, onOurTable }: StatusViewProps) {
  const { clock } = useLocale();
  const order = orderView?.order ?? null;
  const mine = (orderView?.rounds ?? []).filter((r) => r.mine).sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  const highlighted = mine.find((r) => r.id === lastRoundId) ?? mine[0] ?? null;
  const others = mine.filter((r) => r.id !== highlighted?.id);
  const linesOf = (r: GuestRound) => (orderView?.lines ?? []).filter((l) => r.line_ids.includes(l.id));
  const removed = (r: GuestRound) => roundRemoved(r, orderView);

  return (
    <>
      <PageHeader title={`Table ${session.table.name}`} subtitle={order ? `Order ${order.order_no}` : undefined} onBack={onOrderMore} backLabel="Back to the menu" />

      <main className="flex w-full min-w-0 flex-col gap-4 px-4 pb-44 pt-4">
        {highlighted && !removed(highlighted) ? <SentBanner stage={roundStage(highlighted, order)} at={clock(highlighted.submitted_at)} guestName={highlighted.guest_name} /> : null}
        {!orderView && loading ? <p className="text-[15px] text-ink-2">Loading…</p> : null}
        {!orderView && error ? <InlineError error={{ message: error.message, remedy: error.remedy ?? "Try again in a moment." }} /> : null}
        {orderView && !highlighted ? <p className="py-8 text-center text-[15px] text-ink-2">You haven&rsquo;t ordered yet.</p> : null}

        {highlighted ? (
          <section aria-label="Latest order" className="flex flex-col rounded-sheet border border-rule bg-surface">
            {/* The banner says when it was sent and the timeline where it is: the card carries no head of its own to say it again.
                A round staff removed has neither, so its head and Removed pill say so. */}
            {removed(highlighted) ? (
              <RoundHead title={highlighted.guest_name ?? "Your order"} at={`Sent ${clock(highlighted.submitted_at)}`} pill={removedPill} />
            ) : (
              <RoundTimeline stage={roundStage(highlighted, order)} rejectReason={highlighted.reject_reason} holdOrders={session.hold_orders} className="px-4 py-3" />
            )}
            <div className="border-t border-rule-subtle px-4">
              <RoundLines round={highlighted} lines={linesOf(highlighted)} />
            </div>
          </section>
        ) : null}

        {others.length ? (
          <section aria-label="Earlier orders" className="flex flex-col gap-3">
            <h2 className="pt-2 font-display text-[16px] font-semibold tracking-tight text-ink">Earlier from this phone</h2>
            {others.map((r) => {
              const stage = roundStage(r, order);
              return (
                <div key={r.id} className="flex flex-col rounded-sheet border border-rule bg-surface">
                  <RoundHead title={r.guest_name ?? "Your order"} at={`Sent ${clock(r.submitted_at)}`} pill={removed(r) ? removedPill : stagePill(stage)} />
                  {stage === "rejected" && r.reject_reason ? <p className="px-4 pb-2 text-[13.5px] text-ink-2 wrap-anywhere">{r.reject_reason}</p> : null}
                  <div className="border-t border-rule-subtle px-4">
                    <RoundLines round={r} lines={linesOf(r)} />
                  </div>
                </div>
              );
            })}
          </section>
        ) : null}

        {orderView?.totals && hasBilledLines(orderView) ? <TotalsPanel totals={orderView.totals} soFar={hasWaitingRound(orderView)} /> : null}
        {showsPayPrompt(orderView) ? <PayLine onAskForBill={onCallStaff} /> : null}
        <AriaButton
          onPress={onOurTable}
          className="press flex min-h-14 w-full items-center gap-3 rounded-sheet border border-rule px-4 py-3 text-left outline-none transition-colors duration-[120ms] data-[hovered]:bg-surface-2 data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus"
        >
          <Icon icon={ReceiptText} size={20} className="text-ink-2" />
          <span className="min-w-0 flex-1 text-[15.5px] font-medium text-ink">See table orders</span>
          <Icon icon={ChevronRight} size={20} className="text-ink-3" />
        </AriaButton>
        {streamStatus === "reconnecting" ? (
          <p role="status" className="text-caption text-ink-2">
            Reconnecting… updates may be a moment behind.
          </p>
        ) : null}
      </main>

      <Dock>
        <div className="flex items-center gap-2.5">
          <BrandButton variant="secondary" className="min-h-14 flex-1 text-[16px]" onPress={onCallStaff}>
            Call staff
          </BrandButton>
          {/* "Order more" once this phone has sent something; before that it simply orders (final2 C Low). */}
          <BrandButton variant="accent" className="min-h-14 flex-[1.4] text-[16.5px]" onPress={onOrderMore}>
            {highlighted ? "Order more" : "Order"}
          </BrandButton>
        </div>
      </Dock>
    </>
  );
}

/**
 * The banner under the header after a send. It follows the round's stage, as the pill and the timeline do: "Order sent"
 * while staff confirm it, "Order confirmed" until the kitchen has it, "Order not accepted" when staff turned it down. Once
 * the kitchen is done the banner goes: the pill and the timeline say Ready (live-test final2 C-4).
 */
function SentBanner({ stage, at, guestName }: { stage: RoundStage; at: string; guestName: string | null }) {
  if (stage === "done") return null;
  const rejected = stage === "rejected";
  const title = rejected ? "Order not accepted" : stage === "sent" ? "Order sent" : "Order confirmed";
  const sub = rejected ? "Staff could not accept it. Ask them, or order again." : stage === "sent" ? "Waiting for staff to confirm." : stage === "preparing" ? "The kitchen is preparing it." : "It goes to the kitchen next.";
  return (
    <div role="status" className={cx("flex items-start gap-3 rounded-sheet px-4 py-3.5", rejected ? "bg-status-alert-tint" : "bg-status-paid-tint")}>
      <Icon icon={rejected ? CircleAlert : Check} size={20} className={cx("mt-0.5 shrink-0", rejected ? "text-status-alert" : "text-status-paid")} />
      <div className="min-w-0">
        <h2 className={cx("font-display text-[16px] leading-snug font-semibold", rejected ? "text-status-alert" : "text-status-paid")}>{title}</h2>
        <p className="text-[14px] leading-snug text-ink-2 wrap-anywhere">
          {sub}
          <span className="tabular">
            {" "}
            {at}
            {guestName ? ` · ${guestName}` : ""}
          </span>
        </p>
      </div>
    </div>
  );
}

/** How to pay, once there is something to pay for; "ask for the bill" opens Call staff, where the bill comes first. */
export function PayLine({ onAskForBill }: { onAskForBill: () => void }) {
  return (
    <p className="px-1 text-[14px] leading-snug text-ink-2">
      Pay at the counter, or{" "}
      <AriaButton onPress={onAskForBill} className="rounded-chip font-medium text-ink underline underline-offset-2 outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus">
        ask for the bill
      </AriaButton>
      .
    </p>
  );
}

/** A round card's head: who and when on the left, the stage as a pill on the right. */
export function RoundHead({ title, at, pill, extra }: { title: string; at: string; pill: { label: string; tone: PillTone; icon: LucideIcon }; extra?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5">
      <div className="min-w-0">
        <p className="flex items-center gap-2 font-display text-[15.5px] font-semibold text-ink">
          <span className="min-w-0 truncate">{title}</span>
          {extra}
        </p>
        <p className="text-[13px] text-ink-3 tabular">{at}</p>
      </div>
      <Pill tone={pill.tone} icon={pill.icon}>
        {pill.label}
      </Pill>
    </div>
  );
}

export const removedPill = { label: "Removed", tone: "neutral" as const, icon: Ban };

/** In place of the lines of a round with none to show: what staff removed, or how many items a round not read yet holds. */
export function NoLines({ round }: { round: GuestRound }) {
  const n = round.line_ids.length === 1 ? "this item" : "these items";
  return <p className="py-3 text-[13.5px] text-ink-2">{round.status === "pending" || round.status === "rejected" ? `${round.line_ids.length} ${round.line_ids.length === 1 ? "item" : "items"}` : `Staff removed ${n}.`}</p>;
}

function RoundLines({ round, lines }: { round: GuestRound; lines: GuestLine[] }) {
  if (!lines.length) return <NoLines round={round} />;
  return (
    <>
      <ul className="flex flex-col divide-y divide-rule-subtle" aria-label="Items in this order">
        {lines.map((l) => (
          <li key={l.id} className="py-3">
            <LineText line={l} struck={l.status === "voided"} />
          </li>
        ))}
      </ul>
      <WaitingTotal round={round} />
    </>
  );
}

/** Under a waiting round's lines: its own total as the register added it, and that it is not on the bill until staff confirm it. */
export function WaitingTotal({ round }: { round: GuestRound }) {
  if (round.status !== "pending" || round.waiting_total == null) return null;
  return (
    <p className="flex items-baseline justify-between gap-4 border-t border-rule-subtle py-3 text-[13.5px] text-ink-2">
      <span className="min-w-0">Not on the bill until staff confirm it</span>
      <Money cents={round.waiting_total} size="body" className="shrink-0 text-[13.5px] text-ink-2" />
    </p>
  );
}

/** Whether any line is on the bill (not in a round waiting for staff, and not removed): only then are the table's figures worth showing. */
export function hasBilledLines(view: OrderView | null | undefined): boolean {
  // Held by staff at the POS is on the bill; only a line of a round still waiting for staff is not.
  const waiting = new Set((view?.rounds ?? []).filter((r) => r.status === "pending").flatMap((r) => r.line_ids));
  return (view?.lines ?? []).some((l) => l.status !== "voided" && !(l.status === "held" && waiting.has(l.id)));
}

/** Whether a round is waiting for staff: the table's figures are then only what is on the bill so far. */
export function hasWaitingRound(view: OrderView | null | undefined): boolean {
  return (view?.rounds ?? []).some((r) => r.status === "pending");
}
