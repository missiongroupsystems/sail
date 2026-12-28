// @vitest-environment happy-dom
import { LocaleProvider } from "@sail/ui";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { CompiledMenu, GuestSession } from "@/lib/types";
import { MenuView } from "./MenuView";

/** A dish listed in a closed section and an open one is found by search as the open one lists it: addable, unless sold out. */

const session = { table: { id: "t-1", name: "4" }, outlet: { id: "o-1", name: "Quay" }, hold_orders: false, service_requests: [] } as unknown as GuestSession;
const menuWith = (closedFirst: boolean, soldOut = false) => {
  const closed = { id: "s-breakfast", name: "Breakfast", sort: 0, parent_id: null, available_now: false, items: [{ product_id: "p-1", sort: 0 }] };
  const open = { id: "s-snacks", name: "Snacks", sort: 1, parent_id: null, available_now: true, items: [{ product_id: "p-1", sort: 0 }] };
  return {
    brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, display_font: null, logo_url: null },
    outlet: { id: "o-1", name: "Quay", phone: null },
    menu: { id: "m-1", name: "All day", sections: closedFirst ? [closed, open] : [open, closed] },
    products: { "p-1": { id: "p-1", name: "Kaya toast", description: null, price: 450, prices_by_order_type: {}, sold_out: soldOut, sold_out_until: null, available_now: true, unavailable_reason: null, open_price: false, cap_remaining: null, modifier_groups: [], image: null, allergens: [], tags: [] } },
    modifier_groups: {},
  } as unknown as CompiledMenu;
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let unmount: (() => void) | null = null;
afterEach(() => {
  act(() => unmount?.());
  unmount = null;
  document.body.innerHTML = "";
});

function search(menu: CompiledMenu, typed: string) {
  const opened: string[] = [];
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
        <MenuView session={session} menu={menu} canOrder basketItems={[]} orderView={null} onOpenItem={(id) => opened.push(id)} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
      </LocaleProvider>,
    ),
  );
  act(() => (document.querySelector('button[aria-label="Search the menu"]') as HTMLButtonElement).click());
  const input = document.querySelector("input") as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, typed);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const results = document.querySelector('section[aria-label="Search results"]') as HTMLElement;
  return { results, opened };
}

describe("search on the guest menu", () => {
  for (const closedFirst of [true, false])
    it(`offers a dish in a closed and an open section to add (${closedFirst ? "closed" : "open"} section first)`, () => {
      const { results, opened } = search(menuWith(closedFirst), "kaya");
      expect(results.textContent).not.toContain("Not available right now");
      const row = results.querySelector("button") as HTMLButtonElement;
      expect(row.getAttribute("aria-label")).toMatch(/^Kaya toast, /);
      act(() => row.click());
      expect(opened).toEqual(["p-1"]);
    });
  it("keeps a sold-out dish sold out, wherever it is listed", () => {
    const { results } = search(menuWith(false, true), "kaya");
    expect(results.textContent).toContain("Sold out");
    expect(results.querySelector("button")).toBeNull();
  });
});
