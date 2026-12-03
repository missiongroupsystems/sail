import { mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Product, ProductPage } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider, useScopeState } from "@/components/ScopeState";
import { ProductsView } from "./ProductsView";

/** Products follow the brand chosen in the tab: the previous brand's rows never stand in while the new brand's load. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const brands = [{ id: "brand-a", name: "First" }, { id: "brand-b", name: "Second" }] as unknown as Brand[];
const product = (id: string, name: string, brandId: string) => ({ id, name, brand_id: brandId, sku: null, price: 500, archived: false, tags: [], prices_by_order_type: {}, category_id: null, kind: "product" }) as unknown as Product;
const page = (data: Product[]): ProductPage => ({ data, total: data.length, next_cursor: null }) as unknown as ProductPage;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

test("another brand chosen: its products load under the loading state, never the previous brand's rows", async () => {
  // The register's answer for the second brand is held until the test lets it go.
  let answerB: (() => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.pathname === "/api/prefs") return json({});
    if (url.pathname === "/api/v1/products" && url.searchParams.get("brand_id") === "brand-b") {
      await new Promise<void>((r) => (answerB = r));
      return json(page([product("p-b", "Second brand soup", "brand-b")]));
    }
    return json(page([product("p-a", "First brand pie", "brand-a")]));
  }) as typeof fetch;

  let choose: ((next: Scope) => void) | undefined;
  function Chooser() {
    choose = useScopeState()?.choose;
    return null;
  }
  const rendered: Scope = { brandId: "brand-a", outletId: null };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: rendered, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={rendered} chosenAt={0} followed={false}>
              <ProductsView initialPage={page([product("p-a", "First brand pie", "brand-a")])} categories={[]} brands={brands} scope={rendered} />
              <Chooser />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(20);
  assert.ok(view.container.textContent?.includes("First brand pie"));

  choose!({ brandId: "brand-b", outletId: null });
  await settle(20);
  assert.ok(!view.container.textContent?.includes("First brand pie"), "the first brand's product is not shown under the second");

  answerB!();
  await settle(20);
  assert.ok(view.container.textContent?.includes("Second brand soup"));
  assert.ok(!view.container.textContent?.includes("First brand pie"));
});
