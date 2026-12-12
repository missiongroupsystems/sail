"use client";

import { AlertTriangle, Check, Clock } from "lucide-react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";
import { Money } from "../components/Money";
import { ALLERGY_NOTE_CLASS, mentionsAllergy } from "../lib/allergy";
import { AllergyPills } from "../components/AllergyPills";
import { allergenNames } from "@sail/shared";

/** "voided": taken off after it was sent to the kitchen; "removed": taken off before it was sent. */
export type LineRowStatus = "new" | "held" | "sent" | "voided" | "removed" | "pending";

export type LineRowProps = {
  quantity: number;
  name: string;
  /** Modifier names, indented one level in secondary text. */
  modifiers?: string[];
  /** Kitchen note, in italics. */
  notes?: string | null;
  /** A guest's allergies flagged on the line (allergen codes): small alert pills under the name, led by the warning sign. */
  allergies?: readonly string[] | null;
  seat?: number | null;
  /** Register amount in cents; `null` while the line is optimistic and the register has not priced it. */
  amountCents: number | null;
  /** A line not yet on the bill (a QR order waiting for acceptance): no amount is shown. */
  noAmount?: boolean;
  status: LineRowStatus;
  /** Reason on removed or voided lines. */
  voidReason?: string | null;
  /** Highlight once (400 ms) when the register changed this row's amount. */
  flash?: boolean;
  /** Slide in on first render (new line). */
  entering?: boolean;
  /** Print status of a sent line: ✓ printed, ◷ waiting, ⚠ not printed. Omit for none: the group header already says sent. */
  printStatus?: "printed" | "waiting" | "late" | null;
  /** A sent line the kitchen display has bumped: "ready" in place of the print status. */
  ready?: boolean;
  /** A small source chip after the name, for example "QR" on guest lines. */
  chip?: string | null;
  onPress?: () => void;
  className?: string;
};

const PRINT_STATUS = {
  printed: { icon: Check, text: "printed", cls: "text-ink-3" },
  waiting: { icon: Clock, text: "waiting", cls: "text-ink-3" },
  late: { icon: AlertTriangle, text: "not printed", cls: "text-status-alert" },
} as const;
const READY = { icon: Check, text: "ready", cls: "text-status-paid" } as const;

/** An order line: quantity, name, modifiers, notes, seat chip, amount in tabular figures. */
export function LineRow({ quantity, name, modifiers = [], notes, allergies, seat, amountCents, noAmount = false, status, voidReason, flash, entering, printStatus, ready, chip, onPress, className }: LineRowProps) {
  const voided = status === "voided" || status === "removed";
  const print = status === "sent" && ready ? READY : status === "sent" && printStatus ? PRINT_STATUS[printStatus] : null;
  const body = (
    <>
      <span className={cx("w-7 shrink-0 pt-px text-line font-semibold tabular", voided ? "text-ink-3 line-through" : "text-ink")}>{quantity}</span>
      <span className="min-w-0 flex-1">
        <span className={cx("flex items-center gap-2 text-line font-medium", voided ? "text-ink-3 line-through" : "text-ink")}>
          <span className="truncate">{name}</span>
          {seat != null ? <span className="inline-flex h-5 min-w-[26px] shrink-0 items-center justify-center rounded-chip bg-surface-2 px-1.5 text-[11.5px] font-medium text-ink-2 tabular">S{seat}</span> : null}
          {chip ? <span className="inline-flex h-5 shrink-0 items-center rounded-chip bg-status-seated-tint px-1.5 text-[11.5px] font-medium text-status-seated">{chip}</span> : null}
          {status === "held" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-caption font-medium text-status-sent">
              <Icon icon={Clock} size={14} /> Held
            </span>
          ) : null}
        </span>
        {voided ? null : <AllergyPills codes={allergies} tone="alert" className="mt-1" />}
        {modifiers.map((m, i) => (
          <span key={i} className="mt-0.5 block truncate text-[13.5px] leading-[1.35] text-ink-2">
            · {m}
          </span>
        ))}
        {/* A note and a reason are never cut off where staff decide: they wrap (final review C-11). */}
        {notes ? <span className={cx("mt-0.5 block text-[13.5px] leading-[1.35] break-words", mentionsAllergy(notes) ? ALLERGY_NOTE_CLASS : "text-ink-2 italic")}>{notes}</span> : null}
        {voided && voidReason ? <span className="mt-0.5 block text-caption text-ink-3 break-words">{status === "removed" ? "Removed" : "Voided"} · {voidReason}</span> : null}
      </span>
      <span className="shrink-0 pt-px text-right">
        {noAmount ? null : status === "pending" || amountCents == null ? (
          <span className="text-caption text-ink-3 italic" aria-live="polite">
            pricing
          </span>
        ) : (
          <Money cents={amountCents} size="line" className={voided ? "text-ink-3 line-through" : "text-ink"} />
        )}
        {print ? (
          <span className={cx("mt-0.5 flex items-center justify-end gap-1 text-caption font-medium", print.cls)}>
            <Icon icon={print.icon} size={14} /> {print.text}
          </span>
        ) : null}
      </span>
    </>
  );
  const classes = cx(
    "flex min-h-14 w-full items-start gap-2.5 rounded-field px-2.5 py-2.5 text-left outline-none",
    flash && "pos-flash keep-motion",
    entering && "pos-line-in",
    onPress && "press pos-touch transition-colors duration-[120ms] data-[pressed]:bg-surface-3 data-[hovered]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-focus",
    className,
  );
  if (!onPress) return <div className={classes}>{body}</div>;
  return (
    <AriaButton onPress={onPress} className={classes} aria-label={`${quantity} ${name}${allergies?.length ? `, allergy: ${allergenNames(allergies).join(", ")}` : ""}${chip ? `, ${chip}` : ""}${status === "sent" ? (print ? `, ${print.text}` : ", sent") : status === "held" ? ", held" : ""}`}>
      {body}
    </AriaButton>
  );
}

export type GroupHeaderProps = {
  /** NEW, HELD, or "SENT 7:42 · round 1". */
  label: string;
  detail?: string;
  action?: { label: string; onPress: () => void; isDisabled?: boolean };
  className?: string;
};

/** A state group header in the order sheet (NEW / HELD / SENT rounds). */
export function GroupHeader({ label, detail, action, className }: GroupHeaderProps) {
  return (
    <div className={cx("flex min-h-11 items-center justify-between gap-2 px-2.5 pt-2 pb-1", className)}>
      <span className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-3">
        {label}
        {detail ? <span className="font-medium normal-case tracking-normal"> · {detail}</span> : null}
      </span>
      {action ? (
        <AriaButton onPress={action.onPress} isDisabled={action.isDisabled} className="press pos-touch min-h-11 min-w-11 rounded-chip bg-surface-2 px-4 text-caption font-medium text-ink outline-none data-[pressed]:bg-surface-3 data-[hovered]:bg-surface-3 data-[disabled]:text-ink-disabled">
          {action.label}
        </AriaButton>
      ) : null}
    </div>
  );
}
