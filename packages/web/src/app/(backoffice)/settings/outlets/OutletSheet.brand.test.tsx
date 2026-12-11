import { mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { OutletSheet } from "./OutletSheet";

/**
 * Settings › Outlets, New outlet: the first field is the outlet's name, and the brand the outlet belongs to is always
 * on the sheet. With one brand it is named, as text; with two it is a select to choose from.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC", business_registration_label: "Company no.", tax_registration_label: "Tax no.", business_day_cutoff: "04:00" };
const brand = (id: string, name: string) => ({ id, name, accent_color: null, display_font: null, logo_url: null, legacy_id: null, archived: false }) as unknown as Brand;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

async function open(brands: Brand[]) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const data = url.pathname === "/api/v1/brands" ? brands : [];
    return new Response(JSON.stringify({ data, next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: { brandId: null, outletId: null }, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <OutletSheet state={{ mode: "create" }} onClose={() => {}} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return view;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const labels = () => [...dialog().querySelectorAll("label")].map((l) => l.textContent?.trim());
/** The read-only brand: a term "Brand" and its definition. */
const shownBrand = () => {
  const term = [...dialog().querySelectorAll("dt")].find((t) => t.textContent?.trim() === "Brand");
  return term?.nextElementSibling?.textContent?.trim() ?? null;
};
/** The brand select's button, which shows its placeholder until a brand is chosen. */
const brandSelect = () => [...dialog().querySelectorAll("button")].some((b) => b.textContent?.includes("Choose a brand"));

test("the first field is the outlet's name, with an example name as its placeholder", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen")]);
  const label = [...dialog().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith("Outlet name"));
  assert.ok(label, `labels: ${labels().join(", ")}`);
  const input = document.getElementById(label.htmlFor) as HTMLInputElement;
  assert.equal(input.placeholder, "e.g. Harbour Grill Main Street");
  assert.ok(!labels().includes("Name"), "no bare Name label");
  await view.unmount();
});

test("one brand: the sheet names it as text, with nothing to choose", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen")]);
  assert.equal(shownBrand(), "Juniper Kitchen");
  assert.equal(brandSelect(), false, "no brand select");
  await view.unmount();
});

test("two brands: the sheet offers a select to choose the brand, and names none as text", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen"), brand("b-2", "Pebble Coffee")]);
  assert.equal(shownBrand(), null);
  assert.ok(brandSelect(), "a brand select");
  await view.unmount();
});
