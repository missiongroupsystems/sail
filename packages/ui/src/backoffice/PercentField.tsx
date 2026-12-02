"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { TextField } from "../components/TextField";

/**
 * "9", "9.5", "9.25%" -> basis points (925). Up to two decimals; null for empty; undefined when malformed. A minus sign
 * is read only where `signed` allows it ("-5" -> -500); elsewhere it makes the text malformed. It was once dropped, so
 * "-5" read as 5% and a bulk price edit meant to lower prices raised them (T2 bug 1).
 */
export function parsePercent(text: string, signed = false): number | null | undefined {
  const trimmed = text.trim().replace(/^[\u2212\u2013]/, "-");
  const negative = trimmed.startsWith("-");
  const rest = negative ? trimmed.slice(1) : trimmed;
  if (/[-\u2212\u2013]/.test(rest) || (negative && !signed)) return undefined;
  const clean = rest.replace(/[^\d.]/g, "");
  // A minus sign alone is a signed number not typed yet.
  if (clean === "") return null;
  const m = /^(\d*)(?:\.(\d*))?$/.exec(clean);
  if (!m) return undefined;
  const [, wholeRaw = "", fracRaw = ""] = m;
  if (fracRaw.length > 2) return undefined;
  const whole = wholeRaw === "" ? "0" : wholeRaw;
  const bps = Number(`${whole}${fracRaw.padEnd(2, "0")}`);
  if (!Number.isSafeInteger(bps)) return undefined;
  return negative && bps !== 0 ? -bps : bps;
}

/** 925 -> "9.25"; 900 -> "9"; -50 -> "-0.5". */
export function percentText(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isInteger(bps)) return "";
  const sign = bps < 0 ? "-" : "";
  const whole = Math.trunc(Math.abs(bps) / 100);
  const frac = Math.abs(bps) % 100;
  if (frac === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

export type PercentFieldProps = {
  label?: ReactNode;
  description?: ReactNode;
  errorMessage?: string;
  /** Basis points (900 = 9%), as the API stores them. */
  value: number | null;
  /** A minus sign is allowed ("-5" is -500, a change down). Without it a minus sign is refused, never dropped. */
  signed?: boolean;
  onChange: (bps: number | null) => void;
  onBlur?: () => void;
  placeholder?: string;
  name?: string;
  isDisabled?: boolean;
  isInvalid?: boolean;
  autoFocus?: boolean;
  "aria-label"?: string;
  className?: string;
};

/** A percentage input: the person types "9.5", the form holds 950 basis points. */
export function PercentField({ value, onChange, onBlur, placeholder = "0", isInvalid, errorMessage, className, signed = false, ...rest }: PercentFieldProps) {
  const [text, setText] = useState(() => percentText(value));
  const [malformed, setMalformed] = useState(false);

  useEffect(() => {
    if (parsePercent(text, signed) !== value) setText(percentText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <TextField
      {...rest}
      value={text}
      onChange={(next) => {
        setText(next);
        const parsed = parsePercent(next, signed);
        if (parsed === undefined) {
          setMalformed(true);
          return;
        }
        setMalformed(false);
        onChange(parsed);
      }}
      onBlur={() => {
        const parsed = parsePercent(text, signed);
        if (parsed !== undefined) setText(percentText(parsed));
        onBlur?.();
      }}
      inputMode="decimal"
      numeric
      suffix="%"
      placeholder={placeholder}
      isInvalid={isInvalid || malformed}
      errorMessage={malformed ? (!signed && /[-\u2212\u2013]/.test(text) ? "Enter a percentage of 0 or more" : signed ? "Enter a percentage like 9.5 or -5" : "Enter a percentage like 9.5") : errorMessage}
      className={cx(className)}
    />
  );
}
