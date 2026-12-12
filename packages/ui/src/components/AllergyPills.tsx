import { allergenNames } from "@sail/shared";
import { AlertTriangle } from "lucide-react";
import { cx } from "../lib/cx";
import { Icon } from "./Icon";

export type AllergyPillsProps = {
  /** Allergen codes from the shared list; a code not in it shows as its own text. */
  codes: readonly string[] | null | undefined;
  /** `quiet` on an order line or in a basket; `alert` where the food is made, led by the warning sign. */
  tone?: "quiet" | "alert";
  className?: string;
};

const TONE = {
  quiet: "bg-surface-2 text-ink-2",
  alert: "bg-status-alert-tint text-status-alert",
} as const;

/**
 * A line's allergy flags as small pills, in the list's order: the toggle pills' shape, read only. Nothing for a line
 * with none. Read as one phrase, "Allergy: Peanuts, Milk", so a screen reader never hears a list of bare words.
 */
export function AllergyPills({ codes, tone = "quiet", className }: AllergyPillsProps) {
  const names = allergenNames(codes ?? []);
  if (!names.length) return null;
  return (
    <span role="group" aria-label={`Allergy: ${names.join(", ")}`} data-allergy className={cx("flex flex-wrap items-center gap-1", className)}>
      {/* An allergy is never colour alone where it is cooked: the warning sign leads it. */}
      {tone === "alert" ? <Icon icon={AlertTriangle} size={15} className="shrink-0 text-status-alert" /> : null}
      {names.map((n) => (
        <span key={n} aria-hidden className={cx("inline-flex h-[22px] items-center rounded-chip px-2 text-[11.5px] leading-none font-medium whitespace-nowrap", TONE[tone])}>
          {n}
        </span>
      ))}
    </span>
  );
}
