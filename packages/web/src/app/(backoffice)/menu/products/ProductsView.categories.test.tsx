import { mount, options, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Category, ProductPage } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { ProductsView, tidyCategories } from "./ProductsView";

/** The category filter takes several categories; a parent stands for its sub-categories. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const cat = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id, sort: 0, legacy_id: null, archived: false }) as Category;
// In the order the register lists them: by place, a sub-category before its parent.
const categories = [cat("mains", "Mains", "food"), cat("drinks", "Drinks"), cat("food", "Food"), cat("sides", "Sides", "food")];
const empty = { data: [], total: 0, next_cursor: null } as unknown as ProductPage;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

async function render() {
  const sent = stubRegister((_m, path) => (path.startsWith("/api/prefs") || path.startsWith("/prefs") ? {} : empty));
  const scope: Scope = { brandId: null, outletId: null };
  const session = { me: { role: "admin" }, merchant: { settings }, scope, brands: [] } as unknown as Session;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={scope} chosenAt={0} followed={false}>
              <ProductsView initialPage={empty} categories={categories} brands={[]} scope={scope} />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(20);
  return sent;
}

const trigger = () => {
  const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => /categor|Food|Drinks|Mains|Sides/.test(x.textContent ?? "") && x.getAttribute("aria-haspopup"));
  if (!b) throw new Error("No category filter");
  return b;
};
const option = (text: string) => {
  const o = options().find((x) => x.textContent?.trim() === text);
  if (!o) throw new Error(`No option ${text}: ${options().map((x) => x.textContent).join(", ")}`);
  return o;
};
/** The category_id of the last products request. */
const lastCategory = (sent: { path: string }[]) => {
  const last = sent.filter((s) => s.path.includes("/v1/products")).at(-1);
  return last ? new URL(last.path, "http://x").searchParams.get("category_id") : undefined;
};

test("picking a parent asks for the parent; picking two shows the count and asks for both; All categories clears", async () => {
  const sent = await render();
  assert.equal(trigger().textContent?.trim(), "All categories");

  await press(trigger());
  // Each sub-category sits right under its parent, named with it.
  assert.deepEqual(
    options().map((o) => o.textContent?.trim()),
    ["All categories", "Drinks", "Food", "Food › Mains", "Food › Sides"],
  );
  await press(option("Food"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "Food");
  assert.equal(lastCategory(sent), "food");

  await press(option("Drinks"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "2 categories");
  assert.equal(lastCategory(sent), "drinks,food");
  assert.equal(option("Food").getAttribute("aria-selected"), "true");
  assert.equal(option("Drinks").getAttribute("aria-selected"), "true");
  assert.equal(option("All categories").getAttribute("aria-selected"), "false");

  await press(option("All categories"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "All categories");
  assert.equal(lastCategory(sent), null);
});

test("a parent and its own sub-category are never ticked together", () => {
  // Ticking the parent takes in its ticked sub-category; ticking a sub-category of a ticked parent narrows to it.
  assert.deepEqual(tidyCategories(["mains", "drinks"], ["mains", "drinks", "food"], categories), ["drinks", "food"]);
  assert.deepEqual(tidyCategories(["food", "drinks"], ["food", "drinks", "sides"], categories), ["drinks", "sides"]);
  // Sub-categories of one parent sit together; unrelated picks are kept.
  assert.deepEqual(tidyCategories(["mains"], ["mains", "sides"], categories), ["mains", "sides"]);
  assert.deepEqual(tidyCategories(["food", "drinks"], ["drinks"], categories), ["drinks"]);
});
