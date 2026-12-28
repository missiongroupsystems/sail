import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, register, settleOrder, shot, test } from "./fixtures";

/**
 * The top of the guest menu: one quiet caption under the header, with the price note, says "Allergens are shown where
 * listed. Please tell staff about any allergy." once, before the first dish; the foot of the menu has no card or line
 * after the last dish, and the last dish clears the order bar. Shots in a phone set to light and to dark.
 */
const LINE = "Allergens are shown where listed. Please tell staff about any allergy.";
const SHOTS = resolve(import.meta.dirname, "..", "screenshots", "guest-allergen-footer");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** Scroll to the very end of the menu and wait for the page to stop there. */
async function toFoot(page: Page) {
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1)).toBe(true);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the allergen line opens the guest menu, with the price note (${colorScheme})`, async ({ browser, watch }) => {
    const { outletId, brandId } = devLocal();
    const table = await freeTable();
    const orderId = crypto.randomUUID();
    await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 1, outlet_id: outletId, brand_id: brandId });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme });
    const page = await context.newPage();
    watch.attach(page);
    try {
      const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
      await page.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
      await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible({ timeout: 120_000 });

      const line = page.getByText(LINE);
      await expect(line).toHaveCount(1);
      // In view on arrival, before the menu's list, with the price note.
      await expect(line).toBeInViewport({ ratio: 1 });
      await expect(line).toContainText(/service charge/);
      expect(await line.evaluate((el) => !el.closest("main"))).toBe(true);
      await shot(page, resolve(SHOTS, `top-${colorScheme}.png`));

      await page.getByRole("button", { name: /^Kopi,/ }).click();
      await page.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add (to order|·)/ }).click();
      const bar = page.getByRole("button", { name: /^Review order, 1 item/ });
      await expect(bar).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await toFoot(page);
      // The order bar's dock floats over the page: at the foot, the last dish ends above the dock's top edge.
      const last = page.locator("main section").last().getByRole("button").last();
      const lastBox = (await last.boundingBox())!;
      const dockTop = await bar.evaluate((el) => el.closest(".fixed")!.getBoundingClientRect().top);
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(dockTop);
      await expect(line).toHaveCount(1);
      await shot(page, resolve(SHOTS, `foot-order-bar-${colorScheme}.png`));
    } finally {
      await context.close();
      await settleOrder(orderId);
    }
  });
}
