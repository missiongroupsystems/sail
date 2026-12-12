import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Product, ProductPage } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { ProductsView } from "./ProductsView";

/** Archiving a selection counts and sends only the live products in it; a failed archive's error goes with the selection. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const product = (id: string, name: string, archived: boolean) => ({ id, name, brand_id: null, sku: null, price: 500, archived, tags: [], prices_by_order_type: {}, category_id: null, kind: "product" }) as unknown as Product;
const page = (data: Product[]): ProductPage => ({ data, total: data.length, next_cursor: null }) as unknown as ProductPage;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const rows = [product("p-live", "Live pie", false), product("p-gone", "Old soup", true)];

async function render() {
  const rendered: Scope = { brandId: null, outletId: null };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: rendered, brands: [] } as unknown as Session;
  await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={rendered} chosenAt={0} followed={false}>
              <ProductsView initialPage={page(rows)} categories={[]} brands={[]} scope={rendered} />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(20);
}

async function pick(name: string) {
  const row = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(name));
  assert.ok(row, `the row ${name}`);
  await act(async () => row.click());
  await settle(10);
}

const archiveButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith("Archive "));

test("an archived product in the selection is not counted or sent", async () => {
  const sent = stubRegister((method, path) => {
    if (path === "/prefs") return {};
    if (method === "POST" && path.startsWith("/v1/products/bulk-archive")) return { data: { archived: 1 }, events: [], warnings: [] };
    if (path.startsWith("/v1/products")) return page(rows);
    return undefined;
  });
  await render();
  await press(button("Select"));

  await pick("Old soup");
  assert.equal(archiveButton()?.textContent?.trim(), "Archive 0");
  assert.ok(archiveButton()?.disabled || archiveButton()?.getAttribute("aria-disabled") === "true" || archiveButton()?.hasAttribute("data-disabled"), "nothing live to archive: the action is off");

  await pick("Live pie");
  assert.equal(archiveButton()?.textContent?.trim(), "Archive 1");
  await press(archiveButton()!);
  await settle(20);
  assert.ok(document.body.textContent?.includes("Archive 1 product?"));
  await press(button("Archive 1 product"));
  await settle(30);
  const post = sent.find((s) => s.method === "POST" && s.path.startsWith("/v1/products/bulk-archive"));
  assert.deepEqual(post?.body, { product_ids: ["p-live"] });
});

test("a failed archive's error goes when select mode is left", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.pathname === "/api/prefs") return json({});
    if (request.method === "POST" && url.pathname === "/api/v1/products/bulk-archive") return json({}, 409);
    return json(page(rows));
  }) as typeof fetch;
  await render();
  await press(button("Select"));
  await pick("Live pie");
  await press(archiveButton()!);
  await settle(20);
  await press(button("Archive 1 product"));
  await settle(30);
  assert.ok(document.body.textContent?.includes("The register replied with status 409"), "the error shows while selecting");

  await press(button("Done selecting"));
  await settle(20);
  assert.ok(!document.body.textContent?.includes("The register replied with status 409"), "the error leaves with select mode");
});
