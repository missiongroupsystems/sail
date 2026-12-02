import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScopePicker, type ScopeOption } from "./ScopePicker";

/** The trigger's visible text and its accessible name, from the server render. */
function trigger(brands: ScopeOption[], outlets: ScopeOption[], value: { brandId: string | null; outletId: string | null }, shownOutletId?: string) {
  const html = renderToStaticMarkup(<ScopePicker merchantName="Twin Group" brands={brands} outlets={outlets} value={value} shownOutletId={shownOutletId} onChange={() => {}} />);
  const name = /aria-label="([^"]+)"/.exec(html)![1]!.replaceAll("&#x27;", "'");
  // The visible text: the trigger's own text, not the hidden copy it measures "Brand · Outlet" with.
  const text = /<span class="[^"]*truncate[^"]*">([^<]*)/.exec(html)![1]!;
  // The quiet second line, only on a page that shows one outlet while the scope covers all of them.
  const note = /<span data-shown-note="" class="[^"]*">([^<]*)/.exec(html)?.[1];
  return note === undefined ? { name, text } : { name, text, note };
}

const harbour = { id: "a", name: "Harbour Noodles" };
const quay = { id: "b", name: "Quay Coffee" };
const pier = { id: "a1", name: "Harbour Noodles · Pier", brandId: "a" };
const market = { id: "a2", name: "Harbour Noodles · Market", brandId: "a" };
const dock = { id: "b1", name: "Quay Coffee · Dock", brandId: "b" };

describe("ScopePicker trigger", () => {
  it("one brand with one outlet: just the brand", () => {
    expect(trigger([harbour], [pier], { brandId: "a", outletId: null })).toEqual({ text: "Harbour Noodles", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets" });
    expect(trigger([harbour], [pier], { brandId: "a", outletId: "a1" })).toEqual({ text: "Harbour Noodles", name: "Scope: Twin Group ▸ Harbour Noodles ▸ Harbour Noodles · Pier" });
  });
  it("one brand with several outlets: the outlet part", () => {
    expect(trigger([harbour, { id: "x", name: "Old", archived: true }], [pier, market], { brandId: "a", outletId: null }).text).toBe("All outlets");
    expect(trigger([harbour], [pier, market], { brandId: "a", outletId: "a2" })).toEqual({ text: "Market", name: "Scope: Twin Group ▸ Harbour Noodles ▸ Harbour Noodles · Market" });
  });
  it("several brands: the brand, and the outlet's own name once one is chosen", () => {
    expect(trigger([harbour, quay], [pier, market, dock], { brandId: "b", outletId: "b1" })).toEqual({ text: "Quay Coffee · Dock", name: "Scope: Twin Group ▸ Quay Coffee ▸ Quay Coffee · Dock" });
    expect(trigger([harbour, quay], [pier, market, dock], { brandId: "a", outletId: null })).toEqual({ text: "Harbour Noodles", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets" });
  });
  it("all outlets in scope on a page that shows one: names the scope, and the outlet the page shows on a second line", () => {
    expect(trigger([harbour, quay], [pier, market, dock], { brandId: "a", outletId: null }, "a2")).toEqual({ text: "Harbour Noodles", note: "showing Market on this page", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets, showing Harbour Noodles · Market on this page" });
    expect(trigger([harbour], [pier, market], { brandId: "a", outletId: null }, "a1")).toEqual({ text: "All outlets", note: "showing Pier on this page", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets, showing Harbour Noodles · Pier on this page" });
    // With one outlet, all of them is that one: there is nothing to explain.
    expect(trigger([harbour], [pier], { brandId: "a", outletId: null }, "a1")).toEqual({ text: "Harbour Noodles", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets" });
    // A chosen outlet wins, and a shown outlet of another brand is not the scope's.
    expect(trigger([harbour], [pier, market], { brandId: "a", outletId: "a2" }, "a1")).toEqual({ text: "Market", name: "Scope: Twin Group ▸ Harbour Noodles ▸ Harbour Noodles · Market" });
    expect(trigger([harbour, quay], [pier, market, dock], { brandId: "a", outletId: null }, "b1")).toEqual({ text: "Harbour Noodles", name: "Scope: Twin Group ▸ Harbour Noodles ▸ All outlets" });
  });
});
