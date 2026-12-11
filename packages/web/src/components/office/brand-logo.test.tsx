import { button, mount, options, press, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, ChannelLink, Outlet, Product, ProductPage, Station } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { BrandChoice } from "@/components/backoffice/OutletChoice";
import { CellWithLogo, WithLogo } from "./parts";
import { ProductsView } from "@/app/(backoffice)/menu/products/ProductsView";
import { ProductSheet } from "@/app/(backoffice)/menu/products/ProductSheet";
import { RuleSheet } from "@/app/(backoffice)/pricing/rules/RuleSheet";
import { SimulatorView } from "@/app/(backoffice)/pricing/simulator/SimulatorView";
import { ChannelsView } from "@/app/(backoffice)/settings/channels/ChannelsView";
import { StationsView } from "@/app/(backoffice)/settings/stations/StationsView";
import { TeamView } from "@/app/(backoffice)/team/TeamView";

/**
 * A brand's logo beside its name across the back office: in a table cell it comes only once the page runs in the
 * browser (a logo can be a large data address, repeated per row in the server's HTML), in a slot held from the first
 * paint; a logo that fails to load leaves the name alone; a long name truncates beside it. Then one check per place
 * that shows it, so removing the logo from any of them fails here.
 */

const LOGO = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC", business_registration_label: "Company no.", tax_registration_label: "Tax no.", business_day_cutoff: "04:00" };
const brand = (id: string, name: string, logo_url: string | null) => ({ id, name, accent_color: null, display_font: null, logo_url, legacy_id: null, archived: false }) as unknown as Brand;
const brands = [brand("b-1", "Juniper Kitchen", LOGO), brand("b-2", "Pebble Coffee", null)];
const outlet = { id: "o-1", brand_id: "b-1", name: "Juniper Kitchen · Quay", archived: false, hours: {} } as unknown as Outlet;
const scope = { brandId: "b-1", outletId: null };
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

const product = { id: "p-1", name: "Kaya toast", brand_id: "b-1", sku: null, price: 500, archived: false, tags: [], prices_by_order_type: {}, category_id: null, kind: "product" } as unknown as Product;
const station = { id: "s-1", outlet_id: "o-1", brand_id: "b-1", name: "Pass screen", kind: "display", archived: false, paired: false, device_label: null, pay_before_firing: false, seats_enabled: true, home: "floor", display_destination_ids: [] } as unknown as Station;
const link = { id: "l-1", outlet_id: "o-1", brand_id: "b-1", channel: "pos", external_store_id: "store-1", menu_id: null, enabled: true, archived: false } as unknown as ChannelLink;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(String(input), init);
  const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  if (path === "/prefs") return json({});
  if (path === "/v1/products") return json({ data: [product], total: 1, next_cursor: null });
  if (path === "/v1/outlets/o-1/stations") return json({ data: [station], next_cursor: null });
  if (path === "/v1/channel-links") return json({ data: [link], next_cursor: null });
  if (path === "/v1/merchant") return json({ data: { settings: { ...settings, course_names: [] } } });
  return json({ data: [], next_cursor: null });
}) as typeof fetch;

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope, brands } as unknown as Session;
  return (
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>{ui}</LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>
  );
}

const logosIn = (el: ParentNode | null | undefined) => [...(el?.querySelectorAll<HTMLImageElement>("img[data-brand-logo]") ?? [])].map((i) => i.getAttribute("src"));
const row = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(text));
/** The checkbox labelled with a brand's name, in an open sheet. */
const checkbox = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="dialog"] label')].find((l) => l.textContent?.trim() === name);

test("a table cell: the server's HTML holds the logo's slot but no logo; mounted, the logo shows in that slot", async () => {
  const cell = <CellWithLogo logo={LOGO}>Juniper Kitchen</CellWithLogo>;
  const html = renderToString(cell);
  assert.ok(!html.includes("data:image"), html);
  assert.ok(!html.includes("<img"), html);
  assert.ok(html.includes("data-logo-slot"), "the slot is held from the first paint");
  assert.ok(html.includes("Juniper Kitchen"));
  const view = await mount(cell);
  assert.deepEqual(logosIn(view.container), [LOGO]);
  assert.equal(view.container.querySelector("[data-logo-slot]"), null);
  await view.unmount();
});

test("a logo that fails to load: the name alone, as for a brand without a logo", async () => {
  const plain = await mount(<WithLogo logo={null}>Juniper Kitchen</WithLogo>);
  const alone = plain.container.innerHTML;
  await plain.unmount();
  // A logo that decodes, so it is on the page when its error event fires (an address the test DOM does not load reads
  // as already failed when it mounts).
  const view = await mount(<WithLogo logo={LOGO}>Juniper Kitchen</WithLogo>);
  await act(async () => {
    view.container.querySelector("img")!.dispatchEvent(new Event("error"));
  });
  assert.equal(view.container.innerHTML, alone);
  await view.unmount();
});

test("beside a logo, a long name stays on one line and carries its full name as a title", async () => {
  const long = "Juniper Kitchen and Bakery of the Old Harbour Quay";
  const view = await mount(<WithLogo logo={LOGO}>{long}</WithLogo>);
  const name = [...view.container.querySelectorAll<HTMLElement>("span")].find((s) => s.textContent === long && !s.querySelector("img"))!;
  assert.equal(name.getAttribute("title"), long);
  await view.unmount();
});

test("in a table cell, a long name truncates on one line with or without a logo, held to a fixed width", async () => {
  const long = "Pebble Coffee Roasters and Bakehouse of the Old Harbour Quay";
  for (const logo of [null, LOGO]) {
    const view = await mount(<CellWithLogo logo={logo}>{long}</CellWithLogo>);
    const name = [...view.container.querySelectorAll<HTMLElement>("span[title]")].find((s) => s.textContent === long);
    assert.ok(name, `a name with its title (logo: ${logo ? "yes" : "no"})`);
    assert.equal(name.getAttribute("title"), long);
    // The test DOM has no stylesheet to compute from: the real truncation is checked in a browser (brand-scope.spec.ts).
    assert.ok(name.classList.contains("truncate"));
    assert.ok(name.classList.contains("max-w-60"));
    await view.unmount();
  }
});

/** Each place a brand's logo shows: render it, reach the brand, return the element that should hold the logo. */
const places: Array<[string, ReactNode, () => Promise<ParentNode | null | undefined>]> = [
  ["Products: the brand column", <ProductsView key="p" initialPage={{ data: [product], total: 1, next_cursor: null } as unknown as ProductPage} categories={[]} brands={brands} scope={scope} />, async () => row("Kaya toast")],
  ["Stations: the brand column", <StationsView key="s" outlets={[outlet]} brands={brands} scope={scope} initialOutletId="o-1" initialStations={[station]} />, async () => row("Pass screen")],
  ["Channels: the brand column", <ChannelsView key="c" initialLinks={[link]} outlets={[outlet]} brands={brands} menus={[]} scope={scope} />, async () => row("Quay")],
  [
    "Product sheet: the brand select's list",
    <ProductSheet key="ps" state={{ mode: "create" }} onClose={() => {}} categories={[]} brands={brands} />,
    async () => {
      const trigger = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => ["Shared by all brands", "Juniper Kitchen", "Pebble Coffee"].includes(b.textContent?.trim() ?? ""))!;
      await press(trigger);
      return options().find((o) => o.textContent?.trim() === "Juniper Kitchen");
    },
  ],
  ["Menus: the brand choice, closed on the chosen brand", <BrandChoice key="m" brands={brands} scope={{ brandId: null, outletId: null }} brandId="b-1" onChange={() => {}} />, async () => document.querySelector("button")],
  ["Pricing simulator: the brand select, closed on the chosen brand", <SimulatorView key="sim" outlets={[outlet]} brands={brands} groups={[]} activeRules={[]} scope={scope} merchantTaxMode="inclusive" />, async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Juniper Kitchen")],
  ["Pricing rule sheet: the brands condition", <RuleSheet key="r" state={{ mode: "create", kind: "discount" }} onClose={() => {}} outlets={[outlet]} brands={brands} categories={[]} groups={[]} allRules={[]} />, async () => checkbox("Juniper Kitchen")],
  [
    "Team sheet: the brands they work at",
    <TeamView key="t" initialStaff={[]} outlets={[outlet]} brands={brands} scope={scope} />,
    async () => {
      await press(button("Add staff member"));
      await settle(50);
      return checkbox("Juniper Kitchen");
    },
  ],
];

for (const [place, ui, reach] of places) {
  test(`${place} shows the brand's logo`, async () => {
    const view = await mount(wrap(ui));
    await settle(50);
    const holder = await reach();
    assert.ok(holder, "the brand is there");
    assert.deepEqual(logosIn(holder), [LOGO]);
    await view.unmount();
  });
}
