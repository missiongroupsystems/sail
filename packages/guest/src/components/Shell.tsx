"use client";

import { Icon } from "@sail/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";

/**
 * A page header: a 44px back control, the page's heading (which takes focus when the screen changes) with one
 * line under it, and an optional control at the right. Sticky, opaque on the page background, with a hairline under it.
 */
export function PageHeader({ title, subtitle, onBack, backLabel, right }: { title: string; subtitle?: ReactNode; onBack: () => void; backLabel: string; right?: ReactNode }) {
  return (
    <header className="sticky top-0 z-20 border-b border-rule-subtle bg-surface">
      <div className="flex min-h-14 items-center gap-1 px-2 pt-[env(safe-area-inset-top)]">
        <AriaButton
          onPress={onBack}
          aria-label={backLabel}
          className="press flex size-11 shrink-0 items-center justify-center rounded-full text-ink outline-none transition-colors duration-[120ms] data-[hovered]:bg-surface-2 data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-focus"
        >
          <Icon icon={ChevronLeft} size={24} />
        </AriaButton>
        <div className="min-w-0 flex-1 py-2">
          <h1 tabIndex={-1} className="truncate font-display text-[18px] leading-tight font-semibold tracking-tight text-ink outline-none">
            {title}
          </h1>
          {subtitle ? <p className="truncate text-[13px] text-ink-3">{subtitle}</p> : null}
        </div>
        {right ? <div className="shrink-0 pr-2">{right}</div> : null}
      </div>
    </header>
  );
}

/** Whether the phone has a connection, as the browser knows it. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/**
 * The bottom bar that keeps a screen's actions under the thumb, clear of the home bar, in the column's width. Offline,
 * it says so above them, before a send has to fail to tell the guest (final review C Low); `keeps` when the screen has
 * items not sent yet, which stay on the phone.
 */
export function Dock({ children, keeps = false, onHeight }: { children: ReactNode; keeps?: boolean; onHeight?: (height: number) => void }) {
  const online = useOnline();
  // Its height as it is now (the offline line, a wait line, a wrapped caption), for a page to keep its end clear of it.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !onHeight) return;
    const ro = new ResizeObserver(() => onHeight(el.getBoundingClientRect().height));
    ro.observe(el);
    onHeight(el.getBoundingClientRect().height);
    // Gone from the page: nothing left to keep clear of.
    return () => {
      ro.disconnect();
      onHeight(0);
    };
  }, [onHeight]);
  return (
    <div ref={ref} className="fixed inset-x-0 bottom-0 z-30">
      <div className="mx-auto w-full max-w-[480px] border-t border-rule-subtle bg-surface px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
        {online ? null : (
          <p role="status" className="pb-2.5 text-center text-[13.5px] leading-snug text-ink-2">
            {keeps ? "No connection. Your items are kept." : "No connection."}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}

/** A titled block of a page: "Earlier from this phone", "Your name". */
export function Section({ title, hint, children, className, label }: { title: string; hint?: ReactNode; children: ReactNode; className?: string; label?: string }) {
  return (
    <section aria-label={label} className={`flex flex-col gap-3 ${className ?? ""}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-[16px] font-semibold tracking-tight text-ink">{title}</h2>
        {hint ? <span className="text-[13px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}
