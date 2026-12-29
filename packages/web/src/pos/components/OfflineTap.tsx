"use client";

import type { ReactNode } from "react";
import { useUiStore } from "../state/ui";
import { usePos } from "./PosContext";

/**
 * Offline, a tap on a greyed payment button says why. A disabled button takes no tap of its own, so its tap falls
 * through to this wrapper; `button` picks the payment button where the wrapper holds others too.
 */
export function OfflineTap({ button = "button", className, children }: { button?: string; className?: string; children: ReactNode }) {
  const { offline } = usePos();
  const notify = useUiStore((s) => s.notify);
  return (
    <div
      className={(className ? className + " " : "") + (offline ? "[&_button:disabled]:pointer-events-none" : "")}
      onClick={
        offline
          ? (e) => {
              const on = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(button)].some((b) => {
                const r = b.getBoundingClientRect();
                return b.disabled && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
              });
              if (on) notify({ text: "Offline", remedy: "Payments are paused until you are back online.", tone: "alert" });
            }
          : undefined
      }
    >
      {children}
    </div>
  );
}
