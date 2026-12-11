import { mount, options, press, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Outlet } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { OutletSheet } from "./OutletSheet";

/**
 * Settings › Outlets, New outlet: the first field is the outlet's name, and the brand the outlet belongs to is always
 * on the sheet. With one brand it is named, as text; with two it is a select to choose from. Either way a brand with a
 * logo wears it beside its name. While the brands load the slot keeps its size; with none (or a list that did not
 * load) the field still shows, says why, and carries the "Choose a brand" a save gives.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC", business_registration_label: "Company no.", tax_registration_label: "Tax no.", business_day_cutoff: "04:00" };
const LOGO = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const brand = (id: string, name: string, logo_url: string | null = null) => ({ id, name, accent_color: null, display_font: null, logo_url, legacy_id: null, archived: false }) as unknown as Brand;
const outlet = { id: "o-1", brand_id: "b-1", name: "Juniper Kitchen · Quay", address: null, phone: null, legal_name: null, business_registration_no: null, tax_registration_no: null, business_day_cutoff: null, hours: {}, archived: false } as unknown as Outlet;
/** How the register answers the brand list: the brands, a failure, or not yet. */
type BrandsAnswer = Brand[] | "fail" | "pending";
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

async function open(answer: BrandsAnswer, state: { mode: "create" } | { mode: "edit"; outlet: Outlet } = { mode: "create" }, orders: unknown[] = []) {
  const brands = Array.isArray(answer) ? answer : [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    if (url.pathname === "/api/v1/brands") {
      if (answer === "pending") return new Promise<Response>(() => {});
      if (answer === "fail") return new Response(JSON.stringify({ error: { code: "internal", message: "Something failed" } }), { status: 500, headers: { "content-type": "application/json" } });
    }
    const data = url.pathname === "/api/v1/brands" ? brands : url.pathname.endsWith("/orders") ? orders : [];
    return new Response(JSON.stringify({ data, next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: { brandId: null, outletId: null }, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <OutletSheet state={state} onClose={() => {}} />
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

/** The read-only brand line's logo, if any. */
const shownLogo = () => [...dialog().querySelectorAll("dt")].find((t) => t.textContent?.trim() === "Brand")?.nextElementSibling?.querySelector("img[data-brand-logo]") ?? null;
/** The brand field's group: its label "Brand", then the select and its lines. */
const brandField = () => [...dialog().querySelectorAll(".sail-field-label")].find((l) => l.tagName !== "DT" && l.textContent?.trim().startsWith("Brand"))?.parentElement ?? null;
const submit = async () => {
  const form = dialog().querySelector<HTMLFormElement>("#outlet-form") ?? document.querySelector<HTMLFormElement>("#outlet-form")!;
  form.requestSubmit();
  await settle(50);
};

test("one brand with a logo: the read-only line shows the logo beside the name, decorative", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen", LOGO)]);
  assert.equal(shownBrand(), "Juniper Kitchen");
  assert.equal(shownLogo()?.getAttribute("src"), LOGO);
  assert.equal(shownLogo()?.getAttribute("alt"), "");
  await view.unmount();
});

test("one brand without a logo: the name alone, with no empty box", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen")]);
  assert.equal(shownBrand(), "Juniper Kitchen");
  assert.equal(dialog().querySelectorAll("img").length, 0);
  await view.unmount();
});

test("edit, with the brand fixed by the outlet's orders: the brand is named with its logo, not offered", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen", LOGO), brand("b-2", "Pebble Coffee")], { mode: "edit", outlet }, [{ id: "order-1" }]);
  assert.equal(shownBrand(), "Juniper Kitchen");
  assert.equal(shownLogo()?.getAttribute("src"), LOGO);
  assert.ok(!brandField(), "no brand select");
  await view.unmount();
});

test("two brands: each option in the brand select wears its brand's logo; a brand without one is its name alone", async () => {
  const view = await open([brand("b-1", "Juniper Kitchen", LOGO), brand("b-2", "Pebble Coffee")]);
  const trigger = [...dialog().querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes("Choose a brand"))!;
  await press(trigger);
  const byName = new Map(options().map((o) => [o.textContent?.trim(), o]));
  assert.equal(byName.get("Juniper Kitchen")?.querySelector("img[data-brand-logo]")?.getAttribute("src"), LOGO);
  assert.equal(byName.get("Pebble Coffee")?.querySelectorAll("img").length, 0);
  await view.unmount();
});

test("while the brands load: the brand slot keeps its place, with nothing to choose and no error yet", async () => {
  const view = await open("pending");
  const slot = dialog().querySelector<HTMLElement>("[data-brand-loading]");
  assert.ok(slot, "a held brand slot");
  assert.ok(slot.querySelector(".h-11"), "held at the select's height");
  assert.equal(slot.querySelectorAll("button").length, 0, "nothing to choose yet");
  assert.equal(shownBrand(), null);
  assert.ok(!dialog().textContent?.includes("Choose a brand"), "no error yet");
  await view.unmount();
});

test("no brands: the brand field shows, says a brand is needed first with a link to Brands, and carries the save's error", async () => {
  const view = await open([]);
  const field = brandField();
  assert.ok(field, "a brand field");
  assert.ok(field.textContent?.includes("No brands yet"));
  assert.ok(field.textContent?.includes("An outlet needs a brand first."));
  assert.equal(field.querySelector("a")?.getAttribute("href"), "/settings/brands");
  await submit();
  assert.ok(brandField()?.textContent?.includes("Choose a brand"), `field: ${brandField()?.textContent}`);
  await view.unmount();
});

test("the brand list fails to load: the brand field shows and says so, with a way to try again", async () => {
  const view = await open("fail");
  const field = brandField();
  assert.ok(field, "a brand field");
  assert.ok(field.textContent?.includes("The brands could not be loaded."));
  assert.ok([...field.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Try again"));
  assert.equal(dialog().querySelector("[data-brand-loading]"), null);
  await view.unmount();
});


test("brands already loaded, then a refetch fails: the select stays usable with the brands it had", async (t) => {
  // This test answers every request with a failure: the fetch it found is back for the tests after it.
  const before = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = before;
  });
  const view = await open([brand("b-1", "Juniper Kitchen", LOGO), brand("b-2", "Pebble Coffee")]);
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "internal", message: "Something failed" } }), { status: 500, headers: { "content-type": "application/json" } })) as typeof fetch;
  // The window regains focus: react-query refetches the list in the background, and that refetch fails.
  const { focusManager } = await import("@tanstack/react-query");
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await settle(50);
  focusManager.setFocused(undefined);
  const trigger = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Choose a brand"))!;
  assert.ok(trigger, "the brand select");
  assert.ok(!trigger.disabled, "usable");
  assert.ok(!dialog().textContent?.includes("The brands could not be loaded."));
  await press(trigger);
  assert.deepEqual(options().map((o) => o.textContent?.trim()), ["Juniper Kitchen", "Pebble Coffee"]);
  await view.unmount();
});
