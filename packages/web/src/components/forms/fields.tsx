"use client";

import { Checkbox, CheckboxGroup, Select, Switch, TextField, type CheckboxGroupProps, type SelectProps, type SwitchProps, type TextFieldProps } from "@sail/ui";
import type { ReactNode } from "react";
import { Controller, type Control, type FieldValues, type Path } from "react-hook-form";

/** react-hook-form adapters for the ui fields, so forms stay declarative and errors land under the field. */

type Bound<T extends FieldValues> = { control: Control<T>; name: Path<T> };

export function RhfTextField<T extends FieldValues>({
  control,
  name,
  ...props
}: Bound<T> & Omit<TextFieldProps, "value" | "onChange" | "onBlur" | "isInvalid" | "errorMessage" | "name">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          {...props}
          // The ref lets the form move the focus here when the register refuses this field.
          ref={field.ref}
          name={field.name}
          value={(field.value as string | undefined) ?? ""}
          onChange={field.onChange}
          onBlur={field.onBlur}
          isInvalid={!!fieldState.error}
          errorMessage={fieldState.error?.message}
        />
      )}
    />
  );
}

export function RhfSelect<T extends FieldValues>({
  control,
  name,
  ...props
}: Bound<T> & Omit<SelectProps, "selectedKey" | "onSelectionChange" | "isInvalid" | "errorMessage" | "name">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Select
          {...props}
          ref={field.ref}
          name={field.name}
          // A value that is none of the items (a choice not made yet) shows the placeholder.
          selectedKey={props.items.some((i) => i.id === field.value) ? (field.value as string) : null}
          onSelectionChange={(key) => field.onChange(key)}
          isInvalid={!!fieldState.error}
          errorMessage={fieldState.error?.message}
        />
      )}
    />
  );
}

export function RhfSwitch<T extends FieldValues>({ control, name, ...props }: Bound<T> & Omit<SwitchProps, "isSelected" | "onChange" | "name">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => <Switch {...props} inputRef={field.ref} name={field.name} isSelected={Boolean(field.value)} onChange={field.onChange} onBlur={field.onBlur} />}
    />
  );
}

export type CheckboxOption = { id: string; label: string; description?: ReactNode; /** Shown before the label (a brand's logo). */ leading?: ReactNode };

export function RhfCheckboxGroup<T extends FieldValues>({
  control,
  name,
  options,
  emptyHint,
  ...props
}: Bound<T> & { options: CheckboxOption[]; emptyHint?: ReactNode } & Omit<CheckboxGroupProps, "value" | "onChange" | "children" | "isInvalid" | "errorMessage" | "name">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <CheckboxGroup
          {...props}
          name={field.name}
          value={(field.value as string[] | undefined) ?? []}
          onChange={field.onChange}
          isInvalid={!!fieldState.error}
          errorMessage={fieldState.error?.message}
        >
          {options.length === 0 ? <p className="py-2 text-caption text-ink-2">{emptyHint ?? "Nothing to choose from yet."}</p> : null}
          {/* The first box takes the focus when the register refuses the group. */}
          {options.map((o, i) => (
            <Checkbox key={o.id} value={o.id} description={o.description} inputRef={i === 0 ? field.ref : undefined}>
              {o.leading ? (
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  {o.leading}
                  <span className="min-w-0">{o.label}</span>
                </span>
              ) : (
                o.label
              )}
            </Checkbox>
          ))}
        </CheckboxGroup>
      )}
    />
  );
}

/**
 * A labelled group of fields inside a sheet. `variant="label"` gives the title as a quiet sentence-case section label
 * ("Totals", "Bills") instead of a line heading; the default is unchanged.
 */
export function FormSection({ title, hint, children, variant = "heading" }: { title?: ReactNode; hint?: ReactNode; children: ReactNode; variant?: "heading" | "label" }) {
  return (
    <section className="flex flex-col gap-4">
      {title ? (
        <div>
          <h3 className={variant === "label" ? "text-[13px] leading-[1.4] font-medium text-ink-2" : "text-line text-ink"}>{title}</h3>
          {hint ? <p className="text-caption text-ink-2">{hint}</p> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
