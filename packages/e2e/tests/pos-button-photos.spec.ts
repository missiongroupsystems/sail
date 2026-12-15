import type { Locator, Page } from "@playwright/test";
import { API, devLocal, expect, pairAndSignIn, register, SG_ADMIN, shot, signInToken, test } from "./fixtures";

/**
 * Photos on the POS menu buttons, a station's choice that is off by default. A Manager turns them on in edit mode
 * (the grid there follows the switch before Save, and Cancel drops it), saves, and the order screen shows each
 * product's photo, the quiet placeholder for one without (or whose photo cannot be loaded), and a folder glyph on a folder.
 * One tap still adds an item. Turned off again, a button is pixel for pixel what it was. The test photos are solid
 * colours drawn here. Shots go to E2E_SHOTS_DIR, else the test's output folder.
 */
const MANAGER_PIN = "222222";

test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });

type Layout = { id: string; version: number; show_photos: boolean; pages: { id: string; name: string; tiles: { id: string; kind: string; label: string; product_id?: string }[] }[] };
type Product = { id: string; name: string };

const LONG = "Char kway teow with prawns and cockles";

async function stationLayout(): Promise<Layout> {
  const { data } = await register<{ data: { id: string; layout_id: string | null }[] }>("GET", `/v1/outlets/${devLocal().outletId}/stations`);
  const id = data.find((s) => s.id === devLocal().stationId)!.layout_id!;
  return (await register<{ data: Layout }>("GET", `/v1/layouts/${id}`)).data;
}

/** A JPEG of one colour, 800 by 600 (a photo) or 320 by 240 (its small copy). */
const solid = async (page: Page, colour: string, [width, height] = [800, 600]) =>
  Buffer.from(
    (
      await page.evaluate(
        ([c, w, h]) => {
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const g = canvas.getContext("2d")!;
          g.fillStyle = c;
          g.fillRect(0, 0, w, h);
          return canvas.toDataURL("image/jpeg", 0.9);
        },
        [colour, width, height] as const,
      )
    ).split(",")[1]!,
    "base64",
  );

type Image = { url: string; small_url: string | null };
/** The photo, then (unless left out, as an API client may) its small copy named to it, as the back office sends them. */
async function putPhoto(productId: string, bytes: Buffer, small?: Buffer): Promise<Image> {
  const token = await signInToken(API, SG_ADMIN, devLocal().admin_password);
  const send = async (path: string, body: Buffer) => {
    const res = await fetch(`${API}${path}`, { method: "PUT", headers: { "content-type": "image/jpeg", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${token}` }, body: new Uint8Array(body) });
    if (!res.ok) throw new Error(`${path} → ${res.status} ${await res.text()}`);
    return ((await res.json()) as { data: { image: Image } }).data.image;
  };
  const image = await send(`/v1/products/${productId}/image`, bytes);
  return small ? send(`/v1/products/${productId}/image/small?photo=${image.url.split("/").at(-1)}`, small) : image;
}

const path = (name: string) => (process.env.E2E_SHOTS_DIR ? `${process.env.E2E_SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`));
const setTheme = async (page: Page, theme: "day" | "service") => {
  await page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
  // Fills and inks change colour over 120ms: the picture is of the theme, not of the change.
  await page.waitForTimeout(400);
};
const grid = (page: Page) => page.getByRole("list", { name: "Mains", exact: true });
const tileIn = (page: Page, name: RegExp) => grid(page).getByRole("button", { name });
/** What could change a tile's pixels besides its markup: where it is, its state attributes, focus, theme and fonts. */
type TileState = Awaited<ReturnType<typeof tileState>>;
const tileState = (page: Page) =>
  tileIn(page, /^Nasi Lemak/).evaluate((b) => ({
    box: b.getBoundingClientRect().toJSON() as DOMRect,
    html: b.outerHTML,
    active: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
    theme: document.documentElement.dataset.theme ?? "day",
    fonts: document.fonts.status,
    scroll: [window.scrollX, window.scrollY],
    animations: document.getAnimations().map((a) => `${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName ?? "?"} on ${((a.effect as KeyframeEffect | null)?.target as Element | null)?.getAttribute("aria-label") ?? ((a.effect as KeyframeEffect | null)?.target as Element | null)?.tagName}`),
  }));
const photosSwitch = (page: Page) => page.locator("label").filter({ hasText: /^Show photos$/ });

async function openEditor(page: Page) {
  const edit = page.getByRole("menuitem", { name: /Edit buttons/ });
  await expect(async () => {
    if (!(await edit.isVisible())) await page.getByRole("button", { name: /Open user menu/ }).click();
    await expect(edit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await edit.click();
  await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
}

/** Every photo in the grid has arrived (or fallen back), so a shot shows what a person sees. */
const settled = (scope: Locator) =>
  expect.poll(() => scope.locator("img").evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)), { timeout: 15_000 }).toBe(true);

test("POS: a manager turns photos on for the station's buttons, one tap still adds, and off is as before", async ({ page, watch }) => {
  test.setTimeout(300_000);
  const original = await stationLayout();
  // The station's own buttons name the products: another brand can have a product of the same name.
  const mains = original.pages.find((pg) => pg.name === "Mains")!.tiles;
  const byName = (n: string): Product => ({ id: mains.find((t) => t.label === n)!.product_id!, name: n });
  const [laksa, mee, hokkien, chicken, ckt] = ["Laksa", "Mee Goreng", "Hokkien Mee", "Chicken Rice", "Char Kway Teow"].map(byName);
  // One drink has a photo too: the Drinks page is a folder beside product buttons, nearly all without a photo.
  const drinks = original.pages.find((pg) => pg.name === "Drinks")!.tiles;
  const kopiPeng: Product = { id: drinks.find((t) => t.label === "Kopi Peng")!.product_id!, name: "Kopi Peng" };
  const withPhotos = [laksa!, mee!, hokkien!, chicken!, kopiPeng];
  // Mee Goreng's photo cannot be fetched (the register is busy, or the device offline): its button falls back.
  watch.allow({ status: 503, url: new RegExp(`/v1/products/${mee!.id}/image/`), why: "the photo this test makes unreachable on purpose" });
  await page.route(new RegExp(`/v1/products/${mee!.id}/image/`), (r) => r.fulfill({ status: 503, body: "" }));
  const images = new Map<string, Image>();
  const photoRequests: string[] = [];
  page.on("request", (r) => void (/\/v1\/products\/[^/]+\/image\//.test(r.url()) && photoRequests.push(new URL(r.url()).pathname)));
  try {
    await test.step("set up: three photos and one that will not load, a long sold-out name", async () => {
      await page.goto("about:blank");
      const colours = ["#c8743a", "#5b7f4a", "#9a3b33", "#d9c27a", "#6b4a32"];
      // Hokkien Mee's photo has no small copy (saved before there were small copies): its button loads the photo itself.
      for (const [i, p] of withPhotos.entries()) images.set(p.id, await putPhoto(p.id, await solid(page, colours[i]!), p === hokkien ? undefined : await solid(page, colours[i]!, [320, 240])));
      expect(images.get(laksa!.id)!.small_url).toMatch(/\/image\/[0-9a-f]{16}$/);
      expect(images.get(hokkien!.id)!.small_url).toBeNull();
      await register("POST", "/v1/stock/sold-out", { outlet_id: devLocal().outletId, product_id: ckt!.id, until: "indefinite" });
      const pages = original.pages.map((pg) => ({ ...pg, tiles: pg.tiles.map((t) => (t.product_id === ckt!.id ? { ...t, label: LONG } : t)) }));
      await register("PATCH", `/v1/layouts/${original.id}`, { pages, expected_version: original.version });
    });

    let before: Buffer;
    let beforeState: TileState;
    await test.step("off by default: the order screen is text and colour, as today", async () => {
      expect((await stationLayout()).show_photos).toBe(false);
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
      await expect(tileIn(page, /^Laksa/)).toBeVisible();
      await expect(grid(page).locator("img, [data-photo-placeholder]")).toHaveCount(0);
      await shot(page, path("photos-1-off-day"));
      before = await tileIn(page, /^Nasi Lemak/).screenshot();
      beforeState = await tileState(page);
    });

    await test.step("in edit mode the switch shows photos at once, and Cancel drops it", async () => {
      await openEditor(page);
      await expect(page.getByRole("switch", { name: "Show photos" })).not.toBeChecked();
      await photosSwitch(page).click();
      await expect(page.getByRole("switch", { name: "Show photos" })).toBeChecked();
      await expect(grid(page).locator("img")).toHaveCount(4);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      await expect(grid(page).locator("img, [data-photo-placeholder]")).toHaveCount(0);
    });

    await test.step("a Manager turns photos on and saves", async () => {
      await openEditor(page);
      await photosSwitch(page).click();
      await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
      await settled(grid(page));
      await setTheme(page, "day");
      await shot(page, path("photos-4-editor-switch-day"));
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      expect((await stationLayout()).show_photos).toBe(true);
    });

    await test.step("the order screen shows photos, placeholders, and every tile one height", async () => {
      for (const name of [/^Laksa/, /^Hokkien Mee/, /^Chicken Rice/]) await expect(tileIn(page, name).locator("img")).toHaveCount(1);
      // A button loads the photo's small copy; one with none (Hokkien Mee) loads the photo itself.
      const laksaImage = images.get(laksa!.id)!;
      await expect(tileIn(page, /^Laksa/).locator("img")).toHaveAttribute("src", new RegExp(`${laksaImage.small_url}$`));
      await expect(tileIn(page, /^Hokkien Mee/).locator("img")).toHaveAttribute("src", new RegExp(`${images.get(hokkien!.id)!.url}$`));
      await expect.poll(() => photoRequests).toContain(laksaImage.small_url);
      expect(photoRequests).not.toContain(laksaImage.url);
      // No photo, and a photo that cannot be loaded (tried twice), both show the quiet placeholder.
      await expect(tileIn(page, /^Nasi Lemak/).locator("[data-photo-placeholder]")).toHaveCount(1);
      await expect(tileIn(page, /^Mee Goreng/).locator("[data-photo-placeholder]")).toHaveCount(1, { timeout: 10_000 });
      await settled(grid(page));
      const heights = await grid(page).getByRole("button").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights)).toEqual(new Set([140]));
      // The photo is drawn at the band's size whatever the photo's own.
      const img = await tileIn(page, /^Laksa/).locator("img").boundingBox();
      expect(Math.round(img!.height)).toBe(56);
      const long = tileIn(page, new RegExp(`^${LONG}`));
      await expect(long).toContainText("Sold out");
      await shot(page, path("photos-2-on-day"));
      await shot(long, path("photos-5-long-sold-out-day"));
      await setTheme(page, "service");
      await shot(page, path("photos-3-on-service"));
      await setTheme(page, "day");
    });

    await test.step("a folder beside product buttons, most without a photo: one band, one height", async () => {
      await page.getByRole("navigation", { name: "Menu sections" }).getByRole("button", { name: "Drinks", exact: true }).click();
      const list = page.getByRole("list", { name: "Drinks", exact: true });
      await expect(list.getByRole("button", { name: /^Hot, folder/ }).locator("[data-folder-band]")).toHaveCount(1);
      await expect(list.locator("img")).toHaveCount(1);
      await settled(list);
      const heights = await list.getByRole("button").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights)).toEqual(new Set([140]));
      await shot(page, path("photos-6-folder-mostly-photoless-day"));
      await setTheme(page, "service");
      await shot(page, path("photos-7-folder-mostly-photoless-service"));
      await setTheme(page, "day");
      await page.getByRole("navigation", { name: "Menu sections" }).getByRole("button", { name: "Mains", exact: true }).click();
      await expect(tileIn(page, /^Laksa/)).toBeVisible();
    });

    await test.step("one tap adds an item, as with photos off", async () => {
      await tileIn(page, /^Chicken Rice/).tap();
      await expect(tileIn(page, /^Chicken Rice/)).toHaveAttribute("aria-label", /1 on the order/);
    });

    await test.step("turned off again, a button is pixel for pixel what it was", async () => {
      await openEditor(page);
      await photosSwitch(page).click();
      await expect(grid(page).locator("img, [data-photo-placeholder]")).toHaveCount(0);
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      expect((await stationLayout()).show_photos).toBe(false);
      await expect(grid(page).locator("img, [data-photo-placeholder]")).toHaveCount(0);
      const after = await tileIn(page, /^Nasi Lemak/).screenshot();
      if (!after.equals(before!)) {
        // CI has failed here where no local run has: the two pictures and what the page said at each go to the log.
        const afterState = await tileState(page);
        await test.info().attach("tile before", { body: before!, contentType: "image/png" });
        await test.info().attach("tile after", { body: after, contentType: "image/png" });
        console.log(`PHOTOS-OFF-DIFF ${JSON.stringify({ before: beforeState!, after: afterState, beforePng: before!.toString("base64"), afterPng: after.toString("base64") })}`);
      }
      expect(after.equals(before!)).toBe(true);
    });
  } finally {
    const now = await stationLayout();
    await register("PATCH", `/v1/layouts/${now.id}`, { pages: original.pages, show_photos: false, expected_version: now.version });
    await register("POST", "/v1/stock/restore", { outlet_id: devLocal().outletId, product_id: ckt!.id });
    for (const p of withPhotos) await register("DELETE", `/v1/products/${p.id}/image`, {});
  }
});
