// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PHOTO_RETRY_MS } from "../lib/use-photo-load";
import { ProductPhoto } from "./ProductPhoto";

/** A list that holds a photo slot: a product without a photo, or whose photo fails, shows the same quiet placeholder. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let unmount: (() => void) | null = null;
afterEach(() => {
  act(() => unmount?.());
  unmount = null;
  vi.useRealTimers();
});

const SLOT = "size-9 rounded-[8px]";
function list(rows: { name: string; src: string | null }[]): HTMLElement {
  const el = document.body.appendChild(document.createElement("ul"));
  const root = createRoot(el);
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <>
        {rows.map((r) => (
          <li key={r.name} data-name={r.name}>
            <ProductPhoto src={r.src} size={36} className={SLOT} />
            {r.name}
          </li>
        ))}
      </>,
    ),
  );
  return el;
}
const row = (el: HTMLElement, name: string) => el.querySelector<HTMLElement>(`[data-name="${name}"]`)!;

describe("ProductPhoto", () => {
  it("in a list with mixed rows, the row without a photo has a decorative placeholder of the same size and corners", () => {
    const el = list([
      { name: "Laksa", src: "/photos/laksa.jpg" },
      { name: "Plain rice", src: null },
    ]);
    const img = row(el, "Laksa").querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/photos/laksa.jpg");
    expect(row(el, "Laksa").querySelector("[data-photo-placeholder]")).toBeNull();
    const placeholder = row(el, "Plain rice").querySelector<HTMLElement>("[data-photo-placeholder]")!;
    expect(row(el, "Plain rice").querySelector("img")).toBeNull();
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder.textContent).toBe("");
    expect(placeholder.className).toContain(SLOT);
    expect(img.className).toContain(SLOT);
    expect(placeholder.className).toContain("bg-surface-2");
    expect(placeholder.className).toContain("text-ink-3");
    expect(placeholder.querySelector("svg")).not.toBeNull();
  });

  it("a photo that fails to load, asked for twice, falls back to the same placeholder", () => {
    vi.useFakeTimers();
    const el = list([
      { name: "Laksa", src: "/photos/gone.jpg" },
      { name: "Plain rice", src: null },
    ]);
    const first = row(el, "Laksa").querySelector("img")!;
    act(() => void first.dispatchEvent(new Event("error")));
    expect(row(el, "Laksa").querySelector("img"), "kept while it waits to be asked for again").toBe(first);
    act(() => void vi.advanceTimersByTime(PHOTO_RETRY_MS));
    act(() => void row(el, "Laksa").querySelector("img")!.dispatchEvent(new Event("error")));
    expect(row(el, "Laksa").querySelector("img")).toBeNull();
    expect(row(el, "Laksa").querySelector("[data-photo-placeholder]")!.outerHTML).toBe(row(el, "Plain rice").querySelector("[data-photo-placeholder]")!.outerHTML);
  });
});
