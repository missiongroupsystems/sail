"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { FieldError, Input, Label, TextArea, TextField as AriaTextField, type TextFieldProps as AriaTextFieldProps } from "react-aria-components";
import { cx } from "../lib/cx";
import { useLockedDisabled } from "./FieldsLocked";
import { fieldControl, fieldError, fieldLabel, fieldWrap } from "./field";
import { RequiredMark } from "./RequiredMark";
import { listItemClass } from "./Select";

export type ComboSuggestion = { id: string; label: string };

export type ComboFieldProps = Omit<AriaTextFieldProps, "className" | "children" | "value" | "onChange"> & {
  label?: ReactNode;
  value: string;
  /** Every edit, typed or chosen: free text is always allowed. */
  onChange: (value: string) => void;
  /** Suggestions for the text as typed; the list shows while the field has the focus and there are some. */
  suggestions: ComboSuggestion[];
  /** A suggestion was chosen (after `onChange` with its label). */
  onChoose?: (s: ComboSuggestion) => void;
  errorMessage?: string;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  className?: string;
  inputClassName?: string;
  ref?: Ref<HTMLInputElement & HTMLTextAreaElement>;
};

/**
 * A text field that suggests values as someone types (an ARIA 1.2 combobox with a list). Arrow keys move through the
 * suggestions, Enter or a tap chooses one, Escape closes the list; whatever is typed stays the value until then.
 */
export function ComboField({ label, value, onChange, suggestions, onChoose, errorMessage, placeholder, multiline, rows = 2, className, inputClassName, ref, ...rest }: ComboFieldProps) {
  const isDisabled = useLockedDisabled(rest.isDisabled);
  const listId = useId();
  const [focused, setFocused] = useState(false);
  // The list opens on typing and closes on a choice, Escape or leaving the field.
  const [open, setOpen] = useState(false);
  // Closed with Escape: ArrowDown opens it again, in a multiline field too (where it otherwise moves the caret).
  const [escaped, setEscaped] = useState(false);
  const [active, setActive] = useState(-1);
  const shown = focused && open && suggestions.length > 0 && !isDisabled;
  const current = shown && active < suggestions.length ? active : -1;
  const list = useRef<HTMLUListElement>(null);
  // A field near the bottom of a sheet: bring the whole list into view when it opens.
  useEffect(() => {
    if (shown) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);

  const choose = (s: ComboSuggestion) => {
    onChange(s.label);
    onChoose?.(s);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!shown) {
      if (e.key === "ArrowDown" && suggestions.length > 0 && (!multiline || escaped)) {
        e.preventDefault();
        setOpen(true);
        setEscaped(false);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = suggestions.length;
      setActive(e.key === "ArrowDown" ? (current + 1) % n : current <= 0 ? n - 1 : current - 1);
    } else if (e.key === "Enter" && current >= 0) {
      e.preventDefault();
      choose(suggestions[current]!);
    } else if (e.key === "Escape") {
      // Closes the list only: the sheet around the field stays open.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setEscaped(true);
      setActive(-1);
    }
  };
  const control = cx(fieldControl, inputClassName);
  const comboProps = {
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": shown,
    "aria-controls": shown ? listId : undefined,
    "aria-activedescendant": current >= 0 ? `${listId}-${current}` : undefined,
    autoComplete: "off",
    onKeyDown,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      setOpen(false);
      setEscaped(false);
      setActive(-1);
    },
  } as const;

  return (
    <AriaTextField
      {...rest}
      value={value}
      onChange={(v) => {
        onChange(v);
        setOpen(true);
        setEscaped(false);
        setActive(-1);
      }}
      isDisabled={isDisabled}
      validationBehavior={rest.validationBehavior ?? "aria"}
      className={cx(fieldWrap, className)}
    >
      {label ? (
        <Label className={fieldLabel}>
          {label}
          {rest.isRequired ? <RequiredMark /> : null}
        </Label>
      ) : null}
      <div className="relative">
        {multiline ? <TextArea ref={ref} placeholder={placeholder} rows={rows} {...comboProps} className={cx(control, "py-2.5 leading-[22px] resize-y")} /> : <Input ref={ref} placeholder={placeholder} {...comboProps} className={control} />}
        {shown ? (
          <ul ref={list} id={listId} role="listbox" aria-label="Suggestions" className="absolute inset-x-0 top-full z-30 mt-1 max-h-[min(50vh,360px)] overflow-auto rounded-tile bg-surface p-1 shadow-popover animate-rise-in">
            {suggestions.map((s, i) => (
              <li
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                data-focused={i === current || undefined}
                // Keeps the focus (and the caret) in the field, so choosing does not close the list first.
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(s)}
                className={cx(listItemClass, "justify-start text-left")}
              >
                {s.label}
              </li>
            ))}
          </ul>
        ) : null}
        {/* Read out once the list has settled; nothing visible. */}
        <div role="status" aria-live="polite" className="sr-only">
          {shown ? `${suggestions.length} ${suggestions.length === 1 ? "suggestion" : "suggestions"}` : ""}
        </div>
      </div>
      <FieldError className={fieldError}>{errorMessage}</FieldError>
    </AriaTextField>
  );
}
