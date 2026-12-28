"use client";

import { Delete } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "./../components/Icon";

export type PinPadProps = {
  value: string;
  onChange: (value: string) => void;
  /** Called once the pad holds `length` digits. The pad submits itself; there is no extra tap. */
  onComplete?: (pin: string) => void;
  length?: number;
  /** "PIN not recognised": shakes the dots (flashes under reduced motion). Changing the text shakes again. */
  error?: string | null;
  /** Say the error under the dots (default). Off where the screen says it once elsewhere; the dots still turn red. */
  showErrorText?: boolean;
  /** Lockout countdown from the register's rate_limited error; keys are disabled while it runs. */
  lockedForSeconds?: number | null;
  isDisabled?: boolean;
  /** Busy while the register checks the PIN. */
  isPending?: boolean;
  /** Enter on a physical keyboard; without it, Enter sends the digits typed so far to `onComplete` (digits, Backspace and Escape always work while the pad is on screen). */
  onEnter?: () => void;
  /** Filled dots take the brand's accent as text (`--brand-accent-text`, set with brandAccentStyle) instead of ink; ink in Service. */
  accent?: boolean;
  className?: string;
};

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "⌫"] as const;

/**
 * The PIN pad: keys 88 × 72, six filled dots, Clear and delete either side of 0. Used for
 * sign-in and for manager approval (4.7).
 */
export function PinPad({ value, onChange, onComplete, length = 6, error, showErrorText = true, lockedForSeconds, isDisabled, isPending, onEnter, accent, className }: PinPadProps) {
  const [shaking, setShaking] = useState(0);
  const lastError = useRef<string | null | undefined>(undefined);
  const completed = useRef<string | null>(null);

  useEffect(() => {
    if (error && error !== lastError.current) {
      setShaking((n) => n + 1);
      const t = setTimeout(() => setShaking(0), 700);
      lastError.current = error;
      return () => clearTimeout(t);
    }
    if (!error) lastError.current = null;
    return undefined;
  }, [error]);

  useEffect(() => {
    if (value.length === length && completed.current !== value) {
      completed.current = value;
      onComplete?.(value);
    }
    if (value.length < length) completed.current = null;
  }, [value, length, onComplete]);

  const locked = (lockedForSeconds ?? 0) > 0;
  const disabled = Boolean(isDisabled) || locked || Boolean(isPending);

  const press = (key: string) => {
    if (disabled) return;
    if (key === "⌫") {
      onChange(value.slice(0, -1));
      return;
    }
    if (key === "clear") {
      onChange("");
      return;
    }
    if (value.length >= length) return;
    onChange(value + key);
  };

  // A physical keyboard types on the pad too: digits, Backspace, Escape to clear and Enter (live test, A and C notes).
  // Keys typed into a text field elsewhere on the screen (the device name when pairing) stay that field's.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === "Backspace") press("⌫");
    else if (e.key === "Escape") press("clear");
    // Enter sends what is typed, even short of six digits: the register answers as for any wrong PIN (S-3).
    else if (e.key === "Enter") {
      if (onEnter) onEnter();
      else if (!disabled && value.length > 0 && value.length < length) onComplete?.(value);
    }
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  return (
    <div className={cx("flex flex-col items-center gap-6 pos-touch", className)}>
      <div className="flex h-12 flex-col items-center justify-center gap-2" aria-live="polite">
        <div
          className={cx("flex items-center gap-3", shaking > 0 && "pos-shake")}
          data-error={shaking > 0 || undefined}
          role="status"
          aria-label={`${value.length} of ${length} digits entered` /* plural-ok: a code is several digits */}
        >
          {Array.from({ length }, (_, i) => {
            const alert = shaking > 0 || Boolean(error && !showErrorText && i < value.length);
            const accented = Boolean(accent) && !alert && i < value.length;
            return (
              <span
                key={i}
                aria-hidden
                data-accent-dot={accented || undefined}
                className={cx(
                  "block size-3.5 rounded-full transition-colors duration-[80ms]",
                  alert ? "bg-status-alert" : accented ? "bg-brand-accent-text" : i < value.length ? "bg-ink" : "bg-surface-3",
                )}
              />
            );
          })}
        </div>
        <p className={cx("text-[14px] h-5 font-medium", error ? "text-status-alert" : "text-ink-2")}>
          {locked ? (error ? `${error.replace(/\s*Try again.*$/, "")} ${tryAgain(lockedForSeconds ?? 0)}` : tryAgain(lockedForSeconds ?? 0)) : error ? (showErrorText ? error : "") : isPending ? "Checking…" : ""}
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2.5" role="group" aria-label="PIN keys">
        {KEYS.map((key) => {
          const quiet = key === "⌫" || key === "clear";
          return (
            <AriaButton
              key={key}
              onPress={() => press(key)}
              isDisabled={disabled || (key === "clear" && value === "")}
              aria-label={key === "⌫" ? "Delete last digit" : key === "clear" ? "Clear" : key}
              className={cx(
                "press flex h-[72px] w-[88px] items-center justify-center rounded-sheet text-ink outline-none select-none transition-colors duration-[80ms]",
                quiet ? "text-ink-2 data-[hovered]:bg-surface-2" : "bg-surface-2",
                "data-[pressed]:scale-[0.97] data-[pressed]:bg-surface-3 data-[disabled]:text-ink-disabled",
                "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus",
              )}
            >
              {key === "⌫" ? <Icon icon={Delete} size={24} /> : key === "clear" ? <span className="text-[14.5px] font-medium">Clear</span> : <span className="font-heading text-[28px] font-medium tabular leading-none">{key}</span>}
            </AriaButton>
          );
        })}
      </div>
    </div>
  );
}

/** "Try again in 29 seconds": the lockout countdown, in words. */
function tryAgain(seconds: number): string {
  return `Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}
