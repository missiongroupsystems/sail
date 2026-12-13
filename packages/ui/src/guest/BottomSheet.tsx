"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button as AriaButton, Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";

export type BottomSheetProps = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** A noun: the item's name, "Call staff". */
  title: ReactNode;
  description?: ReactNode;
  /** A picture across the top of the sheet, above the title (a dish's photo). It holds its own height. */
  media?: ReactNode;
  children: ReactNode;
  /** The one primary action, in a fixed footer so it is always reachable. */
  footer?: ReactNode;
  /** Tap on the scrim or Escape closes it. Turn off while a send is in flight. */
  isDismissable?: boolean;
  className?: string;
};

/**
 * A closed sheet's history entry, about to be taken off; a sheet opening at once (or React re-running the effect) keeps
 * it. `mode` is the scroll restoration the entry under it had.
 */
let leaving: { id: string; timer: ReturnType<typeof setTimeout>; mode: ScrollRestoration | null } | null = null;
const entryId = () => (window.history.state as { sailSheet?: string } | null)?.sailSheet ?? null;
const getMode = () => ("scrollRestoration" in window.history ? window.history.scrollRestoration : null);
/** Sets the current history entry's scroll restoration; each entry keeps its own. */
const setMode = (mode: ScrollRestoration | null) => {
  if (mode && "scrollRestoration" in window.history) window.history.scrollRestoration = mode;
};
/**
 * The entry under a closed sheet gets its own mode back. Not during the popstate: the browser puts the page where the
 * entry says after the popstate's listeners have run.
 */
let restoring: { mode: ScrollRestoration | null; timer: ReturnType<typeof setTimeout> } | null = null;
const flushMode = () => {
  if (!restoring) return;
  clearTimeout(restoring.timer);
  setMode(restoring.mode);
  restoring = null;
};
const restoreMode = (mode: ScrollRestoration | null) => {
  flushMode();
  restoring = { mode, timer: setTimeout(flushMode, 0) };
};

/**
 * Browser Back closes an open sheet and does nothing else (final review C-10): opening the sheet adds a history entry
 * at the same address, Back takes it off and the sheet closes; closing the sheet any other way takes its entry off too,
 * so Back afterwards goes where it went before. While the sheet is open, the entry under it does not put the page back
 * where it was when the sheet opened, since the page may have moved behind the sheet (the menu keeps the dishes in place
 * when the order bar comes or goes); once the sheet's entry is gone, that entry has its own mode again.
 */
function useBackCloses(isOpen: boolean, onOpenChange: (isOpen: boolean) => void) {
  const onChange = useRef(onOpenChange);
  onChange.current = onOpenChange;
  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;
    let id: string;
    let mode: ScrollRestoration | null;
    if (leaving && entryId() === leaving.id) {
      clearTimeout(leaving.timer);
      ({ id, mode } = leaving);
    } else {
      flushMode();
      id = Math.random().toString(36).slice(2);
      mode = getMode();
      setMode("manual");
      window.history.pushState({ ...((window.history.state ?? {}) as Record<string, unknown>), sailSheet: id }, "");
      setMode(mode);
    }
    leaving = null;
    let popped = false;
    const onPop = () => {
      if (entryId() === id) return;
      popped = true;
      restoreMode(mode);
      onChange.current(false);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (popped || entryId() !== id) return;
      leaving = {
        id,
        mode,
        timer: setTimeout(() => {
          leaving = null;
          if (entryId() !== id) return;
          window.addEventListener("popstate", () => restoreMode(mode), { once: true });
          window.history.back();
        }, 0),
      };
    };
  }, [isOpen]);
}

/**
 * The guest sheet: slides up from the bottom of the phone with a grabber,
 * 24px top corners, a title that wraps, a 44px close control, a body that
 * scrolls on its own and a footer that stays under the thumb. React Aria moves focus
 * into the dialog on open and back to the trigger on close (section 10).
 */
export function BottomSheet({ isOpen, onOpenChange, title, description, media, children, footer, isDismissable = true, className }: BottomSheetProps) {
  useBackCloses(isOpen, onOpenChange);
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={!isDismissable}
      className="fixed inset-0 z-50 flex items-end justify-center bg-(--scrim) backdrop-blur-[3px] data-[entering]:animate-fade-in data-[exiting]:animate-fade-out"
    >
      <Modal
        className={cx(
          "relative flex max-h-[92dvh] w-full max-w-[480px] flex-col rounded-t-3xl bg-surface shadow-sheet outline-none",
          media ? "overflow-hidden" : null,
          "data-[entering]:animate-sheet-up data-[exiting]:animate-sheet-down",
          className,
        )}
      >
        <AriaDialog className="flex min-h-0 flex-1 flex-col outline-none">
          {({ close }) => (
            <>
              {media ? (
                <div className="relative shrink-0">
                  {media}
                  {/* The grabber, on the picture: a band of the scrim behind it and a scrim edge keep it seen on a bright photo. */}
                  <span aria-hidden data-grabber-band className="pointer-events-none absolute inset-x-0 top-0 h-8 bg-linear-to-b from-(--scrim) to-transparent" />
                  <span aria-hidden data-grabber className="absolute top-2 left-1/2 h-[5px] w-9 -translate-x-1/2 rounded-[3px] bg-white/80 shadow-[0_0_2px_rgb(0_0_0/0.25)] ring-1 ring-(--scrim)" />
                </div>
              ) : (
                <span aria-hidden className="mt-2 h-[5px] w-9 shrink-0 self-center rounded-[3px] bg-surface-3" />
              )}
              <header className="flex items-start justify-between gap-3 py-2 pr-2 pl-5">
                <div className="flex min-w-0 flex-col gap-1 py-2">
                  <Heading slot="title" className="font-display text-[20px] leading-snug font-semibold tracking-tight text-balance text-ink wrap-anywhere">
                    {title}
                  </Heading>
                  {description ? <div className="text-[14.5px] text-ink-2">{description}</div> : null}
                </div>
                <AriaButton
                  onPress={close}
                  aria-label="Close"
                  className="press flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 outline-none transition-colors duration-[120ms] data-[hovered]:bg-surface-2 data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus"
                >
                  <Icon icon={X} size={20} />
                </AriaButton>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5 text-[15px]">{children}</div>
              {footer ? <footer className="flex shrink-0 flex-col gap-2 border-t border-rule-subtle px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</footer> : null}
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
