import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, MenuSummary } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { unsavedChanges } from "@/lib/unsaved";
import { MenusView } from "./MenusView";

/** A product on the menu opens in the product sheet; saving it changes its row and leaves the menu's unsaved order as it was. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const brands = [{ id: "brand-a", name: "First" }] as unknown as Brand[];
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const product = (id: string, name: string, price: number) => ({ id, brand_id: null, kind: "product", name, kitchen_name: null, sku: null, description: null, price, prices_by_order_type: {}, category_id: null, tags: [], has_deposit: false, tax_class_id: null, open_price: false, modifier_group_ids: [], default_course_no: null, legacy_id: null, archived: false, updated_at: "2026-11-01T00:00:00.000Z" });
const summary = { id: "m-1", brand_id: "brand-a", name: "All day", archived: false } as unknown as MenuSummary;
const menu = { ...summary, sections: [{ id: "s-1", name: "Soups", parent_id: null, sort: 0, default_course_no: null, items: [{ product_id: "p-soup", sort: 0 }, { product_id: "p-bread", sort: 1 }] }] };

async function open(role: "admin" | "manager" = "admin") {
  let soupName = "Soup";
  const sent = stubRegister((method, path, body) => {
    if (path === "/v1/prefs" || path.startsWith("/v1/merchant")) return { data: { settings: { ...settings, course_names: [] } } };
    if (path.startsWith("/v1/menus/m-1") && method === "GET") return { data: menu };
    if (path.startsWith("/v1/menus")) return { data: [summary], next_cursor: null };
    if (path.startsWith("/v1/products/p-soup") && method === "PATCH") {
      soupName = (body as { name: string }).name;
      return { data: product("p-soup", soupName, 500), events: [], warnings: [] };
    }
    if (path.startsWith("/v1/products")) return { data: [product("p-soup", soupName, 500), product("p-bread", "Bread", 200)], next_cursor: null, total: 2 };
    if (method === "GET") return { data: [], next_cursor: null };
    return undefined;
  });
  const rendered: Scope = { brandId: "brand-a", outletId: null };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role }, merchant: { settings }, scope: rendered, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={rendered} chosenAt={0} followed={false}>
              <MenusView initialMenus={[summary]} brands={brands} categories={[]} scope={rendered} />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent };
}

const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]');
const typeName = async (value: string) => {
  const input = sheet()!.querySelector<HTMLInputElement>('input[name="name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

test("a product's name opens it for editing; saved, its row changes and the menu's unsaved order stays", async () => {
  const { view, sent } = await open();
  // An unsaved change to the menu: Bread taken out of Soups.
  await press(button("Remove Bread from Soups"));
  assert.ok(!view.container.textContent?.includes("Bread"));
  assert.ok(button("Save menu order"), "the menu has a change to save");

  await press(button("Edit Soup"));
  await settle(50);
  assert.ok(sheet(), "the product sheet opened");
  assert.equal(sheet()!.querySelector<HTMLInputElement>('input[name="name"]')!.value, "Soup");
  await typeName("Pumpkin soup");
  await press(button("Save changes", sheet()!));
  await settle(50);

  assert.equal(sheet(), null, "the sheet closed once saved");
  assert.deepEqual(sent.filter((s) => s.method === "PATCH").map((s) => s.path), ["/v1/products/p-soup"], "only the product was saved, not the menu");
  assert.ok(view.container.textContent?.includes("Pumpkin soup"), "the row shows the saved name");
  assert.ok(!view.container.textContent?.includes("Bread"), "the menu's unsaved change is kept");
  assert.ok(button("Save menu order"));
  // Leaving still asks about the unsaved menu.
  const asked: string[] = [];
  window.confirm = (q?: string) => (asked.push(q ?? ""), false);
  assert.equal(unsavedChanges.confirmLeave(), false);
  assert.equal(asked.length, 1);
});

test("a role that cannot change products reads the names as text", async () => {
  await open("manager");
  assert.throws(() => button("Edit Soup"));
  assert.ok(document.body.textContent?.includes("Soup"));
});
