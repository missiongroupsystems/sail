import { button, mount, options, press, settle, stubRegister } from "../../../../../test/dom";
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
import { ProductsView, categorySelection, categoryTreeOf } from "./ProductsView";

/** The category filter is a tree of checkboxes: a whole parent is asked for by its own id, a partly ticked one by its ticked sub-categories. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const cat = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id, sort: 0, legacy_id: null, archived: false }) as Category;
// In the order the register lists them: by place, a sub-category before its parent.
const categories = [
  cat("noodles", "Noodles", "food"),
  cat("drinks", "Drinks"),
  cat("food", "Food"),
  cat("rice", "Rice", "food"),
  cat("sides", "Sides", "food"),
  cat("hot", "Hot drinks", "drinks"),
  cat("cold", "Cold drinks", "drinks"),
  cat("cakes", "Cakes"),
];
const empty = { data: [], total: 0, next_cursor: null } as unknown as ProductPage;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

async function render(list: Category[] = categories) {
  const sent = stubRegister((_m, path) => (path.startsWith("/api/prefs") || path.startsWith("/prefs") ? {} : empty));
  const scope: Scope = { brandId: null, outletId: null };
  const session = { me: { role: "admin" }, merchant: { settings }, scope, brands: [] } as unknown as Session;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (cats: Category[]) => (
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={scope} chosenAt={0} followed={false}>
              <ProductsView initialPage={empty} categories={cats} brands={[]} scope={scope} />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>
  );
  const { rerender } = await mount(view(list));
  await settle(20);
  /** The categories come back from the register (one archived or added elsewhere). */
  const refresh = async (cats: Category[]) => {
    await rerender(view(cats));
    await settle(20);
  };
  return Object.assign(sent, { refresh });
}

const trigger = () => {
  const b = document.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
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

test("ticking Food asks for Food; unticking Noodles asks for the rest and shows Food partly ticked; Clear asks for all", async () => {
  const sent = await render();
  assert.equal(trigger().textContent?.trim(), "All categories");

  await press(trigger());
  // Each sub-category right under its parent, by its own name; no "All categories" row and no Clear while nothing is ticked.
  assert.deepEqual(
    options().map((o) => o.textContent?.trim()),
    ["Drinks", "Hot drinks", "Cold drinks", "Food", "Noodles", "Rice", "Sides", "Cakes"],
  );
  assert.equal([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Clear"), false);

  await press(option("Food"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "Food");
  assert.equal(lastCategory(sent), "food");
  for (const name of ["Food", "Noodles", "Rice", "Sides"]) assert.equal(option(name).getAttribute("aria-checked"), "true", name);
  assert.equal(option("Drinks").getAttribute("aria-checked"), "false");

  await press(option("Noodles"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "2 categories");
  assert.equal(lastCategory(sent), "rice,sides");
  assert.equal(option("Food").getAttribute("aria-checked"), "mixed");
  assert.equal(option("Food").getAttribute("aria-selected"), "false");
  assert.equal(option("Noodles").getAttribute("aria-checked"), "false");
  assert.equal(option("Rice").getAttribute("aria-selected"), "true");

  await press(button("Clear"));
  await settle(20);
  assert.equal(trigger().textContent?.trim(), "All categories");
  assert.equal(lastCategory(sent), null);
});

const tree = categoryTreeOf(categories);
const pick = (...presses: string[]) => presses.reduce((ids, id) => categorySelection(tree, ids, id).ids, [] as string[]);

test("a parent ticked is asked for by its own id, its sub-categories shown ticked", () => {
  const s = categorySelection(tree, pick("food"));
  assert.deepEqual(s.ids, ["food"]);
  assert.equal(s.label, "Food");
  assert.deepEqual(["food", "noodles", "rice", "sides"].map((id) => s.checked.get(id)), [true, true, true, true]);
  assert.equal(s.checked.get("drinks"), false);
});

test("unticking one sub-category of a whole parent keeps the others and leaves the parent partly ticked", () => {
  const s = categorySelection(tree, pick("food", "noodles"));
  assert.deepEqual(s.ids, ["rice", "sides"]);
  assert.equal(s.checked.get("food"), "mixed");
  assert.equal(s.checked.get("noodles"), false);
  assert.equal(s.label, "2 categories");
  // One sub-category left reads as it, with its parent.
  assert.equal(categorySelection(tree, pick("food", "noodles", "rice")).label, "Food › Sides");
});

test("ticking the last sub-category makes the parent whole again; unticking the parent unticks them all", () => {
  assert.deepEqual(pick("food", "noodles", "noodles"), ["food"]);
  assert.deepEqual(pick("noodles", "rice", "sides"), ["food"]);
  const none = categorySelection(tree, pick("food", "food"));
  assert.deepEqual(none.ids, []);
  assert.equal(none.label, "All categories");
  assert.deepEqual(["food", "noodles", "rice", "sides"].map((id) => none.checked.get(id)), [false, false, false, false]);
  // A partly ticked parent pressed is ticked whole, never emptied.
  assert.deepEqual(pick("noodles", "food"), ["food"]);
});

test("two parents and one sub-category of a third count as the user counts them", () => {
  const s = categorySelection(tree, pick("food", "cakes", "hot"));
  assert.deepEqual(s.ids, ["hot", "food", "cakes"]);
  assert.equal(s.checked.get("drinks"), "mixed");
  assert.equal(s.label, "3 categories");
  // A top-level category with no sub-categories is a plain box.
  assert.equal(categorySelection(tree, pick("cakes")).label, "Cakes");
});

test("ids no longer in the list drop out of the request and the count, and nothing else changes", () => {
  const archived = categoryTreeOf(categories.map((c) => (c.id === "rice" || c.id === "cakes" ? { ...c, archived: true } : c)));
  // Rice gone: Noodles and Sides are all that is left of Food, but Food itself was never asked for, so it is not now.
  const s = categorySelection(archived, ["noodles", "sides", "cakes", "gone"]);
  assert.deepEqual(s.ids, ["noodles", "sides"]);
  assert.equal(s.checked.get("food"), "mixed");
  assert.equal(s.label, "2 categories");
  assert.deepEqual(categorySelection(archived, ["sides", "cakes"]).ids, ["sides"]);
  assert.equal(categorySelection(archived, ["cakes"]).label, "All categories");
});

test("the user ticking the last unticked sub-category asks for the parent", () => {
  const s = categorySelection(tree, pick("noodles", "rice"), "sides");
  assert.deepEqual(s.ids, ["food"]);
  assert.equal(s.label, "Food");
  assert.equal(s.checked.get("food"), true);
});

test("a new sub-category under a whole parent is in; under a partly ticked parent it is not, and the request stays", () => {
  const added = categoryTreeOf([...categories, cat("soups", "Soups", "food")]);
  const whole = categorySelection(added, pick("food"));
  assert.deepEqual(whole.ids, ["food"]);
  assert.equal(whole.checked.get("soups"), true);
  const part = categorySelection(added, pick("food", "noodles"));
  assert.deepEqual(part.ids, ["rice", "sides"]);
  assert.equal(part.checked.get("soups"), false);
  assert.equal(part.checked.get("food"), "mixed");
});

const withMains = [...categories, cat("mains", "Mains", "food")];
const archiveMains = withMains.map((c) => (c.id === "mains" ? { ...c, archived: true } : c));

test("Food partly ticked, then Mains archived elsewhere: the request is still the three sub-categories, never Food", async () => {
  const sent = await render(withMains);
  await press(trigger());
  await press(option("Food"));
  await settle(20);
  await press(option("Mains"));
  await settle(20);
  assert.equal(lastCategory(sent), "noodles,rice,sides");
  const before = sent.filter((x) => x.path.includes("/v1/products")).length;

  await sent.refresh(archiveMains);
  assert.equal(lastCategory(sent), "noodles,rice,sides");
  // No new request at all: the same filter is the same query.
  assert.equal(sent.filter((x) => x.path.includes("/v1/products")).length, before);
  assert.equal(trigger().textContent?.trim(), "3 categories");
  assert.equal(option("Food").getAttribute("aria-checked"), "mixed");
  for (const name of ["Noodles", "Rice", "Sides"]) assert.equal(option(name).getAttribute("aria-checked"), "true", name);

  // Food pressed by the user: asked for whole.
  await press(option("Food"));
  await settle(20);
  assert.equal(lastCategory(sent), "food");
  assert.equal(trigger().textContent?.trim(), "Food");
});

test("a new sub-category appearing under a whole Food is ticked and the request stays Food", async () => {
  const sent = await render(categories);
  await press(trigger());
  await press(option("Food"));
  await settle(20);
  await sent.refresh(withMains);
  assert.equal(lastCategory(sent), "food");
  assert.equal(option("Mains").getAttribute("aria-checked"), "true");
});
