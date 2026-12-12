import type { Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, pairAndSignIn, register, SG_ADMIN, settleOrder, shot, signInBackOffice, test } from "./fixtures";

/**
 * A dish's allergens, set in the back office with one tap each, read on the guest's item sheet and on the POS sheet an
 * item is added from, as one "Contains" line.
 */
const CASHIER_PIN = "333333";

/** Wait for a sheet to finish sliding in, so the shot shows it as a person sees it. */
const still = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));

test("allergens set on a product show on the guest's item sheet and the POS sheet", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();
  const [laksa] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Laksa")).data.filter((p) => p.name === "Laksa");
  expect(laksa).toBeTruthy();
  try {
    await test.step("the back office sets Milk and Eggs on Laksa", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/menu/products");
      await expect(async () => {
        await page.getByRole("searchbox", { name: "Search products" }).fill("Laksa");
        await expect(page.getByRole("row", { name: /Laksa/ })).toHaveCount(1, { timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
      await page.getByRole("row", { name: /Laksa/ }).click();
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      const allergens = sheet.getByRole("toolbar", { name: "Allergens" });
      await expect(allergens.getByRole("button")).toHaveCount(14);
      await allergens.getByRole("button", { name: "Milk" }).click();
      await allergens.getByRole("button", { name: "Eggs" }).click();
      await expect(allergens.getByRole("button", { name: "Milk" })).toHaveAttribute("aria-pressed", "true");
      await expect(allergens.getByRole("button", { name: "Gluten" })).toHaveAttribute("aria-pressed", "false");
      await allergens.scrollIntoViewIfNeeded();
      await still(page);
      await shot(sheet, test.info().outputPath("allergens-product-form.png"));
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      const saved = await register<{ data: { allergens: string[] } }>("GET", `/v1/products/${laksa!.id}`);
      expect(saved.data.allergens).toEqual(["eggs", "milk"]);
    });

    await test.step("the guest's item sheet says what the dish contains", async () => {
      const table = await freeTable();
      const orderId = crypto.randomUUID();
      await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
      watch.attach(phone);
      try {
        const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
        await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
        await phone.getByRole("button", { name: /^Laksa,/ }).click();
        const sheet = phone.getByRole("dialog", { name: "Laksa" });
        await expect(sheet.getByText("Contains: Eggs, Milk", { exact: true })).toBeVisible();
        await still(phone);
        await shot(phone, test.info().outputPath("allergens-guest-sheet.png"));
        // A dish with none says nothing.
        await sheet.getByRole("button", { name: "Close", exact: true }).click();
        await phone.getByRole("button", { name: /^Kopi,/ }).click();
        await expect(phone.getByRole("dialog", { name: "Kopi" })).toBeVisible();
        await expect(phone.getByRole("dialog", { name: "Kopi" }).getByText(/^Contains:/)).toHaveCount(0);
      } finally {
        await phone.close();
        await settleOrder(orderId);
      }
    });

    await test.step("the POS sheet an item is added from says the same", async () => {
      await page.setViewportSize({ width: 1180, height: 820 });
      await pairAndSignIn(page, CASHIER_PIN);
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
      await page.getByRole("button", { name: /^Laksa,/ }).click();
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      await expect(sheet.getByText("Contains: Eggs, Milk", { exact: true })).toBeVisible();
      await still(page);
      await shot(page, test.info().outputPath("allergens-pos-sheet.png"));
    });
  } finally {
    await register("PATCH", `/v1/products/${laksa!.id}`, { allergens: [] });
  }
});
