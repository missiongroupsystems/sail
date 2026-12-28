import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CompiledMenu, GuestSession } from "@/lib/types";
import { MenuView } from "./MenuView";

/** A closed section says why once, under its heading; its dishes add no reason of their own, and a screen reader still hears it on each. */

const session = { table: { id: "t-1", name: "4" }, outlet: { id: "o-1", name: "Quay" }, hold_orders: false, service_requests: [] } as unknown as GuestSession;
const dish = (id: string, name: string, reason: string | null) => ({ id, name, description: null, price: 900, sold_out: false, available_now: reason === null, unavailable_reason: reason, open_price: false, cap_remaining: null, modifier_groups: [], image: null, allergens: [] });
const menu = {
  brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, display_font: null, logo_url: null },
  outlet: { id: "o-1", name: "Quay", phone: null },
  menu: { id: "m-1", name: "All day", sections: [{ id: "s-1", name: "Breakfast", sort: 0, parent_id: null, available_now: false, items: [{ product_id: "p-1", sort: 0 }, { product_id: "p-2", sort: 1 }, { product_id: "p-3", sort: 2 }] }] },
  products: { "p-1": dish("p-1", "Kaya toast", null), "p-2": dish("p-2", "Soft eggs", "Not available at this time"), "p-3": dish("p-3", "Roti", "Not available at this outlet or channel") },
  modifier_groups: {},
} as unknown as CompiledMenu;

const page = () =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
      <MenuView session={session} menu={menu} canOrder basketItems={[]} orderView={null} onOpenItem={() => {}} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
    </LocaleProvider>,
  );

describe("a closed section on the guest menu", () => {
  // The visible text only: the sr-only line each dish carries for screen readers is left out.
  const visible = (m: string) => m.replace(/<span class="sr-only">[^<]*<\/span>/g, "");

  it("says it is not available right now once, under the heading", () => {
    const m = visible(page());
    expect(m.split("Not available right now")).toHaveLength(2);
    expect(m.indexOf("Not available right now")).toBeLessThan(m.indexOf("Kaya toast"));
  });
  it("shows no dish its own reason, and never the register's staff words", () => {
    const m = page();
    expect(m).not.toContain("Not available at this time");
    expect(m).not.toContain("outlet or channel");
  });
  it("still tells a screen reader on each dish that it is not available", () => {
    expect(page().split('<span class="sr-only">Not available right now</span>')).toHaveLength(4);
  });
});
