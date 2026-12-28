// @vitest-environment happy-dom
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { GuestApi } from "@/lib/api";
import type { BasketItem } from "@/lib/basket";
import type { CompiledMenu, CompiledProduct } from "@/lib/types";
import { ItemSheet } from "./ItemSheet";
import { roundLines } from "./useQuote";

/**
 * A guest flags an allergy on the dish: the allergen pills under "Tell the kitchen about an allergy", none chosen; a tap on each, then Add, and
 * the basket item carries the codes, which go with the round. A basket item without any sends none.
 */

const product = { id: "p-1", name: "Kaya toast", description: null, price: 450, prices_by_order_type: {}, tags: [], allergens: [], open_price: false, modifier_groups: [], available_now: true, unavailable_reason: null, sold_out: false, sold_out_until: null, cap_remaining: null } as unknown as CompiledProduct;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let unmount: (() => void) | null = null;
afterEach(() => {
  act(() => unmount?.());
  unmount = null;
  document.body.innerHTML = "";
});

function open(editing: BasketItem | null = null) {
  const added: Omit<BasketItem, "key">[] = [];
  const menu = { products: { [product.id]: product }, modifier_groups: {} } as unknown as CompiledMenu;
  const api = { POST: async () => ({ data: null, error: { code: "x" } }) } as unknown as GuestApi;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
          <ItemSheet isOpen onOpenChange={() => {}} menu={menu} product={product} editing={editing} onAdd={(i) => added.push(i)} onUpdate={(_, i) => added.push(i)} api={api} sessionId="s-1" />
        </LocaleProvider>
      </QueryClientProvider>,
    ),
  );
  const group = document.querySelector<HTMLElement>('[role="dialog"] [role="toolbar"]')!;
  const pill = (name: string) => [...group.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name)!;
  const pressed = () => [...group.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')].map((b) => b.textContent);
  const add = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => /^(Add|Update)/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))!;
  return { group, pill, pressed, add, added };
}

const click = (el: HTMLElement) =>
  act(() => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
    el.click();
  });

describe("the item sheet's Allergy pills", () => {
  it("offers every allergen under the allergy row, none chosen", () => {
    const s = open();
    expect(document.getElementById(s.group.getAttribute("aria-labelledby")!)?.textContent).toBe("Tell the kitchen about an allergy");
    expect(s.group.querySelectorAll("button")).toHaveLength(14);
    expect(s.pressed()).toEqual([]);
  });

  it("a tap on each and Add puts them on the basket item, in the list's order", () => {
    const s = open();
    click(s.pill("Milk"));
    click(s.pill("Peanuts"));
    expect(s.pressed()).toEqual(["Peanuts", "Milk"]);
    click(s.add());
    expect(s.added[0]?.allergy_flags).toEqual(["peanuts", "milk"]);
  });

  it("an item being changed opens with its flags chosen", () => {
    const s = open({ key: "k", product_id: product.id, name: product.name, unit_price: 450, quantity: 1, modifiers: [], notes: null, allergy_flags: ["sesame"] });
    expect(s.pressed()).toEqual(["Sesame"]);
  });
});

describe("the round's lines", () => {
  it("carry an item's flags, and none for an item without", () => {
    const [flagged, plain] = roundLines([
      { key: "a", product_id: "p", quantity: 1, modifiers: [], notes: null, allergy_flags: ["peanuts"] },
      { key: "b", product_id: "p", quantity: 1, modifiers: [], notes: null },
    ]);
    expect(flagged?.allergy_flags).toEqual(["peanuts"]);
    expect(plain).not.toHaveProperty("allergy_flags");
  });
});

describe("a basket kept from before flags existed", () => {
  it("loads, opens with no pill chosen, and sends no flags", async () => {
    const { createBasketStore } = await import("@/lib/basket");
    const old = { key: "k-old", product_id: product.id, name: product.name, unit_price: 450, quantity: 2, modifiers: [], notes: "No sugar" };
    sessionStorage.setItem("sail.guest.basket.t-old", JSON.stringify({ state: { items: [old], guestName: "Ana", pending: null, lastRoundId: null }, version: 1 }));
    const store = createBasketStore("t-old");
    await store.persist.rehydrate();
    const items = store.getState().items;
    expect(items).toEqual([old]);
    expect(open(items[0]!).pressed()).toEqual([]);
    expect(roundLines(items)[0]).not.toHaveProperty("allergy_flags");
  });
});
