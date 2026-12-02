"use client";

import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { useEdgeFade } from "../lib/use-edge-fade";
import { Icon } from "../components/Icon";
import { Money } from "../components/Money";

export type BillCardStatus = "open" | "paid" | "partially_refunded" | "refunded";

export type BillCardLine = {
  id: string;
  name: string;
  /** "⅓" or "1/3" share of a line split between bills. */
  share?: string | null;
  detail?: string | null;
  amountCents: number;
  /** Tap a line on a bill to pick it as the one to move (By item). */
  onPress?: () => void;
  isSelected?: boolean;
  isDisabled?: boolean;
};

export type BillCardRow = { key: string; label: string; cents: number; kind?: "row" | "total" | "paid" | "balance" };

export type BillCardProps = {
  /** "Bill 2 · Seat 2". */
  label: string;
  status: BillCardStatus;
  lines: BillCardLine[];
  /** Adjustments, tax, total, paid and balance as the register returned them. */
  rows: BillCardRow[];
  /** Tenders on a paid bill: "Card · $41.56". */
  tenders?: { id: string; label: string; cents: number }[];
  /** Highlight as the target while a line is selected (tap a line, then a bill). */
  isTarget?: boolean;
  onPress?: () => void;
  isDisabled?: boolean;
  /** Overrides the status word on a paid bill: "Tip still to give back: $2.00". */
  statusLabel?: string | null;
  /** An open bill with a payment on it already: it gets a "Part paid" chip (an untouched bill has none). */
  partPaid?: boolean;
  /** [Pre-bill] [Pay] on unpaid bills; [Get invoice] [Refund] on paid ones. */
  actions?: ReactNode;
  /** One quiet line under the figures, as the printed bill has it ("Tax includes rounding so the bills add up…"). */
  note?: string | null;
  className?: string;
};

const STATUS_LABEL: Record<BillCardStatus, string> = { open: "", paid: "Paid", partially_refunded: "Partly refunded", refunded: "Refunded" };

/** One bill as a column card: lines with their share, totals, a lock when paid, and the bill's own actions. */
export function BillCard({ label, status, lines, rows, tenders, isTarget, onPress, isDisabled, actions, statusLabel, partPaid, note, className }: BillCardProps) {
  const { ref: linesRef, onScroll: onLinesScroll, fadeClass: linesFade } = useEdgeFade<HTMLDivElement>([lines.length], "y");
  const paid = status !== "open";
  const body = (
    <>
      <header className="flex min-h-12 items-center justify-between gap-2 border-b border-rule-subtle px-4 py-2.5">
        <h3 className="truncate font-heading text-[17px] font-semibold text-ink">{label}</h3>
        {paid ? (
          <span className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-chip bg-status-paid-tint px-2 text-[11.5px] font-medium text-status-paid">
            <Icon icon={Lock} size={13} /> {statusLabel ?? STATUS_LABEL[status]}
          </span>
        ) : isTarget ? (
          <span className="shrink-0 text-caption font-medium text-status-seated">Tap to move here</span>
        ) : partPaid ? (
          // Every bill starts unpaid: the chip marks one with a payment on it already.
          <span className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-chip bg-surface-2 px-2 text-[11.5px] font-medium text-ink-2">
            <span aria-hidden className="inline-block size-2.5 rounded-full border border-current" /> Part paid
          </span>
        ) : null}
      </header>
      {/* A list longer than the card scrolls, and its edge fades where there is more, so a row cut mid-way reads as more to see. */}
      <div ref={linesRef} onScroll={onLinesScroll} className={cx("min-h-0 flex-1 overflow-y-auto px-2 py-1", linesFade)}>
        {lines.length === 0 ? <p className="px-2 py-3 text-[14.5px] text-ink-3">Nothing on this bill yet.</p> : null}
        {lines.map((l) => {
          const inner = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] text-ink">{l.name}</span>
                {l.detail ? <span className="block truncate text-[13px] text-ink-2">{l.detail}</span> : null}
                {/* A shared line says so in words under its name, not as a chip. */}
                {l.share && l.share !== "1" ? <span className="block text-[12.5px] text-ink-2 tabular">Shared · <span className="font-medium text-ink">{l.share} share</span></span> : null}
              </span>
              <Money cents={l.amountCents} size="body" className="shrink-0 text-ink" />
            </>
          );
          const cls = cx(
            "flex w-full items-start gap-2 rounded-field px-2 py-1.5 text-left outline-none",
            l.isSelected && "bg-surface-3 shadow-[inset_0_0_0_1.5px_var(--ink)]",
            l.onPress && "press pos-touch min-h-11 transition-colors duration-[120ms] data-[pressed]:bg-surface-3 data-[hovered]:bg-surface-2 data-[disabled]:text-ink-disabled data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-focus",
          );
          // Inside a bill that is itself the tap target, a line is part of that target: no button in a button (review 5 W3).
          return l.onPress && !onPress ? (
            <AriaButton key={l.id} onPress={l.onPress} isDisabled={l.isDisabled} aria-pressed={l.isSelected} className={cls}>
              {inner}
            </AriaButton>
          ) : (
            <div key={l.id} className={cls}>
              {inner}
            </div>
          );
        })}
      </div>
      {rows.length ? (
        <dl className="border-t border-rule-subtle px-4 pt-2.5 pb-1">
          {rows.map((r) => (
            <div key={r.key} className={cx("flex items-center justify-between gap-2", r.kind === "total" ? "mt-1.5 min-h-9 pt-1.5 hairline-t" : "min-h-6")}>
              <dt className={cx("truncate", r.kind === "total" ? "font-heading text-line font-semibold text-ink" : "text-[13px] text-ink-2")}>{r.label}</dt>
              <dd className="shrink-0">
                <Money cents={r.cents} size={r.kind === "total" ? "heading" : "caption"} className={r.kind === "total" ? "font-heading text-ink" : "text-ink"} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {tenders?.length ? (
        <ul className="px-4 pb-2 text-[13px] text-ink-2">
          {tenders.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{t.label}</span>
              <Money cents={t.cents} size="caption" />
            </li>
          ))}
        </ul>
      ) : null}
      {/* Under the paid rows and their tenders, not between them (review 5 W5). */}
      {note ? <p className="px-4 pb-2 text-caption text-ink-2">{note}</p> : null}
      {actions ? <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-rule-subtle px-2.5 py-2.5">{actions}</footer> : null}
    </>
  );
  const classes = cx(
    // The bills share the row (three at 1180 wide, review 4 U7), each between 260 and 400 px; one per row when narrow.
    "flex max-h-full min-w-[260px] max-w-[400px] flex-1 basis-[260px] flex-col self-start overflow-hidden rounded-panel border border-rule text-left max-[960px]:max-h-none max-[960px]:w-full max-[960px]:max-w-none",
    isTarget ? "border-transparent shadow-[inset_0_0_0_2px_var(--status-seated)] bg-status-seated-tint" : paid ? "bg-[color-mix(in_oklab,var(--status-paid-tint)_60%,var(--surface))]" : "bg-surface",
    className,
  );
  if (onPress) {
    // The whole card is the target: one button laid over it, so a tap on a line, the figures or the actions moves the
    // picked line here, and no button sits inside another (review 5 W3).
    return (
      <section aria-label={label} className={cx(classes, "relative")}>
        {body}
        <AriaButton onPress={onPress} isDisabled={isDisabled} aria-label={`${label}, move the selected line here`} className="press pos-touch absolute inset-0 z-10 rounded-panel outline-none data-[disabled]:opacity-60 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus" />
      </section>
    );
  }
  return (
    <section aria-label={label} className={classes}>
      {body}
    </section>
  );
}
