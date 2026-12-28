import { allergenNames } from "@sail/shared";
import { AlertTriangle } from "lucide-react";
import { cx } from "../lib/cx";
import { Icon } from "./Icon";

export type AllergyPillsProps = {
  /** Allergen codes from the shared list; a code not in it shows as its own text. */
  codes: readonly string[] | null | undefined;
  /** `quiet` on an order line or in a basket; `alert` where the food is made, led by the warning sign. */
  tone?: "quiet" | "alert";
  /** `sm` everywhere but the kitchen display; `lg` there, at its modifier lines' size, larger again on a wide screen. */
  size?: "sm" | "lg";
  /**
   * One chip that says the word, "Allergy · Peanuts, Milk", in place of a pill per allergen: for the kitchen, where a
   * bare "Peanuts" can read as an ingredient. The names wrap inside the chip when the card is narrow.
   */
  labelled?: boolean;
  className?: string;
};

const TONE = {
  quiet: "bg-surface-2 text-ink-2",
  alert: "bg-status-alert-tint text-status-alert",
} as const;

const SIZE = {
  sm: { pill: "h-[22px] px-2 text-[11.5px]", icon: "" },
  lg: { pill: "h-7 px-2.5 text-[14.5px] min-[1600px]:h-8 min-[1600px]:px-3 min-[1600px]:text-[17px]", icon: "min-[1600px]:size-[19px]" },
} as const;

/** The labelled chip's box: its height grows when the names wrap, so it never truncates an allergen. */
const LABELLED = {
  sm: "min-h-[22px] px-2 py-0.5 text-[11.5px]",
  lg: "min-h-7 px-2.5 py-1 text-[14.5px] min-[1600px]:min-h-8 min-[1600px]:px-3 min-[1600px]:text-[17px]",
} as const;

/**
 * A line's allergy flags as small pills, in the list's order: the toggle pills' shape, read only. Nothing for a line
 * with none. Read as one phrase, "Allergy: Peanuts, Milk", so a screen reader never hears a list of bare words.
 */
export function AllergyPills({ codes, tone = "quiet", size = "sm", labelled = false, className }: AllergyPillsProps) {
  const names = allergenNames(codes ?? []);
  if (!names.length) return null;
  if (labelled) return <LabelledChip text={names.join(", ")} tone={tone} size={size} className={className} />;
  return (
    <span role="group" aria-label={`Allergy: ${names.join(", ")}`} data-allergy className={cx("flex flex-wrap items-center gap-1", className)}>
      {/* An allergy is never colour alone where it is cooked: the warning sign leads it. */}
      {tone === "alert" ? <Icon icon={AlertTriangle} size={size === "lg" ? 17 : 15} className={cx("shrink-0 text-status-alert", SIZE[size].icon)} /> : null}
      {names.map((n) => (
        <span key={n} aria-hidden className={cx("inline-flex items-center rounded-chip leading-none font-medium whitespace-nowrap", SIZE[size].pill, TONE[tone])}>
          {n}
        </span>
      ))}
    </span>
  );
}

/** "⚠ Allergy · Peanuts, Milk": the word, then what it is about, wrapping inside the chip rather than truncating. */
function LabelledChip({ text, tone, size, label = true, className }: { text: string; tone: "quiet" | "alert"; size: "sm" | "lg"; label?: boolean; className?: string }) {
  return (
    <span role="group" aria-label={label ? `Allergy: ${text}` : text} data-allergy className={cx("flex", className)}>
      <span aria-hidden className={cx("inline-flex max-w-full items-center gap-1.5 rounded-chip leading-tight font-medium", LABELLED[size], TONE[tone])}>
        {tone === "alert" ? <Icon icon={AlertTriangle} size={size === "lg" ? 17 : 13} className={cx("shrink-0", SIZE[size].icon)} /> : null}
        <span className="min-w-0 break-words">
          {label ? (
            <>
              <span className="font-semibold">Allergy</span>
              {` · ${text}`}
            </>
          ) : (
            text
          )}
        </span>
      </span>
    </span>
  );
}

/** A note that already says the word ("Peanut allergy", "allergic to shellfish", "Nussallergie") needs no "Allergy" before it. */
const SAYS_ALLERGY = /allerg/i;

/**
 * A typed note that speaks of an allergy (`mentionsAllergy`), in the labelled chip's form: "⚠ Allergy · no prawns", so a
 * note and a flagged allergen read the same where food is made. A note that already says allergy shows in the same
 * chip without the word added ("⚠ Peanut allergy", not "Allergy · Peanut allergy"). The note is shown whole, as typed.
 */
export function AllergyNote({ note, size = "lg", className }: { note: string; size?: "sm" | "lg"; className?: string }) {
  return <LabelledChip text={note} tone="alert" size={size} label={!SAYS_ALLERGY.test(note)} className={className} />;
}
