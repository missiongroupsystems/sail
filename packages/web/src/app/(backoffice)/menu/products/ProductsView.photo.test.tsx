import { mount, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider, PHOTO_RETRY_MS } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Product, ProductPage } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { ProductsView } from "./ProductsView";

/** A row's photo in the products list: a row without one, or whose photo does not load, shows the quiet placeholder. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const product = (id: string, name: string, archived: boolean) => ({ id, name, brand_id: null, sku: null, price: 500, archived, tags: [], prices_by_order_type: {}, category_id: null, kind: "product" }) as unknown as Product;
const page = (data: Product[]): ProductPage => ({ data, total: data.length, next_cursor: null }) as unknown as ProductPage;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const rows = [{ ...product("p-photo", "Laksa", false), image: { url: "/v1/products/p-photo/image/0123456789abcdef", width: 800, height: 600 } } as Product, product("p-plain", "Plain rice", false)];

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

const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(name))!;
const nameCell = (name: string) => [...row(name).querySelectorAll<HTMLElement>('[role="rowheader"], [role="gridcell"], td, th')].find((c) => c.textContent?.includes(name))!;

test("in a list with photos, the row without one shows a decorative placeholder in the photo's square", async () => {
  stubRegister((_method, path) => {
    if (path === "/prefs") return {};
    if (path.startsWith("/v1/products")) return page(rows);
    return undefined;
  });
  await render();
  assert.equal(row("Plain rice").querySelector("img"), null);
  const placeholder = row("Plain rice").querySelector<HTMLElement>("[data-photo-placeholder]")!;
  assert.ok(placeholder, "a placeholder, not an empty gap");
  assert.equal(placeholder.getAttribute("aria-hidden"), "true");
  assert.match(placeholder.className, /size-9 rounded-\[8px\]/);
  assert.match(row("Laksa").querySelector("img")!.className, /size-9 rounded-\[8px\]/);
});

test("a photo that does not load is asked for once more after a moment; failing again (replaced since the list was read), its row shows the same placeholder as a row without a photo", async () => {
  stubRegister((_method, path) => {
    if (path === "/prefs") return {};
    if (path.startsWith("/v1/products")) return page(rows);
    return undefined;
  });
  await render();
  const img = row("Laksa").querySelector("img")!;
  assert.equal(img.getAttribute("src"), "/api/v1/products/p-photo/image/0123456789abcdef");
  await act(async () => void img.dispatchEvent(new Event("error")));
  await settle(10);
  assert.equal(row("Laksa").querySelector("img"), img, "kept while it waits to be asked for again");
  await settle(PHOTO_RETRY_MS + 50);
  const again = row("Laksa").querySelector("img")!;
  assert.notEqual(again, img, "a new request for the same address");
  assert.equal(again.getAttribute("src"), img.getAttribute("src"));
  await act(async () => void again.dispatchEvent(new Event("error")));
  await settle(10);
  assert.equal(row("Laksa").querySelector("img"), null);
  assert.equal(nameCell("Laksa").innerHTML.replace("Laksa", "X"), nameCell("Plain rice").innerHTML.replace("Plain rice", "X"), "the same as a row without a photo");
});
