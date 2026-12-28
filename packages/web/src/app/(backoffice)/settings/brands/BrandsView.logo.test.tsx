import { button, mount, press, settle, stubRegister, type } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LOGO_MAX_BYTES } from "@sail/shared";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { BrandsView } from "./BrandsView";

/**
 * Settings › Brands: a brand's logo shows beside its name in the list, and the brand's sheet sets it from a file
 * (refused over 100 KB or of another type, before anything is sent) and removes it. A brand without one lists as it
 * always did.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
// A logo with a size: the test DOM reads an image with no width as one that failed to load, as a browser does.
const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIvPg==";
const brand = (id: string, name: string, logo_url: string | null) => ({ id, name, accent_color: null, display_font: null, logo_url, legacy_id: null, archived: false }) as Brand;
const withLogo = brand("b-1", "Juniper Kitchen", LOGO);
const plain = brand("b-2", "Pebble Coffee", null);

async function open(listed: Brand[] = [withLogo, plain]) {
  const sent = stubRegister((method, path, body) => {
    if (method === "PATCH") return { data: { ...withLogo, ...(body as object) }, events: [], warnings: [] };
    if (method === "GET" && path.startsWith("/v1/brands")) return { data: listed, next_cursor: null };
    if (method === "GET") return { data: [], next_cursor: null };
    return undefined;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <BrandsView initialBrands={listed} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent };
}

const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(name))!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const fileInput = () => dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
async function chooseFile(file: File) {
  const input = fileInput();
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(50);
}

test("the list shows a brand's logo beside its name, and nothing in its place for a brand without one", async () => {
  const { view } = await open();
  const logos = row("Juniper Kitchen").querySelectorAll<HTMLImageElement>("img[data-brand-logo]");
  assert.equal(logos.length, 1);
  assert.equal(logos[0]!.getAttribute("src"), LOGO);
  assert.equal(logos[0]!.getAttribute("alt"), "", "decoration: the name says which brand it is");
  assert.equal(row("Pebble Coffee").querySelectorAll("img").length, 0);
  await view.unmount();
});

test("the sheet refuses a logo over 100 KB, or not an image, and keeps the one the brand has", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  assert.equal(dialog().querySelector("img[data-brand-logo]")?.getAttribute("src"), LOGO);
  await chooseFile(new File([new Uint8Array(LOGO_MAX_BYTES + 1)], "big.png", { type: "image/png" }));
  assert.equal(dialog().querySelector('[role="alert"]')?.textContent, "Use an image of 100 KB or less");
  assert.equal(dialog().querySelector("img[data-brand-logo]")?.getAttribute("src"), LOGO);
  await chooseFile(new File(["GIF89a"], "moving.gif", { type: "image/gif" }));
  assert.equal(dialog().querySelector('[role="alert"]')?.textContent, "Use a PNG, JPEG, WebP or SVG image");
  // Saved now, the brand's own logo is not sent again.
  await press(button("Save changes", dialog()));
  await settle(50);
  const patch = sent.filter((s) => s.method === "PATCH").at(-1);
  assert.ok(patch, "the sheet saved");
  assert.equal("logo_url" in (patch.body as object), false);
  await view.unmount();
});

test("a logo is chosen from a file and saved as a data URL, and Remove logo saves none", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  await chooseFile(new File([new Uint8Array(LOGO_MAX_BYTES)], "logo.png", { type: "image/png" }));
  assert.equal(dialog().querySelector('[role="alert"]'), null);
  await press(button("Save changes", dialog()));
  await settle(50);
  const saved = sent.filter((s) => s.method === "PATCH").at(-1)!.body as { logo_url: string };
  assert.match(saved.logo_url, /^data:image\/png;base64,/);

  await press(row("Juniper Kitchen"));
  await press(button("Remove logo", dialog()));
  assert.equal(dialog().querySelector("img[data-brand-logo]"), null);
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.deepEqual((sent.filter((s) => s.method === "PATCH").at(-1)!.body as { logo_url: unknown }).logo_url, null);
  await view.unmount();
});

test("a brand whose old logo no longer passes the check is renamed as is, its logo left as it was", async () => {
  const legacy = brand("b-3", "Old Mill", "http://images.example.com/logo.png");
  const { view, sent } = await open([legacy]);
  await press(row("Old Mill"));
  await type("Name", "Old Mill Bakery", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.equal(dialog()?.querySelector('[role="alert"]') ?? null, null);
  const patch = sent.filter((s) => s.method === "PATCH").at(-1);
  assert.ok(patch, "the sheet saved");
  assert.equal((patch.body as { name: string }).name, "Old Mill Bakery");
  assert.equal("logo_url" in (patch.body as object), false);
  await view.unmount();
});

test("the accent colour's empty field reads Default, never a product's name", async () => {
  const { view } = await open();
  await press(button("Add brand"));
  const accent = [...dialog().querySelectorAll<HTMLInputElement>("input")].find((i) => i.getAttribute("placeholder") !== null && i.className.includes("font-mono"));
  assert.equal(accent?.getAttribute("placeholder"), "Default");
  await view.unmount();
});

test("the background colour is saved as typed, in capitals, and clearing the text puts the default back, as the accent's does", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  const resets = () => [...dialog().querySelectorAll("button")].filter((b) => b.textContent === "Reset");
  assert.equal(resets().length, 0, "no Reset beside either colour");
  await type("Background colour", "#f6f1e7", dialog());
  assert.equal(resets().length, 0);
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.equal((sent.filter((s) => s.method === "PATCH").at(-1)!.body as { background_color: unknown }).background_color, "#F6F1E7");

  await press(row("Juniper Kitchen"));
  await type("Background colour", "", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.equal((sent.filter((s) => s.method === "PATCH").at(-1)!.body as { background_color: unknown }).background_color, null);
  await view.unmount();
});

test("both colours read Default when empty, the background first, and the accent's note sits under the accent", async () => {
  const { view } = await open();
  await press(row("Juniper Kitchen"));
  const field = (label: string) => [...dialog().querySelectorAll("input")].find((i) => i.labels?.[0]?.textContent === label)!;
  assert.equal(field("Background colour").getAttribute("placeholder"), "Default");
  assert.equal(field("Accent colour").getAttribute("placeholder"), "Default");
  await type("Accent colour", "#B4235E", dialog());
  const order = [field("Background colour"), field("Accent colour"), dialog().querySelector("[data-accent-preview]")!];
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, "background, accent, then the accent's note");
  await view.unmount();
});

test("the accent's note judges it against the chosen background and says when the guest app replaces it", async () => {
  const { view } = await open();
  await press(row("Juniper Kitchen"));
  await type("Accent colour", "#1B2A4A", dialog());
  // On the default white page the dark accent stands out: kept, and drawn on white.
  assert.doesNotMatch(dialog().textContent ?? "", /Lost on this background/);
  assert.equal(dialog().querySelector<HTMLElement>("[data-accent-preview]")!.style.background.toLowerCase(), "#1b2a4a");
  // On a navy page it is lost: said, and the preview is the ink's fill the guest app draws instead.
  await type("Background colour", "#14213D", dialog());
  assert.match(dialog().textContent ?? "", /Lost on this background \(1\.\d:1\)\. The guest app uses the text colour instead\./);
  assert.equal(dialog().querySelector<HTMLElement>("[data-accent-preview]")!.style.background.toLowerCase(), "#ededed");
  await view.unmount();
});

test("a background the guest page cannot keep its text hierarchy on is refused under the field, and nothing is sent", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  await type("Background colour", "#777777", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.match(dialog().textContent ?? "", /Pick a lighter or darker colour so text stays readable\./);
  assert.equal(sent.filter((s) => s.method === "PATCH").length, 0);
  await view.unmount();
});

test("a background colour that is not a 6-digit hex is refused under the field, and nothing is sent", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  await type("Background colour", "#fff", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.match(dialog().textContent ?? "", /Use a 6-digit hex colour, like #F6F1E7/);
  assert.equal(sent.filter((s) => s.method === "PATCH").length, 0);
  await view.unmount();
});

test("a brand on a background the rule now refuses is renamed as is: its background is checked only once it is changed", async () => {
  const kept = { ...brand("b-4", "Grey House", null), background_color: "#777777" } as Brand;
  const { view, sent } = await open([kept]);
  await press(row("Grey House"));
  await type("Name", "Grey House Cafe", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  const patch = sent.filter((s) => s.method === "PATCH").at(-1);
  assert.ok(patch, "the sheet saved");
  assert.deepEqual(patch.body, { name: "Grey House Cafe", accent_color: null, background_color: "#777777" });
  // Changed to another refused colour, it is checked.
  await press(row("Grey House"));
  await type("Background colour", "#2E8B57", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.match(dialog().textContent ?? "", /Pick a lighter or darker colour so text stays readable\./);
  assert.equal(sent.filter((s) => s.method === "PATCH").length, 1);
  await view.unmount();
});

test("an accent that fails its button text but is lost on the background does not block the save: the guest app does not use it", async () => {
  const { view, sent } = await open();
  await press(row("Juniper Kitchen"));
  await type("Accent colour", "#777777", dialog());
  assert.ok(button("Save changes", dialog()).hasAttribute("disabled") || button("Save changes", dialog()).getAttribute("aria-disabled") === "true", "on the white page it blocks");
  assert.match(dialog().textContent ?? "", /Text on this colour is hard to read\. Pick a darker colour\./);
  await type("Background colour", "#4A4A4A", dialog());
  assert.match(dialog().textContent ?? "", /Lost on this background/);
  assert.doesNotMatch(dialog().textContent ?? "", /hard to read/);
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.deepEqual(sent.filter((s) => s.method === "PATCH").at(-1)?.body, { name: "Juniper Kitchen", accent_color: "#777777", background_color: "#4A4A4A" });
  await view.unmount();
});

test("a background the register refuses says so once, under the field, not again at the foot of the form", async () => {
  const MESSAGE = "Pick a lighter or darker colour so text stays readable.";
  const { view } = await open();
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    if (request.method === "PATCH") return new Response(JSON.stringify({ code: "validation", message: MESSAGE, details: { field: "background_color" } }), { status: 400, headers: { "content-type": "application/json" } });
    return answer(input, init);
  }) as typeof fetch;
  await press(row("Juniper Kitchen"));
  await type("Background colour", "#F6F1E7", dialog());
  await press(button("Save changes", dialog()));
  await settle(50);
  assert.equal((dialog().textContent ?? "").split(MESSAGE).length - 1, 1);
  const field = [...dialog().querySelectorAll("input")].find((i) => i.labels?.[0]?.textContent === "Background colour")!;
  assert.equal(field.getAttribute("aria-invalid"), "true");
  await view.unmount();
});

test("the list and the sheet judge the accent by the one rule: on the page the guest app draws it on", async () => {
  // #777777 fails 4.5:1 with white or ink text; on #4A4A4A it is lost (2.0:1), so the guest app draws the ink instead.
  const lostOnPage = { ...brand("b-4", "Ash House", null), accent_color: "#777777", background_color: "#4A4A4A" } as Brand;
  const onWhite = { ...brand("b-5", "Grey Cafe", null), accent_color: "#777777", background_color: null } as Brand;
  const { view } = await open([lostOnPage, onWhite]);
  const flagged = (name: string) => /hard to read/.test(row(name).textContent ?? "");
  for (const [name, blocked] of [["Ash House", false], ["Grey Cafe", true]] as const) {
    assert.equal(flagged(name), blocked, `${name} in the list`);
    await press(row(name));
    const save = button("Save changes", dialog());
    assert.equal(save.hasAttribute("disabled") || save.getAttribute("aria-disabled") === "true", blocked, `${name} in the sheet`);
    await press(button("Cancel", dialog()));
    await settle(50);
  }
  await view.unmount();
});

test("the accent's preview is a quiet swatch: a hairline edge, no ring around it", async () => {
  const { view } = await open();
  await press(row("Juniper Kitchen"));
  await type("Accent colour", "#B4235E", dialog());
  const preview = dialog().querySelector<HTMLElement>("[data-accent-preview]")!;
  assert.ok(preview.classList.contains("hairline"));
  assert.doesNotMatch(preview.className, /ring|shadow/);
  assert.doesNotMatch(preview.parentElement!.className, /rounded-full|hairline|ring|shadow/, "no ring of the page colour around it");
  await view.unmount();
});
