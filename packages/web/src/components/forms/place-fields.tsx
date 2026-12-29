"use client";

import { ComboField, type ComboFieldProps, type ComboSuggestion } from "@sail/ui";
import { useMemo } from "react";
import { Controller, type Control, type FieldValues, type Path } from "react-hook-form";
import { localeSuggestions, timeZoneSuggestions } from "./place-suggestions";

type Bound<T extends FieldValues> = { control: Control<T>; name: Path<T> } & Omit<ComboFieldProps, "value" | "onChange" | "onBlur" | "isInvalid" | "errorMessage" | "name" | "suggestions" | "onChoose" | "plain" | "ref">;

/** A text field that finds codes by typing part of a name; choosing one stores its code, and a code typed by hand is kept. */
function CodeField<T extends FieldValues>({ control, name, find, ...props }: Bound<T> & { find: (text: string) => ComboSuggestion[] }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Finder
          {...props}
          ref={field.ref}
          name={field.name}
          value={(field.value as string | undefined) ?? ""}
          onChange={field.onChange}
          onBlur={field.onBlur}
          isInvalid={!!fieldState.error}
          errorMessage={fieldState.error?.message}
          find={find}
        />
      )}
    />
  );
}

function Finder({ find, ...props }: Omit<ComboFieldProps, "suggestions" | "onChoose" | "plain"> & { find: (text: string) => ComboSuggestion[] }) {
  const suggestions = useMemo(() => find(props.value), [find, props.value]);
  return <ComboField {...props} suggestions={suggestions} onChoose={(s) => props.onChange(s.id)} />;
}

export function RhfTimeZoneField<T extends FieldValues>(props: Bound<T>) {
  return <CodeField {...props} find={timeZoneSuggestions} />;
}

export function RhfLocaleField<T extends FieldValues>(props: Bound<T>) {
  return <CodeField {...props} find={localeSuggestions} />;
}
