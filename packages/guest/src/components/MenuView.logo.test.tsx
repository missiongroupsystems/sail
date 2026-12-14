import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CompiledMenu, GuestSession } from "@/lib/types";
import { MenuView } from "./MenuView";

/** The guest app's header sets the brand's logo before its name; a brand without one is its name alone, as before. */

const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
const session = { table: { id: "t-1", name: "4" }, outlet: { id: "o-1", name: "Quay" }, hold_orders: false, service_requests: [] } as unknown as GuestSession;
const menu = (logo_url: string | null) =>
  ({
    brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, background_color: null, display_font: null, logo_url },
    outlet: { id: "o-1", name: "Quay", phone: null },
    menu: { id: "m-1", name: "All day", sections: [] },
    products: {},
    modifier_groups: {},
  }) as unknown as CompiledMenu;

function header(logo_url: string | null) {
  const html = renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
      <MenuView session={session} menu={menu(logo_url)} canOrder basketItems={[]} orderView={null} onOpenItem={() => {}} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
    </LocaleProvider>,
  );
  return /<header[^>]*>([\s\S]*?)<\/header>/.exec(html)![1]!;
}

describe("the guest header", () => {
  it("shows the brand's logo beside its name", () => {
    const h = header(LOGO);
    expect(h).toMatch(new RegExp(`<img src="${LOGO.replace(/[+/]/g, "\\$&")}" alt="" width="44" height="44" data-brand-logo=""[^>]*><div class="min-w-0"><h1`));
    expect(h).toContain(">Juniper Kitchen</h1>");
  });
  it("without a logo, the name stands alone with no empty slot", () => {
    const h = header(null);
    expect(h).not.toContain("<img");
    expect(h).toMatch(/<div class="flex min-w-0 items-center gap-3"><div class="min-w-0"><h1/);
  });
});
