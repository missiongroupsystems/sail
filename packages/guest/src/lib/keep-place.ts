import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Whether the browser keeps the reader's place by itself when content above it changes height (scroll anchoring:
 * Chromium, Firefox). Browsers without it (Safari up to 18) leave the content to move.
 */
export function browserAnchors(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");
}

/**
 * Checks, each time `check` runs, whether `list` moved on the page because `above` changed height, and calls `shift` with
 * where to scroll so it stays where it was on screen, when the reader had scrolled past `above` (it is out of view, so
 * the reader would only see the list jump). A reader who can still see `above` sees it change and is left as they are.
 * `scrolled` keeps the reader's place from the page's scroll events. A scroll event the change itself caused (the page
 * clamped at its end when the change shortened it under a reader there) can arrive before `check`; it is not the
 * reader's place and is ignored, so `check` works from the reader's last real place. Only at the page's end: elsewhere
 * a scroll event before `check` is the reader's own, though the list has moved.
 */
export function placeKeeper(above: HTMLElement, list: HTMLElement, shift: (to: number, by: number) => void) {
  const marks = () => {
    const y = window.scrollY;
    return { aboveEnd: above.getBoundingClientRect().bottom + y, listTop: list.getBoundingClientRect().top + y };
  };
  let last = marks();
  let from = window.scrollY;
  return {
    scrolled: () => {
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      if (atEnd && Math.abs(marks().listTop - last.listTop) >= 0.5) return;
      from = window.scrollY;
    },
    check: () => {
      const now = marks();
      const by = now.listTop - last.listTop;
      const past = from >= last.aboveEnd;
      last = now;
      if (Math.abs(by) < 0.5 || !past) return;
      from += by;
      shift(from, by);
    },
  };
}

/**
 * Keeps the list where it is on screen when the block above it appears, goes or changes height while the reader is
 * scrolled past it, in the same frame (a ResizeObserver runs after layout, before paint). Only where the browser does
 * not anchor by itself, so Chromium is not moved twice.
 */
export function useKeepPlace(above: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, shift: (to: number, by: number) => void) {
  const shiftRef = useRef(shift);
  useLayoutEffect(() => {
    shiftRef.current = shift;
  });
  useLayoutEffect(() => {
    const a = above.current;
    const l = list.current;
    if (!a || !l || browserAnchors() || typeof ResizeObserver === "undefined") return;
    const keeper = placeKeeper(a, l, (to, by) => shiftRef.current(to, by));
    const ro = new ResizeObserver(keeper.check);
    ro.observe(a);
    window.addEventListener("scroll", keeper.scrolled, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", keeper.scrolled);
    };
  }, [above, list]);
}
