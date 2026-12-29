"use client";

import { Minus, Plus } from "lucide-react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";

export type GuestStepperProps = {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** Accessible name for the group: "Quantity", "Extra shot". */
  label?: string;
  /** 44px keys, for a list of lines; 48px otherwise. */
  compact?: boolean;
  className?: string;
};

const key =
  "press flex items-center justify-center rounded-chip bg-surface-2 text-ink outline-none touch-manipulation select-none transition-colors duration-[120ms] " +
  "data-[pressed]:scale-[0.97] data-[pressed]:bg-surface-3 data-[disabled]:text-ink-disabled " +
  "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus";

/** A quantity stepper with 48px keys (44px when `compact`) and the value in tabular figures. */
export function GuestStepper({ value, onChange, min = 1, max = 50, label = "Quantity", compact = false, className }: GuestStepperProps) {
  // "Decrease quantity of Kopi", not "Fewer quantity" (review 3, S8); the item's name keeps its capital.
  const what = `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  const keyClass = cx(key, compact ? "size-11" : "size-12");
  return (
    <div className={cx("inline-flex items-center gap-2", className)} role="group" aria-label={label}>
      <AriaButton onPress={() => onChange(Math.max(min, value - 1))} isDisabled={value <= min} aria-label={`Decrease ${what}`} className={keyClass}>
        <Icon icon={Minus} size={20} />
      </AriaButton>
      <output className="min-w-10 text-center font-heading text-[20px] font-semibold tabular text-ink" aria-live="polite" aria-label={label}>
        {value}
      </output>
      <AriaButton onPress={() => onChange(Math.min(max, value + 1))} isDisabled={value >= max} aria-label={`Increase ${what}`} className={keyClass}>
        <Icon icon={Plus} size={20} />
      </AriaButton>
    </div>
  );
}
