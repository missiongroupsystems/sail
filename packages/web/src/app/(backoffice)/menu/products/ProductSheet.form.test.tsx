import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Category, Product } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ProductSheet, type ProductSheetState } from "./ProductSheet";

/** The product sheet's explanations, its "Prints to" read-out, the question before typed input is dropped, a new modifier group made from it, and its allergens. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const printer = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, outlet_id: "o-1", name, ip: "10.0.0.1", port: 9100, paper_width: "80mm", role: "kitchen", station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], copies: 1, backup_printer_id: null, is_default_kitchen: false, supports_status: true, code_page_cjk: false, cut: true, beep: false, archived: false, ...over });
const usual = [printer("p-kitchen", "Kitchen", { include_tags: ["kitchen"] }), printer("p-bar", "Bar", { include_tags: ["bar"] }), printer("p-pass", "Pass", { is_default_kitchen: true }), printer("p-till", "Till", { role: "receipt" })];
const soup = { id: "p-soup", brand_id: null, kind: "product", name: "Soup", kitchen_name: null, sku: "S-1", description: null, price: 500, prices_by_order_type: {}, category_id: null, tags: ["kitchen"], has_deposit: false, tax_class_id: null, open_price: false, modifier_group_ids: [], default_course_no: null, legacy_id: null, archived: false, updated_at: "2026-11-01T00:00:00.000Z" } as unknown as Product;

async function open(state: ProductSheetState, { printers = usual as unknown[], outlets = [] as unknown[], role = "admin", small = undefined as { blob: Blob; width: number; height: number } | undefined } = {}) {
  const closed: number[] = [];
  // While set, the register refuses the photo (the product itself is saved), as too large. `warnings` go with a saved product.
  // `smallFails`: how many small copies in a row the register refuses (a 409: the photo changed meanwhile).
  const photo = { fails: false, warnings: [] as string[], smallFails: 0 };
  const sent = stubRegister((method, path, body) => {
    if (/^\/v1\/products\/[^/]+\/image$/.test(path) && photo.fails) return Response.json({ code: "validation", message: "Use a photo of 400 KB or less", details: { field: "image", reason: "size" } }, { status: 413 });
    if (method === "POST" && path === "/v1/products") return { data: { ...soup, ...(body as object), id: "p-new", image: null }, events: [], warnings: photo.warnings };
    if (method === "PATCH" && path.startsWith("/v1/products/")) return { data: { ...(state?.mode === "edit" ? state.product : soup), ...(body as object) }, events: [], warnings: photo.warnings };
    if (method === "PUT" && /^\/v1\/products\/[^/]+\/image$/.test(path)) return { data: { product_id: path.split("/")[3], image: { url: `${path}/0123456789abcdef`, width: 1600, height: 1200 }, photo: "added" }, events: [], warnings: [] };
    if (method === "PUT" && /^\/v1\/products\/[^/]+\/image\/small\?/.test(path) && photo.smallFails-- > 0) return Response.json({ code: "state_conflict", message: "The photo has changed since this copy was made" }, { status: 409 });
    if (method === "PUT" && /^\/v1\/products\/[^/]+\/image\/small\?/.test(path)) return { data: { product_id: path.split("/")[3], image: { url: `/v1/products/${path.split("/")[3]}/image/0123456789abcdef`, width: 1600, height: 1200, small_url: "x" } }, events: [], warnings: [] };
    if (method === "DELETE" && /^\/v1\/products\/[^/]+\/image$/.test(path)) return { data: { product_id: soup.id, image: null, photo: "removed" }, events: [], warnings: [] };
    if (path === "/v1/merchant") return { data: { settings: { ...settings, course_names: [] } } };
    if (path.startsWith("/v1/printers")) return { data: printers, next_cursor: null };
    if (path.startsWith("/v1/outlets")) return { data: outlets, next_cursor: null };
    if (method === "GET") return { data: [] };
    return undefined;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings)}>
          <ProductSheet
            state={state}
            onClose={() => closed.push(1)}
            categories={[] as Category[]}
            brands={[]}
            photoIO={{ open: async () => ({ source: {} as CanvasImageSource, url: "blob:opened", size: { width: 4000, height: 3000 } }), save: async () => ({ blob: new Blob(["webp"], { type: "image/webp" }), width: 1600, height: 1200, ...(small ? { small } : {}) }) }}
          />
        </LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await settle(50);
  return { view, closed, sent, photo };
}

const sheets = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
const sheet = () => sheets()[0]!;
const alert = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const text = () => sheet().textContent ?? "";
const typeName = (value: string) => typeInto("name", value);
const typeInto = async (name: string, value: string) => {
  const { act } = await import("react");
  const input = sheet().querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const escape = async (el: HTMLElement) => {
  const { act } = await import("react");
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await settle(20);
};

test("tags, category and SKU carry no helper captions on a new product", async () => {
  await open({ mode: "create" });
  assert.doesNotMatch(text(), /Tags send items to printers|Reports group by category/);
  assert.doesNotMatch(text(), /Groups products in reports and pricing/);
  assert.doesNotMatch(text(), /Leave blank to get the next number/);
});

test("an edited product does not offer to make up a SKU", async () => {
  await open({ mode: "edit", product: soup });
  assert.doesNotMatch(text(), /Leave blank to get the next number/);
});

test("prints to the default kitchen printer until a tag routes it, and a printer's tag is one click away", async () => {
  await open({ mode: "create" });
  assert.match(text(), /Prints to: Pass/);
  assert.doesNotMatch(text(), /Till/, "a receipt printer is not offered");
  await press(button("Add tag bar", sheet()));
  assert.match(text(), /Prints to: Bar/);
  assert.equal([...sheet().querySelectorAll("[data-tag]")].map((t) => t.textContent).join(","), "bar", "the tag is on the product");
  assert.throws(() => button("Add tag bar", sheet()), "a tag already on the product is not offered again");
  await press(button("Add tag kitchen", sheet()));
  assert.match(text(), /Prints to: Kitchen, Bar|Prints to: Bar, Kitchen/);
});

test("a printer limited to some orders is named with its limit, and the printer that takes the rest", async () => {
  await open({ mode: "edit", product: soup }, { printers: [printer("p-del", "Delivery kitchen", { include_tags: ["kitchen"], order_types: ["delivery"] }), printer("p-pass", "Pass", { is_default_kitchen: true })] });
  assert.match(text(), /Prints to: Delivery kitchen \(delivery only\), otherwise Pass/);
});

test("with printers at two outlets, it says where it prints at each", async () => {
  await open({ mode: "edit", product: soup }, { printers: [...usual, printer("p-2", "Line", { outlet_id: "o-2", is_default_kitchen: true })], outlets: [{ id: "o-1", name: "Harbour" }, { id: "o-2", name: "Market" }] });
  // The outlets' names come with their own read, which can land after the printers' on a busy machine.
  for (let i = 0; i < 50 && !/Harbour: Kitchen/.test(text()); i++) await settle(20);
  assert.match(text(), /Harbour: Kitchen/);
  assert.match(text(), /Market: Line/);
});

test("with no kitchen printers, nothing is said about printing", async () => {
  await open({ mode: "create" }, { printers: [] });
  assert.doesNotMatch(text(), /Prints to/);
});

test("untouched, Cancel closes at once", async () => {
  const s = await open({ mode: "create" });
  await press(button("Cancel", sheet()));
  assert.equal(s.closed.length, 1);
  assert.equal(alert(), null);
});

for (const how of ["Cancel", "Close", "Escape"] as const) {
  test(`typed input asks before ${how} drops it, and Keep editing keeps it`, async () => {
    const s = await open({ mode: "create" });
    await typeName("Iced tea");
    if (how === "Escape") await escape(document.activeElement as HTMLElement);
    else await press(button(how, sheet()));
    assert.equal(s.closed.length, 0, "not closed yet");
    assert.match(alert()?.textContent ?? "", /Discard changes\?/);
    await press(button("Keep editing", alert()!));
    assert.equal(s.closed.length, 0);
    assert.equal(sheet().querySelector<HTMLInputElement>('input[name="name"]')!.value, "Iced tea");
    await press(button("Cancel", sheet()));
    await press(button("Discard changes", alert()!));
    assert.equal(s.closed.length, 1, "closed once discarded");
  });
}

test("New modifier group opens over the product, and Escape closes only it", async () => {
  const s = await open({ mode: "edit", product: soup });
  await press(button("New modifier group", sheet()));
  await settle(50);
  assert.equal(sheets().length, 2, "a second sheet over the first");
  assert.match(sheets()[1]!.textContent ?? "", /New modifier group/);
  await escape(document.activeElement as HTMLElement);
  await settle(50);
  assert.equal(sheets().length, 1, "the group sheet closed");
  assert.equal(s.closed.length, 0, "the product sheet stays");
});

const allergen = (name: string) => [...sheet().querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find((b) => b.textContent === name)!;

test("allergens are 14 toggle buttons in a group named Allergens, one tap each, and saved with the product", async () => {
  const s = await open({ mode: "edit", product: { ...soup, allergens: ["fish"] } });
  const group = sheet().querySelector<HTMLElement>('[role="toolbar"]')!;
  assert.equal(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent, "Allergens");
  const pills = [...group.querySelectorAll<HTMLButtonElement>("button")];
  assert.equal(pills.length, 14);
  assert.deepEqual(pills.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent), ["Fish"], "the stored allergen is on");
  await press(allergen("Milk"));
  await press(allergen("Gluten"));
  await press(allergen("Fish"));
  assert.deepEqual(pills.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent), ["Gluten", "Milk"]);
  await press(button("Save changes", sheet()));
  await settle(50);
  const patch = s.sent.find((r) => r.method === "PATCH");
  assert.deepEqual((patch?.body as { allergens: string[] }).allergens, ["gluten", "milk"]);
});

test("for a role that may not change products, the form is locked and the allergen pills with it", async () => {
  await open({ mode: "edit", product: { ...soup, allergens: ["fish"] } }, { role: "server" });
  const pills = [...sheet().querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
  assert.equal(pills.length, 14);
  assert.ok(pills.every((b) => b.disabled), "every pill is off-limits");
  await press(allergen("Milk"));
  assert.deepEqual(pills.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent), ["Fish"], "a tap changes nothing");
});

test("an allergen turned on is a change the discard question guards; turned off again it is not", async () => {
  const s = await open({ mode: "edit", product: soup });
  await press(allergen("Sesame"));
  await press(button("Cancel", sheet()));
  assert.equal(s.closed.length, 0);
  assert.match(alert()?.textContent ?? "", /Discard changes\?/);
  await press(button("Keep editing", alert()!));
  await press(allergen("Sesame"));
  await press(button("Cancel", sheet()));
  assert.equal(s.closed.length, 1, "back as stored, it closes at once");
});

const photographed = { ...soup, image: { url: "/v1/products/p-soup/image/0123456789abcdef", width: 1600, height: 1200 } } as Product;

test("the photo is the first field, shown from the register; a product without one offers to add one", async () => {
  await open({ mode: "edit", product: photographed });
  const img = sheet().querySelector("img")!;
  assert.equal(img.getAttribute("src"), "/api/v1/products/p-soup/image/0123456789abcdef");
  const details = sheet().querySelector("form")!;
  assert.equal(details.querySelector("[role=group] span")?.textContent, "Photo", "first in the form");
  assert.ok(button("Replace photo", sheet()) && button("Remove photo", sheet()));
});

test("Remove, then Save changes: only the photo changed, so only the photo is sent", async () => {
  const s = await open({ mode: "edit", product: photographed });
  await press(button("Remove photo", sheet()));
  assert.ok(button("Add photo", sheet()));
  await press(button("Save changes", sheet()));
  await settle(50);
  assert.deepEqual(writes(s), ["DELETE /v1/products/p-soup/image"]);
  assert.equal(s.closed.length, 1);
});

const writes = (s: { sent: { method: string; path: string }[] }) => s.sent.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
const listReads = (s: { sent: { method: string; path: string }[] }) => s.sent.filter((r) => r.method === "GET" && r.path.startsWith("/v1/products?")).length;
async function choosePhoto() {
  const { act } = await import("react");
  const input = sheet().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "dish.jpg", { type: "image/jpeg" })], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(30);
  await press(button("Done"));
  await settle(30);
}

test("a new product saved whose photo is then refused: the sheet stays on it, says so once, and a retry sends only the photo", async () => {
  const s = await open({ mode: "create" });
  await typeName("Laksa");
  await typeInto("price", "9");
  await choosePhoto();
  s.photo.fails = true;
  const reads = listReads(s);
  await press(button("Add product", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["POST /v1/products", "PUT /v1/products/p-new/image"]);
  assert.equal(s.closed.length, 0, "the sheet stays open");
  assert.equal(sheet().querySelectorAll('[role="alert"]').length, 1);
  assert.match(sheet().querySelector('[role="alert"]')!.textContent ?? "", /^The product was saved, but its photo was not\. Use a photo of 400 KB or less\.$/);
  assert.ok(listReads(s) > reads, "the products list is read again");
  assert.match(sheet().textContent ?? "", /Laksa/);
  s.photo.fails = false;
  // The client shares the answer of the same request sent again within a second (a double click): a retry comes later.
  await settle(1100);
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["POST /v1/products", "PUT /v1/products/p-new/image", "PUT /v1/products/p-new/image"], "no second product, and the saved product is not sent again");
  assert.equal(s.closed.length, 1);
});

test("a new photo is sent with its small copy for the POS buttons, named to the photo just saved; the guest app and back office keep the photo", async () => {
  const small = { blob: new Blob(["small-webp"], { type: "image/webp" }), width: 320, height: 240 };
  // Products of their own: the client shares the answer of the same request sent within a second.
  const s = await open({ mode: "edit", product: { ...soup, id: "p-small" } }, { small });
  await choosePhoto();
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["PUT /v1/products/p-small/image", "PUT /v1/products/p-small/image/small?photo=0123456789abcdef"]);
  const sent = s.sent.filter((r) => r.method === "PUT");
  assert.equal(sent[0]!.body, "webp", "the photo itself first");
  assert.equal(sent[1]!.body, "small-webp", "then the small copy, as the editor made it");
  assert.equal(s.closed.length, 1);
});

test("a small copy refused once is sent again; refused twice, the photo is still saved without a word, and the console says why", async () => {
  const small = { blob: new Blob(["small-webp"], { type: "image/webp" }), width: 320, height: 240 };
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const [fails, warned] of [[1, 0], [2, 1]] as const) {
      warn.mock.resetCalls();
      const id = `p-retry-${fails}`;
      const s = await open({ mode: "edit", product: { ...soup, id } }, { small });
      s.photo.smallFails = fails;
      await choosePhoto();
      await press(button("Save changes", sheet()));
      await settle(80);
      assert.deepEqual(writes(s), [`PUT /v1/products/${id}/image`, `PUT /v1/products/${id}/image/small?photo=0123456789abcdef`, `PUT /v1/products/${id}/image/small?photo=0123456789abcdef`]);
      assert.equal(s.closed.length, 1, "the photo is saved, so the sheet closes as usual");
      assert.equal(warn.mock.callCount(), warned);
      if (warned) assert.match(String(warn.mock.calls[0]!.arguments.join(" ")), new RegExp(`${id}.*409`));
      await s.view.unmount();
    }
  } finally {
    warn.mock.restore();
  }
});

test("a photo saved without a small copy (none could be made) sends the photo alone", async () => {
  const s = await open({ mode: "edit", product: { ...soup, id: "p-alone" } });
  await choosePhoto();
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["PUT /v1/products/p-alone/image"]);
});

test("a saved product whose photo is refused keeps the save's warnings and says why the photo was refused", async () => {
  const s = await open({ mode: "edit", product: soup });
  await typeName("Pepper soup");
  await choosePhoto();
  s.photo.fails = true;
  s.photo.warnings = ["Another product is already called Pepper soup."];
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["PATCH /v1/products/p-soup", "PUT /v1/products/p-soup/image"]);
  assert.equal(s.closed.length, 0);
  assert.match(text(), /Another product is already called Pepper soup\./, "the save's warning is shown");
  assert.equal(sheet().querySelector('[role="alert"]')?.textContent, "The product was saved, but its photo was not. Use a photo of 400 KB or less.");
});

test("an edited product saved whose photo removal is then refused: the sheet stays, says so, and a retry sends only the removal", async () => {
  const s = await open({ mode: "edit", product: photographed });
  await typeName("Fish soup");
  await press(button("Remove photo", sheet()));
  s.photo.fails = true;
  const reads = listReads(s);
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["PATCH /v1/products/p-soup", "DELETE /v1/products/p-soup/image"]);
  assert.equal(s.closed.length, 0);
  assert.match(sheet().querySelector('[role="alert"]')?.textContent ?? "", /^The product was saved, but its photo was not\. Use a photo of 400 KB or less\.$/);
  assert.ok(listReads(s) > reads, "the products list is read again");
  assert.ok(button("Add photo", sheet()), "the photo is still shown as removed");
  s.photo.fails = false;
  // The client shares the answer of the same request sent again within a second (a double click): a retry comes later.
  await settle(1100);
  await press(button("Save changes", sheet()));
  await settle(80);
  assert.deepEqual(writes(s), ["PATCH /v1/products/p-soup", "DELETE /v1/products/p-soup/image", "DELETE /v1/products/p-soup/image"]);
  assert.equal(s.closed.length, 1);
});

test("a change saved to a product that keeps its photo sends nothing about the photo", async () => {
  const s = await open({ mode: "edit", product: photographed });
  await typeName("Clear soup");
  await press(button("Save changes", sheet()));
  await settle(50);
  assert.deepEqual(s.sent.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`), ["PATCH /v1/products/p-soup"]);
});

test("a removed photo is a change the discard question guards", async () => {
  const s = await open({ mode: "edit", product: photographed });
  await press(button("Remove photo", sheet()));
  await press(button("Cancel", sheet()));
  assert.equal(s.closed.length, 0);
  assert.match(alert()?.textContent ?? "", /Discard changes\?/);
});

test("the photo cannot be changed while the product is saving", async () => {
  const s = await open({ mode: "edit", product: photographed });
  await typeName("Hot soup");
  const answer = globalThis.fetch;
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    await held;
    return answer(...args);
  }) as typeof fetch;
  await press(button("Save changes", sheet()));
  assert.equal(button("Replace photo", sheet()).disabled, true);
  assert.equal(button("Remove photo", sheet()).disabled, true);
  go();
  await settle(50);
  assert.equal(s.closed.length, 1);
});
