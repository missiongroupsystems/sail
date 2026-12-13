// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserAnchors, placeKeeper, useKeepPlace } from "./keep-place";

/**
 * The menu's block above the dishes (order bar, "isn't ready" banner) changes height: the page moves with the dishes,
 * so they stay where they are on screen, when the guest is scrolled past the block and the browser does not anchor.
 */

/** An element whose box is `top` to `top + height` on the page, read through the window's scroll as a browser does. */
function box(top: () => number, height: () => number) {
  return { getBoundingClientRect: () => ({ top: top() - window.scrollY, bottom: top() + height() - window.scrollY }) } as unknown as HTMLElement;
}

/** The brand row (70 px), the block under it, then the sticky bar (56 px) and the dishes. */
function page(scrollY: number) {
  let block = 0;
  window.scrollTo({ top: scrollY });
  const above = box(() => 0, () => 70 + block);
  const list = box(() => 70 + block + 56, () => 2000);
  const shift = vi.fn((to: number) => window.scrollTo({ top: to }));
  const { check } = placeKeeper(above, list, shift);
  /** A dish's place on screen. */
  const dish = () => list.getBoundingClientRect().top + 400;
  return { shift, dish, change: (h: number) => ((block = h), check()) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.scrollTo({ top: 0 });
});

describe("keeping the dishes in place", () => {
  it("moves the page with the dishes when the bar appears above a guest scrolled down", () => {
    document.body.style.height = "5000px";
    const p = page(900);
    const before = p.dish();
    p.change(60);
    expect(p.shift).toHaveBeenCalledWith(960, 60);
    expect(p.dish()).toBe(before);
  });

  it("and when it goes", () => {
    document.body.style.height = "5000px";
    const p = page(900);
    p.change(60);
    const before = p.dish();
    p.change(0);
    expect(p.shift).toHaveBeenLastCalledWith(900, -60);
    expect(p.dish()).toBe(before);
  });

  it("counts once a page the browser already pulled up when the bar went from under a guest at its end", () => {
    document.body.style.height = "5000px";
    const p = page(900);
    p.change(60);
    const before = p.dish();
    // The page is 60 px shorter: the browser pulls a guest at its end up by that much before the check runs.
    window.scrollTo({ top: 900 });
    p.change(0);
    expect(p.shift).toHaveBeenLastCalledWith(900, -60);
    expect(p.dish()).toBe(before);
  });

  it("leaves a guest at the top as they are: they see the bar arrive", () => {
    const p = page(0);
    p.change(60);
    expect(p.shift).not.toHaveBeenCalled();
  });

  it("does nothing when nothing above moved", () => {
    const p = page(900);
    p.change(0);
    expect(p.shift).not.toHaveBeenCalled();
  });
});

describe("browserAnchors", () => {
  it("is true where overflow-anchor is supported (Chromium), false where it is not (Safari)", () => {
    vi.stubGlobal("CSS", { supports: (prop: string, value: string) => prop === "overflow-anchor" && value === "auto" });
    expect(browserAnchors()).toBe(true);
    vi.stubGlobal("CSS", { supports: () => false });
    expect(browserAnchors()).toBe(false);
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The hook on a page with a block and a list, the browser's anchoring and its ResizeObserver faked. */
function mountHook(anchors: boolean) {
  vi.stubGlobal("CSS", { supports: () => anchors });
  const observers: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        observers.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  let block = 0;
  const shift = vi.fn();
  function Page() {
    const above = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLElement>(null);
    useKeepPlace(above, list, shift);
    return (
      <>
        <div ref={(el) => void (above.current = el && Object.assign(el, box(() => 0, () => 70 + block)))} />
        <main ref={(el) => void (list.current = el && Object.assign(el, box(() => 70 + block + 56, () => 2000)))} />
      </>
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<Page />));
  return { observers, shift, root, grow: (h: number) => ((block = h), observers.forEach((cb) => cb())) };
}

describe("useKeepPlace", () => {
  it("where the browser keeps no scroll anchor (Safari), the page follows the block's change", () => {
    document.body.style.height = "5000px";
    window.scrollTo({ top: 900 });
    const h = mountHook(false);
    expect(h.observers).toHaveLength(1);
    h.grow(60);
    expect(h.shift).toHaveBeenCalledWith(960, 60);
    act(() => h.root.unmount());
  });

  it("where the browser anchors by itself (Chromium), it does nothing, so the page is not moved twice", () => {
    const h = mountHook(true);
    expect(h.observers).toHaveLength(0);
    act(() => h.root.unmount());
  });
});
