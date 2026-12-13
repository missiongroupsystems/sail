"use client";

import { useId, type ReactNode } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { cx } from "../lib/cx";
import { fieldLabel, fieldWrap } from "../components/field";
import { useLockedDisabled } from "../components/FieldsLocked";

export type TogglePillsProps<K extends string = string> = {
  label: ReactNode;
  options: readonly { id: K; label: string }[];
  value: readonly K[];
  /** The chosen ids, in the options' order. */
  onChange: (value: K[]) => void;
  isDisabled?: boolean;
  className?: string;
  /** In place of the field label's style, where the pills sit among a sheet's own headings. */
  labelClassName?: string;
};

/** A labelled row of pills, any number on: one tap turns a pill on or off. Each is a toggle button (`aria-pressed`). */
export function TogglePills<K extends string = string>({ label, options, value, onChange, isDisabled: ownDisabled, className, labelClassName }: TogglePillsProps<K>) {
  const isDisabled = useLockedDisabled(ownDisabled);
  const labelId = useId();
  return (
    <div className={cx(fieldWrap, className)}>
      <span id={labelId} className={labelClassName ?? fieldLabel}>
        {label}
      </span>
      <ToggleButtonGroup
        aria-labelledby={labelId}
        selectionMode="multiple"
        selectedKeys={value}
        onSelectionChange={(keys) => onChange(options.filter((o) => keys.has(o.id)).map((o) => o.id))}
        isDisabled={isDisabled}
        className="flex flex-wrap gap-2"
      >
        {options.map((o) => (
          <ToggleButton
            key={o.id}
            id={o.id}
            className={cx(
              "press inline-flex h-9 max-sm:h-11 cursor-default items-center rounded-chip px-3.5 text-[13px] font-medium outline-none transition-colors duration-[120ms]",
              "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus",
              "bg-surface-2 text-ink-2 data-[hovered]:bg-surface-3 data-[hovered]:text-ink",
              "data-[selected]:bg-primary data-[selected]:text-on-primary",
              "data-[disabled]:cursor-not-allowed data-[disabled]:not-data-[selected]:text-ink-disabled data-[disabled]:data-[selected]:opacity-60",
            )}
          >
            {o.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  );
}
