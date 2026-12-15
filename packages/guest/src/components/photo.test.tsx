// @vitest-environment happy-dom
import { LocaleProvider, PHOTO_RETRY_MS } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, type GuestApi } from "@/lib/api";
import type { CompiledMenu, CompiledProduct, GuestSession } from "@/lib/types";
import { ItemSheet } from "./ItemSheet";
import { MenuView } from "./MenuView";

/** A dish's photo: small on its menu row, across the top of its sheet; a dish with none looks as it always has. */

const IMAGE = { url: "/v1/products/p-1/image/0123456789abcdef", width: 1600, height: 1200 };
const settings = { currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" };
const product = (id: string, over: Partial<CompiledProduct> = {}) => ({ id, name: `Dish ${id}`, description: "House made", price: 450, prices_by_order_type: {}, tags: [], allergens: [], open_price: false, modifier_groups: [], available_now: true, unavailable_reason: null, sold_out: false, sold_out_until: null, cap_remaining: null, image: null, ...over }) as CompiledProduct;
const session = { table: { id: "t-1", name: "4" }, outlet: { id: "o-1", name: "Quay" }, hold_orders: false, service_requests: [] } as unknown as GuestSession;
const menuOf = (...products: CompiledProduct[]) =>
  ({
    brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, background_color: null, display_font: null, logo_url: null },
    outlet: { id: "o-1", name: "Quay", phone: null },
    menu: { id: "m-1", name: "All day", sections: [{ id: "s-1", name: "Mains", parent_id: null, sort: 0, available_now: true, items: products.map((p, i) => ({ product_id: p.id, sort: i })) }] },
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    modifier_groups: {},
  }) as unknown as CompiledMenu;

const rowsHtml = (...products: CompiledProduct[]) =>
  renderToStaticMarkup(
    <LocaleProvider settings={settings}>
      <MenuView session={session} menu={menuOf(...products)} canOrder basketItems={[]} orderView={null} onOpenItem={() => {}} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
    </LocaleProvider>,
  );
const row = (html: string, name: string) => new RegExp(`<button[^>]*aria-label="${name},[^"]*"[^>]*>([\\s\\S]*?)</button>`).exec(html)?.[1] ?? "";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let unmount: (() => void) | null = null;
afterEach(() => {
  act(() => unmount?.());
  unmount = null;
  vi.useRealTimers();
});
/** The photo's load fails, is asked for once more after a moment, and fails again. */
function failTwice(within: () => HTMLElement) {
  const first = within().querySelector("img")!;
  act(() => void first.dispatchEvent(new Event("error")));
  expect(within().querySelector("img"), "kept while it waits to be asked for again").toBe(first);
  act(() => void vi.advanceTimersByTime(PHOTO_RETRY_MS));
  const again = within().querySelector("img")!;
  expect(again, "a new request for the same address").not.toBe(first);
  expect(again.getAttribute("src")).toBe(first.getAttribute("src"));
  act(() => void again.dispatchEvent(new Event("error")));
}
function sheet(p: CompiledProduct): HTMLElement {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <LocaleProvider settings={settings}>
          <ItemSheet isOpen onOpenChange={() => {}} menu={menuOf(p)} product={p} editing={null} onAdd={() => {}} onUpdate={() => {}} api={{} as GuestApi} sessionId="s-1" />
        </LocaleProvider>
      </QueryClientProvider>,
    ),
  );
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

describe("a dish's photo on the guest menu", () => {
  it("is a small fixed-size thumbnail on its row, loaded only as it nears the screen, from the register", () => {
    const html = rowsHtml(product("p-1", { image: IMAGE }), product("p-2"));
    const withPhoto = row(html, "Dish p-1");
    expect(withPhoto).toMatch(new RegExp(`<img src="${API_URL}${IMAGE.url}" alt="" width="64" height="64" loading="lazy" decoding="async"`));
    expect(row(html, "Dish p-2"), "a dish with none has no image and no empty slot").not.toContain("<img");
    expect(row(html, "Dish p-2"), "nor a placeholder: the guest row holds no slot for a dish without a photo").not.toContain("data-photo-placeholder");
  });

  it("leaves a row without one exactly as it was", () => {
    const before = row(rowsHtml(product("p-2", { image: undefined })), "Dish p-2");
    expect(row(rowsHtml(product("p-2", { image: null })), "Dish p-2")).toBe(before);
  });

  it("runs across the top of the dish's sheet, above its name, holding its shape before it loads", () => {
    const dialog = sheet(product("p-1", { image: IMAGE }));
    const img = dialog.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(`${API_URL}${IMAGE.url}`);
    expect(img.getAttribute("width")).toBe("1600");
    expect(img.getAttribute("height")).toBe("1200");
    expect(img.style.aspectRatio).toBe("1600 / 1200");
    expect(img.className).toContain("w-full");
    expect(img.compareDocumentPosition(dialog.querySelector("h2, [slot=title], h1, h3")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a row whose photo does not load, asked for twice (replaced since the menu was read), keeps its square as the quiet placeholder", () => {
    vi.useFakeTimers();
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    unmount = () => root.unmount();
    act(() =>
      root.render(
        <LocaleProvider settings={settings}>
          <MenuView session={session} menu={menuOf(product("p-1", { image: IMAGE }))} canOrder basketItems={[]} orderView={null} onOpenItem={() => {}} onReview={() => {}} onCallStaff={() => {}} onStatus={() => {}} onOurTable={() => {}} />
        </LocaleProvider>,
      ),
    );
    const button = () => document.querySelector<HTMLElement>('button[aria-label^="Dish p-1,"]')!;
    failTwice(button);
    expect(button().querySelector("img")).toBeNull();
    const placeholder = button().querySelector<HTMLElement>("[data-photo-placeholder]")!;
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder.className).toContain("size-16");
    expect(placeholder.className).toContain("rounded-[12px]");
  });

  it("a sheet whose photo does not load, asked for twice, is the sheet of a dish without one", () => {
    vi.useFakeTimers();
    const dialog = sheet(product("p-1", { image: IMAGE }));
    failTwice(() => dialog);
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.querySelector("[data-grabber]"), "the usual grabber, not the one on a picture").toBeNull();
  });

  it("the grabber on a photo has a band of the scrim behind it and a scrim edge, so a bright photo does not hide it", () => {
    const dialog = sheet(product("p-1", { image: IMAGE }));
    const band = dialog.querySelector<HTMLElement>("[data-grabber-band]")!;
    expect(band.className).toContain("from-(--scrim)");
    expect(band.compareDocumentPosition(dialog.querySelector("[data-grabber]")!) & Node.DOCUMENT_POSITION_FOLLOWING, "drawn under the grabber").toBeTruthy();
    expect(dialog.querySelector("[data-grabber]")!.className).toContain("ring-(--scrim)");
  });

  it("a sheet without one has no picture and its usual grabber", () => {
    const dialog = sheet(product("p-2"));
    expect(dialog.querySelector("img")).toBeNull();
  });
});
