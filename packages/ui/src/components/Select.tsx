"use client";

import { Check, ChevronDown, Minus } from "lucide-react";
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
import { Button as SailButton } from "./Button";
import { Icon } from "./Icon";
import { useLockedDisabled } from "./FieldsLocked";
import { useEdgeFade } from "../lib/use-edge-fade";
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

export type MultiSelectItem = {
  id: string;
  label: string;
  /** Ticked, unticked, or partly ticked (a parent with some of its sub-rows ticked). */
  checked: boolean | "mixed";
  /** A sub-row, set in under the row above it. */
  indent?: boolean;
  isDisabled?: boolean;
};

export type MultiSelectProps = {
  /** In the order shown, each sub-row right under its parent. */
  items: MultiSelectItem[];
  /** A row was ticked or unticked; the caller works out what that does to the others. */
  onToggle: (id: string) => void;
  /** Unticks everything. Offered only while something is ticked. */
  onClear: () => void;
  /** The closed trigger's text ("All categories", "Food", "3 categories"). */
  text: string;
  clearLabel?: string;
  "aria-label"?: string;
  className?: string;
  size?: FieldSize;
};

/** A checkbox's box, drawn as the Checkbox's own, with the dash for partly ticked. */
function Box({ checked }: { checked: boolean | "mixed" }) {
  const on = checked !== false;
  return (
    <span
      aria-hidden
      className={cx(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border press group-data-[pressed]:scale-[0.94]",
        on ? "border-primary bg-primary text-on-primary" : "border-rule-input bg-surface group-data-[hovered]:border-ink-2",
        "group-data-[disabled]:border-rule group-data-[disabled]:bg-surface-2",
      )}
    >
      {checked === "mixed" ? <Icon icon={Minus} size={12} strokeWidth={3} /> : <Icon icon={Check} size={12} strokeWidth={3} className={on ? undefined : "opacity-0"} />}
    </span>
  );
}

/** About twelve rows, then the list scrolls inside the popover; its bottom (or top) edge fades while there is more beyond it. */
function FadingListBox({ items }: { items: MultiSelectItem[] }) {
  const { ref, onScroll, fadeClass } = useEdgeFade<HTMLDivElement>([items.length], "y");
  return (
    <ListBox ref={ref} onScroll={onScroll} items={items} className={cx("max-h-[min(60vh,536px)] min-h-0 overflow-auto p-1 outline-none", fadeClass)}>
      {(item: MultiSelectItem) => (
        <ListBoxItem
          id={item.id}
          textValue={item.label}
          isDisabled={item.isDisabled}
          // The listbox speaks in aria-selected, which has no "partly": each option also carries aria-checked, so a
          // parent with some sub-rows ticked is heard as half checked. ListBoxItem does not pass aria-checked through.
          ref={(el: HTMLDivElement | null) => el?.setAttribute("aria-checked", String(item.checked))}
          data-checked={String(item.checked)}
          className={cx(
            "group flex min-h-11 cursor-default items-center gap-3 rounded-[8px] py-2 pr-2.5 text-body text-ink outline-none",
            "data-[hovered]:bg-surface-2 data-[focused]:bg-surface-2 data-[pressed]:bg-surface-3 data-[disabled]:text-ink-disabled",
            item.indent ? "pl-[38px]" : "pl-2.5",
          )}
        >
          <Box checked={item.checked} />
          <span className="min-w-0 truncate">{item.label}</span>
        </ListBoxItem>
      )}
    </ListBox>
  );
}

/**
 * A toolbar filter of several choices, as a tree of checkboxes: the Select's trigger, a list of rows each with a
 * checkbox (a sub-row set in under its parent), open until Escape or a press outside, and a quiet Clear under it.
 */
export function MultiSelect({ items, onToggle, onClear, text, clearLabel = "Clear", className, size = "sm", ...rest }: MultiSelectProps) {
  const selected = items.filter((i) => i.checked === true).map((i) => i.id);
  const any = items.some((i) => i.checked !== false);
  return (
    <AriaSelect
      {...rest}
      selectionMode="multiple"
      value={selected}
      onChange={(keys: Key[]) => {
        const next = new Set(keys.map(String));
        // One press changes one row: the row that came or went. A partly ticked row is not selected, so it comes.
        const toggled = items.find((i) => next.has(i.id) !== selected.includes(i.id));
        if (toggled) onToggle(toggled.id);
      }}
      className={cx(fieldWrap, className)}
    >
      <Button className={cx(size === "sm" ? fieldControlSm : fieldControl, "flex w-auto min-w-32 max-w-[150px] items-center justify-between gap-2 text-left press data-[pressed]:scale-[0.99] aria-expanded:bg-surface-3 xl:max-w-[180px]")}>
        {/* Cut short with an ellipsis; the whole text stays in the element, which names the trigger. */}
        <SelectValue className="min-w-0 truncate">{() => text}</SelectValue>
        <Icon icon={ChevronDown} size={16} className="shrink-0 text-ink-3" />
      </Button>
      <Popover className={cx(popoverClass, "flex w-max max-w-[320px] min-w-[max(240px,var(--trigger-width))] flex-col")} offset={4}>
        <FadingListBox items={items} />
        {any ? (
          <div className="shrink-0 p-1 hairline-t">
            <SailButton size="sm" variant="quiet" onPress={onClear}>
              {clearLabel}
            </SailButton>
          </div>
        ) : null}
      </Popover>
    </AriaSelect>
  );
}
