import type { Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, register, SG_ADMIN, settleOrder, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * A product's photo, end to end: an Admin chooses a file on the product form, adjusts it in the editor and saves; the
 * register keeps only the cropped, shrunk copy; the guest sees it on the dish's menu row and across the top of its
 * sheet. The test photo is drawn here: plain coloured shapes on a canvas.
 */

/** Wait for a sheet or dialog to finish moving in, so the shot shows it as a person sees it. */
const still = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));

/** A 2400 by 1800 PNG of a plate on a table: a warm background, a pale circle, a green and a red shape. */
async function drawnPhoto(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 2400;
    c.height = 1800;
    const g = c.getContext("2d")!;
    g.fillStyle = "#c9773b";
    g.fillRect(0, 0, 2400, 1800);
    g.fillStyle = "#f3efe6";
    g.beginPath();
    g.arc(1200, 900, 700, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#3f8f4a";
    g.fillRect(900, 650, 420, 300);
    g.fillStyle = "#c23b2a";
    g.beginPath();
    g.arc(1420, 1060, 190, 0, Math.PI * 2);
    g.fill();
    return c.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

const setTheme = (page: Page, dark: boolean) =>
  page.evaluate((d) => {
    if (d) document.documentElement.dataset.theme = "service";
    else delete document.documentElement.dataset.theme;
  }, dark);

test("an Admin adds a photo through the editor and the guest sees it on the menu row and the dish's sheet", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();
  const [laksa] = (await register<{ data: { id: string; name: string; image: unknown }[] }>("GET", "/v1/products?q=Laksa")).data.filter((p) => p.name === "Laksa");
  expect(laksa).toBeTruthy();
  // A photo left by an earlier run would make this one a replacement.
  if (laksa!.image) await register("DELETE", `/v1/products/${laksa!.id}/image`, {});
  try {
    await test.step("the product form takes a photo through the editor", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/menu/products");
      await expect(async () => {
        await page.getByRole("searchbox", { name: "Search products" }).fill("Laksa");
        await expect(page.getByRole("row", { name: /Laksa/ })).toHaveCount(1, { timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
      await page.getByRole("row", { name: /Laksa/ }).click();
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      const field = sheet.getByRole("group", { name: "Photo", exact: true });
      await expect(field.getByRole("button", { name: "Add photo" })).toBeVisible();

      await field.locator('input[type="file"]').setInputFiles({ name: "laksa.png", mimeType: "image/png", buffer: await drawnPhoto(page) });
      const editor = page.getByRole("dialog", { name: "Adjust photo" });
      await expect(editor).toBeVisible();
      const shape = editor.getByRole("group", { name: "Shape" });
      await expect(shape.getByRole("button", { name: "4:3" })).toHaveAttribute("aria-pressed", "true");

      // Zoom in with the slider's keys and the + key, then drag the plate towards the middle.
      const frame = editor.getByRole("group", { name: "Photo position" });
      await frame.focus();
      await page.keyboard.press("+");
      await page.keyboard.press("+");
      const slider = editor.getByRole("slider", { name: "Zoom" });
      await expect.poll(async () => Number(await slider.getAttribute("aria-valuenow") ?? (await slider.inputValue()))).toBeGreaterThan(1.2);
      const box = (await frame.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 - 30, { steps: 6 });
      await page.mouse.up();
      await expect(frame.locator("img")).toBeVisible();
      await still(page);
      await shot(editor, test.info().outputPath("photo-editor-light.png"));
      await setTheme(page, true);
      await still(page);
      await shot(editor, test.info().outputPath("photo-editor-dark.png"));
      await setTheme(page, false);

      await editor.getByRole("button", { name: "Done" }).click();
      await expect(editor).toBeHidden();
      const preview = field.locator("img");
      await expect(preview).toBeVisible();
      await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1600);
      await expect(field.getByRole("button", { name: "Replace" })).toBeVisible();
      await expect(field.getByRole("button", { name: "Remove" })).toBeVisible();
      await still(page);
      await shot(sheet, test.info().outputPath("photo-product-form.png"));

      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      const saved = await register<{ data: { image: { url: string; width: number; height: number } | null } }>("GET", `/v1/products/${laksa!.id}`);
      expect(saved.data.image).toMatchObject({ width: 1600, height: 1200 });
      // Only the crop reached the register: small, and WebP or JPEG.
      const served = await page.request.get(`${WEB}/api${saved.data.image!.url}`);
      expect(served.status()).toBe(200);
      expect(served.headers()["content-type"]).toMatch(/^image\/(webp|jpeg)$/);
      expect((await served.body()).length).toBeLessThanOrEqual(400 * 1024);
      // The products list shows a small thumbnail in the row.
      const thumb = page.getByRole("row", { name: /Laksa/ }).locator("img");
      await expect(thumb).toBeVisible();
      await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1600);
      await still(page);
      await shot(page, test.info().outputPath("photo-products-list.png"));
    });

    await test.step("the guest sees it on the menu row and across the top of the dish's sheet", async () => {
      const table = await freeTable();
      const orderId = crypto.randomUUID();
      await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
      watch.attach(phone);
      try {
        const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
        await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
        const row = phone.getByRole("button", { name: /^Laksa,/ });
        const thumb = row.locator("img");
        await thumb.scrollIntoViewIfNeeded();
        await expect(thumb).toHaveAttribute("loading", "lazy");
        await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1600);
        expect(await thumb.boundingBox()).toMatchObject({ width: 64, height: 64 });
        // A dish with no photo is the row it always was.
        await expect(phone.getByRole("button", { name: /^Kopi,/ }).locator("img")).toHaveCount(0);
        await shot(phone, test.info().outputPath("photo-guest-menu-row.png"));

        await row.click();
        const sheet = phone.getByRole("dialog", { name: "Laksa" });
        const photo = sheet.locator("img").first();
        await expect(photo).toBeVisible();
        await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1600);
        // Read once the sheet has stopped sliding in, both boxes in one go.
        await still(phone);
        const boxes = await photo.evaluate((img) => {
          const box = img.closest('[role="dialog"]')!.getBoundingClientRect();
          const own = img.getBoundingClientRect();
          return { sheet: { y: Math.round(box.y), width: Math.round(box.width) }, photo: { y: Math.round(own.y), width: Math.round(own.width) } };
        });
        expect(boxes.photo, "across the top of the sheet").toEqual(boxes.sheet);
        await shot(phone, test.info().outputPath("photo-guest-sheet.png"));
      } finally {
        await phone.close();
        await settleOrder(orderId);
      }
    });
  } finally {
    await register("DELETE", `/v1/products/${laksa!.id}/image`, {});
  }
});
