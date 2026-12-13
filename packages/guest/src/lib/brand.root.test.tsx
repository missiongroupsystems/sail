// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brandStyle, useBrandRoot } from "./brand";
import type { Brand } from "./types";

/** GuestApp's brand effect: the brand's tokens, theme and browser-bar colour on the root element, and all undone after. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type B = Pick<Brand, "id" | "accent_color" | "background_color" | "display_font"> | null;
const root = document.documentElement;
const themeColor = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content;
let render: (brand: B) => void;
let unmount: () => void;

function Probe({ brand }: { brand: B }) {
  useBrandRoot(brand);
  return null;
}

beforeEach(() => {
  // As the layout's viewport renders it.
  document.head.innerHTML = '<meta name="theme-color" content="#ffffff">';
  const host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  render = (brand) => act(() => r.render(<Probe brand={brand} />));
  unmount = () => act(() => r.unmount());
});
afterEach(() => unmount());

const DARK: B = { id: "b-1", accent_color: "#B4235E", background_color: "#14213D", display_font: null };

describe("the guest app's brand on the root element", () => {
  it("a dark background sets data-brand, the Service theme, every token and the browser bar's colour", () => {
    render(DARK);
    expect(root.dataset.brand).toBe("b-1");
    expect(root.dataset.theme).toBe("service");
    for (const [k, v] of Object.entries(brandStyle(DARK) as Record<string, string>)) expect(root.style.getPropertyValue(k), k).toBe(v);
    expect(root.style.getPropertyValue("--bg")).toBe("#14213d");
    expect(themeColor()).toBe("#14213d");
  });

  it("a light background keeps Day (no data-theme) and still colours the browser bar", () => {
    render({ ...DARK, background_color: "#F6F1E7" });
    expect(root.dataset.theme).toBeUndefined();
    expect(themeColor()).toBe("#f6f1e7");
  });

  it("removes data-brand, data-theme, the inline tokens and restores the white browser bar when the background is cleared", () => {
    render(DARK);
    render({ ...DARK, background_color: null });
    expect(root.dataset.brand).toBe("b-1");
    expect(root.dataset.theme).toBeUndefined();
    expect(root.style.getPropertyValue("--bg")).toBe("");
    expect(root.style.getPropertyValue("--ink")).toBe("");
    expect(root.style.getPropertyValue("--brand-accent")).toBe("#B4235E");
    expect(themeColor()).toBe("#ffffff");
    render(null);
    expect(root.dataset.brand).toBeUndefined();
    expect(root.getAttribute("style") ?? "").toBe("");
    expect(themeColor()).toBe("#ffffff");
  });

  it("switching straight from one coloured brand to another gives the bar the new page colour, and the white back after", () => {
    render(DARK);
    render({ ...DARK, id: "b-2", background_color: "#F6F1E7" });
    expect(root.dataset.brand).toBe("b-2");
    expect(root.dataset.theme).toBeUndefined();
    expect(themeColor()).toBe("#f6f1e7");
    render(DARK);
    expect(themeColor()).toBe("#14213d");
    render(null);
    expect(themeColor()).toBe("#ffffff");
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });

  it("on a page with no theme-color meta makes one for the page colour and removes it after", () => {
    document.head.innerHTML = "";
    render(DARK);
    expect(themeColor()).toBe("#14213d");
    render({ ...DARK, background_color: "#F6F1E7" });
    expect(themeColor()).toBe("#f6f1e7");
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    render(null);
    expect(document.querySelector('meta[name="theme-color"]')).toBeNull();
  });

  it("gives the white back to the meta the page has when the bar is undone, not one it held from before", () => {
    render(DARK);
    // The head is rendered again while the brand is up: a new meta element, still in the page colour.
    const set = document.querySelector('meta[name="theme-color"]')!;
    set.replaceWith(set.cloneNode());
    render(null);
    expect(themeColor()).toBe("#ffffff");
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });

  it("a background the page cannot keep its hierarchy on is not applied: white page, white bar", () => {
    render({ ...DARK, background_color: "#777777" });
    expect(root.dataset.theme).toBeUndefined();
    expect(root.style.getPropertyValue("--bg")).toBe("");
    expect(themeColor()).toBe("#ffffff");
  });
});
