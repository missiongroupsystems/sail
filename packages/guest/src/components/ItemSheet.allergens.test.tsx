// @vitest-environment happy-dom
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { GuestApi } from "@/lib/api";
import type { CompiledMenu, CompiledProduct } from "@/lib/types";
import { ItemSheet } from "./ItemSheet";

/** The item sheet names a dish's allergens in one line under its description, and says nothing for a dish with none. */

const product = (over: Partial<CompiledProduct>) => ({ id: "p-1", name: "Kaya toast", description: "Toasted with butter", price: 450, prices_by_order_type: {}, tags: [], allergens: [], open_price: false, modifier_groups: [], available_now: true, unavailable_reason: null, sold_out: false, sold_out_until: null, cap_remaining: null, ...over }) as CompiledProduct;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let unmount: (() => void) | null = null;
afterEach(() => {
  act(() => unmount?.());
  unmount = null;
});

/** The open sheet's text: it renders into a portal, so it is read from the page once mounted. */
function sheet(p: CompiledProduct) {
  const menu = { products: { [p.id]: p }, modifier_groups: {} } as unknown as CompiledMenu;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
          <ItemSheet isOpen onOpenChange={() => {}} menu={menu} product={p} editing={null} onAdd={() => {}} onUpdate={() => {}} api={{} as GuestApi} sessionId="s-1" />
        </LocaleProvider>
      </QueryClientProvider>,
    ),
  );
  return document.querySelector('[role="dialog"]')?.textContent ?? "";
}

describe("the item sheet's allergens", () => {
  it("lists them under the description", () => {
    const text = sheet(product({ allergens: ["milk", "gluten"] }));
    expect(text).toContain("Toasted with butter");
    expect(text).toContain("Contains: Gluten, Milk");
    expect(text.indexOf("Contains:")).toBeGreaterThan(text.indexOf("Toasted with butter"));
  });
  it("shows them for a dish with no description", () => {
    expect(sheet(product({ description: null, allergens: ["eggs"] }))).toContain("Contains: Eggs");
  });
  it("says nothing for a dish with none", () => {
    const text = sheet(product({}));
    expect(text).toContain("Toasted with butter");
    expect(text).not.toContain("Contains");
  });
});
