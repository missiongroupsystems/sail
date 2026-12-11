import { mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Outlet } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { OutletsView } from "./OutletsView";

/** Settings › Outlets: the Brand column names each outlet's brand with its logo before it; a brand without one is its name alone. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC", business_registration_label: "Company no.", tax_registration_label: "Tax no.", business_day_cutoff: "04:00" };
const LOGO = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const brands = [
  { id: "b-1", name: "Juniper Kitchen", accent_color: null, display_font: null, logo_url: LOGO, legacy_id: null, archived: false },
  { id: "b-2", name: "Pebble Coffee", accent_color: null, display_font: null, logo_url: null, legacy_id: null, archived: false },
] as unknown as Brand[];
const outlet = (id: string, name: string, brand_id: string) => ({ id, name, brand_id, address: null, phone: null, legal_name: null, business_registration_no: null, tax_registration_no: null, business_day_cutoff: null, hours: {}, archived: false }) as unknown as Outlet;
const outlets = [outlet("o-1", "Juniper Kitchen · Quay", "b-1"), outlet("o-2", "Pebble Coffee · Square", "b-2")];
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

test("the Brand column shows each brand's logo beside its name, decorative, and nothing for a brand without one", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const data = url.pathname === "/api/v1/brands" ? brands : url.pathname === "/api/v1/outlets" ? outlets : [];
    return new Response(JSON.stringify({ data, next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: { brandId: null, outletId: null }, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <OutletsView initialOutlets={outlets} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  const headers = [...document.querySelectorAll('[role="columnheader"]')].map((h) => h.textContent?.trim());
  const at = headers.indexOf("Brand");
  assert.ok(at > 0, `headers: ${headers.join(", ")}`);
  const brandCell = (outletName: string) => {
    const row = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(outletName))!;
    return row.querySelectorAll<HTMLElement>('[role="gridcell"], [role="rowheader"], [role="cell"]')[at]!;
  };
  const juniper = brandCell("Juniper Kitchen · Quay");
  assert.equal(juniper.textContent?.trim(), "Juniper Kitchen");
  const logo = juniper.querySelector("img[data-brand-logo]");
  assert.equal(logo?.getAttribute("src"), LOGO);
  assert.equal(logo?.getAttribute("alt"), "");
  const pebble = brandCell("Pebble Coffee · Square");
  assert.equal(pebble.textContent?.trim(), "Pebble Coffee");
  assert.equal(pebble.querySelectorAll("img").length, 0);
  await view.unmount();
});
