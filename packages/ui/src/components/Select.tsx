"use client";

import { Check, ChevronDown } from "lucide-react";
import type { ReactNode, Ref } from "react";
import {
  Button,
  FieldError,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select as AriaSelect,
  SelectValue,
  Text,
  type Key,
} from "react-aria-components";
import { cx } from "../lib/cx";
import { fieldControl, fieldControlSm, fieldDescription, fieldError, fieldLabel, fieldWrap, type FieldSize } from "./field";
import { Icon } from "./Icon";
import { useLockedDisabled } from "./FieldsLocked";
import { RequiredMark } from "./RequiredMark";

export type SelectItem = {
  id: string;
  label: string;
  description?: string;
  isDisabled?: boolean;
  /** Shown before the label in the list and, once chosen, before the value in the closed trigger (a brand's logo). */
  leading?: ReactNode;
};

export type SelectProps = {
  label?: ReactNode;
  description?: ReactNode;
  errorMessage?: string;
  items: SelectItem[];
  /** `null` shows the placeholder. */
  selectedKey: string | null;
  onSelectionChange: (key: string | null) => void;
  placeholder?: string;
  name?: string;
  isDisabled?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Accessible name when there is no visible label. */
  "aria-label"?: string;
  /** Ids of text elsewhere that describes the trigger (a format note beside it). */
  "aria-describedby"?: string;
  className?: string;
  /** Compact trigger for toolbars and filters (still 44px tall). */
  variant?: "field" | "toolbar";
  /** `sm` is the 36px back-office trigger for filter rows; the default `md` is 44px. Not for the POS. */
  size?: FieldSize;
  /** Reaches the trigger button, so a form can move the focus to the field (a refused field after a save). */
  ref?: Ref<HTMLButtonElement>;
  /** `false`: the list opens below the trigger even when short of room there, scrolling inside, so it never covers its own label. */
  shouldFlip?: boolean;
};

export const listBoxClass = "max-h-[min(50vh,360px)] overflow-auto p-1 outline-none";
/** Floating surfaces wear a ring in their shadow as their edge, so no border as well. */
export const popoverClass =
  "min-w-(--trigger-width) rounded-tile bg-surface shadow-popover outline-none " +
  "data-[entering]:animate-rise-in data-[exiting]:animate-rise-out";
export const listItemClass =
  "flex min-h-11 cursor-default items-center justify-between gap-3 rounded-[8px] px-2.5 py-2 text-body text-ink outline-none " +
  "data-[hovered]:bg-surface-2 data-[focused]:bg-surface-2 data-[pressed]:bg-surface-3 data-[disabled]:text-ink-disabled data-[selected]:font-medium";

export function Select({
  label,
  description,
  errorMessage,
  items,
  selectedKey,
  onSelectionChange,
  placeholder = "Choose…",
  className,
  variant = "field",
  size = "md",
  ref,
  shouldFlip = true,
  ...rest
}: SelectProps) {
  const isDisabled = useLockedDisabled(rest.isDisabled);
  // A Select without leading items renders exactly as it always did: no wrapper, no gap.
  const leading = selectedKey === null ? undefined : items.find((i) => i.id === selectedKey)?.leading;
  const value = (
    <SelectValue className={cx("truncate", isDisabled ? "text-ink-disabled" : "data-[placeholder]:text-ink-3")}>
      {({ isPlaceholder, selectedText, defaultChildren }) => (isPlaceholder ? defaultChildren : selectedText)}
    </SelectValue>
  );
  return (
    <AriaSelect
      {...rest}
      // As on TextField: the form's own check says what is missing, never the browser's bubble.
      validationBehavior="aria"
      isDisabled={isDisabled}
      selectedKey={selectedKey}
      onSelectionChange={(key: Key | null) => onSelectionChange(key === null ? null : String(key))}
      placeholder={placeholder}
      className={cx(fieldWrap, className)}
    >
      {label ? (
        <Label className={fieldLabel}>
          {label}
          {rest.isRequired ? <RequiredMark announced /> : null}
        </Label>
      ) : null}
      {/* The trigger takes the Select's invalid state, so it wears the same red border as an invalid text field. */}
      <Button
        ref={ref}
        data-invalid={rest.isInvalid || undefined}
        className={cx(
          size === "sm" ? fieldControlSm : fieldControl,
          "flex items-center justify-between gap-2 text-left press data-[pressed]:scale-[0.99] aria-expanded:bg-surface-3",
          variant === "toolbar" && "w-auto min-w-32",
        )}
      >
        {/* Off, the placeholder and the chevron take the disabled ink like the value does: a placeholder in ink-3 read
            darker than the disabled fields around it ("Attach a modifier group…" on a read-only product sheet). */}
        {/* The closed trigger shows the chosen label (and its leading), not its description: that helps while choosing, not after. */}
        {leading != null ? (
          // The chosen item's leading (a brand's logo) before its label; the label still truncates beside it.
          <span data-select-leading="" className="flex min-w-0 items-center gap-2">
            {leading}
            {value}
          </span>
        ) : (
          value
        )}
        <Icon icon={ChevronDown} size={16} className={isDisabled ? "text-ink-disabled" : "text-ink-3"} />
      </Button>
      {description ? (
        <Text slot="description" className={fieldDescription}>
          {description}
        </Text>
      ) : null}
      <FieldError className={fieldError}>{errorMessage}</FieldError>
      <Popover className={cx(popoverClass, !shouldFlip && "flex flex-col")} offset={4} shouldFlip={shouldFlip}>
        <ListBox items={items} className={cx(listBoxClass, !shouldFlip && "min-h-0")}>
          {(item) => (
            <ListBoxItem id={item.id} textValue={item.label} isDisabled={item.isDisabled} className={listItemClass}>
              {({ isSelected }) => (
                <>
                  {item.leading}
                  <span className={cx("min-w-0", item.leading != null && "flex-1")}>
                    <span className="block truncate">{item.label}</span>
                    {item.description ? <span className="block truncate text-caption text-ink-2 in-data-[disabled]:text-ink-disabled">{item.description}</span> : null}
                  </span>
                  {isSelected ? <Icon icon={Check} size={16} /> : <span className="size-4" />}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
