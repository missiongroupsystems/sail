import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CompiledMenu, GuestSession } from "@/lib/types";
import { MenuView } from "./MenuView";

/**
 * One quiet caption under the menu's header says how prices are taxed and that allergens show only where listed, before
 * the first dish; a menu with no dishes has none.
 */

const LINE = "Allergens are shown where listed. Please tell staff about any allergy.";
const session = { table: { id: "t-1", name: "4" }, outlet: { id: "o-1", name: "Quay" }, hold_orders: false, service_requests: [] } as unknown as GuestSession;
const dish = { id: "p-1", name: "Laksa", description: null, price: 1200, sold_out: false, available_now: true, open_price: false, cap_remaining: null, modifier_groups: [], image: null, allergens: [] };
const menu = (withDish: boolean) =>
  ({
    brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, display_font: null, logo_url: null },
    outlet: { id: "o-1", name: "Quay", phone: null },
    menu: { id: "m-1", name: "All day", sections: withDish ? [{ id: "s-1", name: "Mains", sort: 0, parent_id: null, available_now: true, items: [{ product_id: "p-1", sort: 0 }] }] : [] },
    products: withDish ? { "p-1": dish } : {},
    modifier_groups: {},
  }) as unknown as CompiledMenu;

function page(withDish: boolean) {
  return renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
      <MenuView session={session} menu={menu(withDish)} canOrder basketItems={[]} orderView={null} onOpenItem={() => {}} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
    </LocaleProvider>,
  );
}

describe("the guest menu's allergen line", () => {
  it("is said once, with the price note, in the caption style, before the first dish", () => {
    const m = page(true);
    expect(m).toContain(">Laksa<");
    expect(m.split(LINE)).toHaveLength(2);
    expect(m).toContain(`text-caption text-pretty text-ink-3">Any service charge is added to your bill. ${LINE}</p>`);
    expect(m.indexOf(LINE)).toBeLessThan(m.indexOf("<main"));
  });
  it("is not said on an empty menu", () => {
    const m = page(false);
    expect(m).toContain("The menu is empty right now.");
    expect(m).not.toContain(LINE);
  });
});
