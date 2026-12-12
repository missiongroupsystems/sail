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

/**
 * A line's allergy flags as small pills, in the list's order: the toggle pills' shape, read only. Nothing for a line
 * with none. Read as one phrase, "Allergy: Peanuts, Milk", so a screen reader never hears a list of bare words.
 */
export function AllergyPills({ codes, tone = "quiet", size = "sm", className }: AllergyPillsProps) {
  const names = allergenNames(codes ?? []);
  if (!names.length) return null;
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
