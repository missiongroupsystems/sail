import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, register, settleOrder, SG_ADMIN, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * A brand's background colour for the guest app: set in the brand's sheet in the back office, beside the accent, and
 * the guest's menu, item sheet and basket drawn on it, with the text, the fills and the order bar still readable. A
 * brand without one keeps the white page. Shots for the pull request go to screenshots/feat/guest-background-colour/:
 * "before" is the default look, "after" each background.
 */
const { outletId, brandId, admin_password } = devLocal();
const SHOTS = resolve(import.meta.dirname, "..", "screenshots", "feat", "guest-background-colour");
const DARK = "#14213D";
const LIGHT = "#F6F1E7";

/** Wait for a sheet to finish sliding in, so the shot shows it as a person sees it. */
const still = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));

/** WCAG contrast of two computed colours (opaque `rgb(...)`). */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
const colours = (el: Locator) => el.evaluate((e) => ({ color: getComputedStyle(e).color, background: getComputedStyle(e).backgroundColor }));
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

test("a brand's background colour is set in the back office and the guest app is drawn on it, readable", async ({ browser, page }) => {
  test.setTimeout(420_000);
  const brand = (await register<{ data: { id: string; name: string; accent_color: string | null; background_color: string | null }[] }>("GET", "/v1/brands")).data.find((b) => b.id === brandId)!;
  expect(brand.background_color).toBeNull();
  const orders: string[] = [];
  try {
    await test.step("the back office: Background colour sits under the accent, Default until set, with Reset once it is", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInBackOffice(page, SG_ADMIN, admin_password, "/settings/brands");
      await page.getByRole("grid").getByRole("row", { name: new RegExp(brand.name) }).first().click();
      const sheet = page.getByRole("dialog", { name: brand.name });
      const field = sheet.getByRole("textbox", { name: "Background colour", exact: true });
      await expect(field).toHaveValue("");
      await expect(field).toHaveAttribute("placeholder", "Default");
      await expect(sheet.getByRole("button", { name: "Reset" })).toHaveCount(0);
      await still(page);
      await shot(sheet, resolve(SHOTS, "office-brand-before.png"));
      await field.fill(DARK.toLowerCase());
      await expect(sheet.getByRole("button", { name: "Reset" })).toBeVisible();
      await shot(sheet, resolve(SHOTS, "office-brand-after.png"));
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(async () => (await register<{ data: { id: string; background_color: string | null }[] }>("GET", "/v1/brands")).data.find((b) => b.id === brandId)?.background_color).toBe(DARK);
    });

    for (const [name, background] of [["before", null], ["after-dark", DARK], ["after-light", LIGHT]] as const) {
      await test.step(`the guest app, ${background ?? "default"}: menu, item sheet and basket`, async () => {
        await register("PATCH", `/v1/brands/${brandId}`, { background_color: background });
        const table = await freeTable();
        const orderId = crypto.randomUUID();
        await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
        orders.push(orderId);
        const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try {
          const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
          await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
          const dish = phone.getByRole("button", { name: /^Laksa,/ });
          await expect(dish).toBeVisible();
          const column = phone.locator("body > div").first();
          // The page takes the background, or stays white; a light background keeps Day, a dark one reads in Service.
          await expect.poll(async () => (await colours(column)).background).toBe(background ? rgb(background) : "rgb(255, 255, 255)");
          expect(await phone.evaluate(() => document.documentElement.dataset.theme ?? null)).toBe(background === DARK ? "service" : null);
          const pageBg = (await colours(column)).background;
          // The dish's name and its secondary line read at 4.5:1 on it.
          for (const text of [dish.locator(".font-display").first(), dish.locator(".text-ink-3, .text-ink-2").first()]) {
            const { color } = await colours(text);
            expect(contrast(color, pageBg), `text ${color} on ${pageBg}`).toBeGreaterThanOrEqual(4.5);
          }
          await still(phone);
          await shot(phone, resolve(SHOTS, `guest-menu-${name}.png`));

          await dish.click();
          const sheet = phone.getByRole("dialog", { name: "Laksa" });
          await expect(sheet).toBeVisible();
          await still(phone);
          await shot(phone, resolve(SHOTS, `guest-item-sheet-${name}.png`));
          await sheet.getByRole("button", { name: /^Add (to order|·)/ }).click();
          await expect(sheet).toBeHidden();

          // The order bar stands out from the page (3:1, a control's edge) and its label reads on it (4.5:1).
          const bar = phone.getByRole("button", { name: /^View your order, 1 item/ });
          await expect(bar).toBeVisible();
          const barColours = await colours(bar);
          expect(contrast(barColours.background, pageBg), `order bar ${barColours.background} on ${pageBg}`).toBeGreaterThanOrEqual(3);
          expect(contrast(barColours.color, barColours.background), `order bar label ${barColours.color} on ${barColours.background}`).toBeGreaterThanOrEqual(4.5);
          await still(phone);
          await shot(phone, resolve(SHOTS, `guest-menu-bar-${name}.png`));
          await bar.click();
          await expect(phone.getByRole("button", { name: /^Send/ }).first()).toBeVisible();
          await still(phone);
          await shot(phone, resolve(SHOTS, `guest-basket-${name}.png`));
        } finally {
          await phone.close();
        }
      });
    }
  } finally {
    await register("PATCH", `/v1/brands/${brandId}`, { background_color: null });
    for (const id of orders) await settleOrder(id).catch(() => undefined);
  }
});
