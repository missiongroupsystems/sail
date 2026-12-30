"use client";

import { LOGO_HINT, LOGO_TYPES, logoFileProblem } from "@sail/shared";
import { BrandLogo, Button, fieldDescription, fieldError, fieldLabel, fieldWrap } from "@sail/ui";
import { useId, useRef } from "react";

export type ImageFieldProps = {
  label: string;
  /** The word for it in the buttons: "Replace logo", "Remove logo". */
  noun: string;
  /** A data URL or an https address; empty for none. */
  value: string;
  onChange: (value: string) => void;
  /** A file refused before it is read. */
  onProblem: (message: string) => void;
  error?: string;
  hint?: string;
  size?: number;
  isDisabled: boolean;
};

/**
 * A small image kept with its record: chosen from a file, which is checked (type and size) before it is read, then held
 * in the form as a data URL. Shown at a fixed size, with Remove beside it.
 */
export function ImageField({ label, noun, value, onChange, onProblem, error, hint = LOGO_HINT, size = 44, isDisabled }: ImageFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = logoFileProblem(file);
    if (problem) return onProblem(problem);
    const reader = new FileReader();
    reader.onload = () => onChange(String(reader.result));
    reader.readAsDataURL(file);
  };
  return (
    <div role="group" aria-labelledby={id} className={fieldWrap}>
      <span id={id} className={fieldLabel}>
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-3">
        {value ? <BrandLogo src={value} size={size} /> : null}
        <Button isDisabled={isDisabled} onPress={() => input.current?.click()}>
          {value ? `Replace ${noun}` : "Choose image"}
        </Button>
        {value ? (
          <Button variant="quiet" isDisabled={isDisabled} onPress={() => onChange("")}>
            Remove {noun}
          </Button>
        ) : null}
      </div>
      <input
        ref={input}
        type="file"
        accept={LOGO_TYPES.join(",")}
        hidden
        disabled={isDisabled}
        aria-label={`${label} file`}
        onChange={(e) => {
          pick(e.target.files?.[0]);
          // The same file chosen again after a refusal is a new choice.
          e.target.value = "";
        }}
      />
      {error ? (
        <p role="alert" className={fieldError}>
          {error}
        </p>
      ) : (
        <p className={fieldDescription}>{hint}</p>
      )}
    </div>
  );
}
