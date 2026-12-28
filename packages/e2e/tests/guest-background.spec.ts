import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, register, settleOrder, SG_ADMIN, signInBackOffice, test } from "./fixtures";

/**
 * A brand's background colour for the guest app: set in the brand's sheet in the back office, above the accent (a mid
 * tone is refused under the field), and the guest's menu, item sheet and basket drawn on it, with the text, the fills,
 * the disabled control, the toast and the order bar still readable, and the phone's browser bar in the page colour. A
 * brand without one keeps the white page. Shots for the pull request go to screenshots/feat/guest-background-colour/:
 * "before" is the default look, "after" each background; the development badge is hidden in them.
 */
const { outletId, brandId, admin_password } = devLocal();
const SHOTS = resolve(import.meta.dirname, "..", "screenshots", "feat", "guest-background-colour");
const DARK = "#14213D";
const LIGHT = "#F6F1E7";
/** A deep brand colour: forest green, white text on it at 7.55:1. */
const FOREST = "#2C5F2D";
const ACCENT = "#B4235E";
type Link = { id: string; channel: string; outlet_id: string; brand_id: string; service_requests: string[] };

/** A shot without the development server's badge, which is not part of the page. */
const snap = (target: Page | Locator, file: string) => target.screenshot({ path: resolve(SHOTS, file), caret: "initial", style: "nextjs-portal { display: none !important; }" });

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
  test.setTimeout(600_000);
  const brand = (await register<{ data: { id: string; name: string; accent_color: string | null; background_color: string | null }[] }>("GET", "/v1/brands")).data.find((b) => b.id === brandId)!;
  expect(brand.background_color).toBeNull();
  const link = (await register<{ data: Link[] }>("GET", "/v1/channel-links")).data.find((l) => l.channel === "scan_to_order" && l.outlet_id === outletId)!;
  const orders: string[] = [];
  try {
    await register("PATCH", `/v1/channel-links/${link.id}`, { service_requests: ["Water"] });
    await test.step("the back office: Background colour above the accent, Default until set, no Reset; a mid tone refused; the accent judged on the page", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInBackOffice(page, SG_ADMIN, admin_password, "/settings/brands");
      await page.getByRole("grid").getByRole("row", { name: new RegExp(brand.name) }).first().click();
      const sheet = page.getByRole("dialog", { name: brand.name });
      const field = sheet.getByRole("textbox", { name: "Background colour", exact: true });
      const accent = sheet.getByRole("textbox", { name: "Accent colour", exact: true });
      await expect(field).toHaveValue("");
      await expect(field).toHaveAttribute("placeholder", "Default");
      await expect(accent).toHaveAttribute("placeholder", "Default");
      await expect(sheet.getByRole("button", { name: "Reset" })).toHaveCount(0);
      await still(page);
      await snap(sheet, "office-brand-before.png");
      await field.fill("#777777");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet.getByText("Pick a lighter or darker colour so text stays readable.")).toBeVisible();
      await snap(sheet, "office-brand-refused.png");
      await field.fill(DARK.toLowerCase());
      await accent.fill(ACCENT);
      await expect(sheet.getByText(/^Lost on this background \(\d\.\d:1\)\. The guest app uses the text colour instead\.$/)).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Reset" })).toHaveCount(0);
      await snap(sheet, "office-brand-after.png");
      await accent.fill(brand.accent_color ?? "");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(async () => (await register<{ data: { id: string; background_color: string | null }[] }>("GET", "/v1/brands")).data.find((b) => b.id === brandId)?.background_color).toBe(DARK);
    });

    const runs = [
      { name: "before", background: null, accent: null },
      { name: "after-dark", background: DARK, accent: null },
      { name: "after-light", background: LIGHT, accent: null },
      { name: "after-dark-accent", background: DARK, accent: ACCENT },
      { name: "after-light-accent", background: LIGHT, accent: ACCENT },
      { name: "after-forest", background: FOREST, accent: null },
    ] as const;
    for (const { name, background, accent } of runs) {
      await test.step(`the guest app, ${background ?? "default"} with ${accent ?? "no"} accent: menu, item sheet, basket`, async () => {
        await register("PATCH", `/v1/brands/${brandId}`, { background_color: background, accent_color: accent });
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
          const pageHex = background ?? "#FFFFFF";
          // The page takes the background, or stays white; a light background keeps Day, a dark one reads in Service;
          // the phone's browser bar takes the page colour.
          await expect.poll(async () => (await colours(column)).background).toBe(rgb(pageHex));
          expect(await phone.evaluate(() => document.documentElement.dataset.theme ?? null)).toBe(background === DARK || background === FOREST ? "service" : null);
          await expect(phone.locator('meta[name="theme-color"]')).toHaveAttribute("content", pageHex.toLowerCase());
          const pageBg = (await colours(column)).background;
          // On the light page the ink is Day's own, unchanged.
          if (background === LIGHT) expect((await colours(phone.locator("h1").first())).color).toBe("rgb(13, 13, 13)");
          // The dish's name at 7:1, its secondary line at 4.5:1.
          expect(contrast((await colours(dish.locator(".font-display").first())).color, pageBg)).toBeGreaterThanOrEqual(7);
          expect(contrast((await colours(dish.locator(".text-ink-3, .text-ink-2").first())).color, pageBg)).toBeGreaterThanOrEqual(4.5);
          await still(phone);
          await snap(phone, `guest-menu-${name}.png`);

          await dish.click();
          const sheet = phone.getByRole("dialog", { name: "Laksa" });
          await expect(sheet).toBeVisible();
          await still(phone);
          // The sheet is the page colour; its title reads at 7:1; the disabled "fewer" key is faint but seen.
          const sheetBg = (await colours(sheet.locator("xpath=ancestor-or-self::*[contains(@class,'rounded-t-3xl')][1]"))).background;
          expect(sheetBg).toBe(pageBg);
          expect(contrast((await colours(sheet.getByRole("heading", { name: "Laksa" }))).color, sheetBg)).toBeGreaterThanOrEqual(7);
          const fewer = sheet.getByRole("button", { name: /^Decrease/ });
          await expect(fewer).toBeDisabled();
          const key = await colours(fewer);
          const keyBg = key.background === "rgba(0, 0, 0, 0)" ? sheetBg : key.background;
          expect(contrast(key.color, keyBg), `disabled ${key.color} on ${keyBg}`).toBeGreaterThanOrEqual(1.8);
          // On the forest page only the menu is shot; the checks run on every screen.
          const shoot = name !== "after-forest";
          if (shoot) await snap(phone, `guest-item-sheet-${name}.png`);
          if (name === "before" || name === "after-dark") await snap(fewer.locator("xpath=../.."), `guest-disabled-${name}.png`);
          const add = sheet.getByRole("button", { name: /^Add (to order|·)/ });
          const addColours = await colours(add);
          expect(contrast(addColours.background, sheetBg), `add ${addColours.background} on ${sheetBg}`).toBeGreaterThanOrEqual(3);
          expect(contrast(addColours.color, addColours.background)).toBeGreaterThanOrEqual(4.5);
          await add.click();
          await expect(sheet).toBeHidden();

          // The order bar stands out from the page (3:1, a control's edge) and its label reads on it (4.5:1). An accent
          // lost on the page (under 3:1) gives its fill to the ink; one that stands out is kept.
          const bar = phone.getByRole("button", { name: /^Review order, 1 item/ });
          await expect(bar).toBeVisible();
          const barColours = await colours(bar);
          expect(contrast(barColours.background, pageBg), `order bar ${barColours.background} on ${pageBg}`).toBeGreaterThanOrEqual(3);
          expect(contrast(barColours.color, barColours.background), `order bar label ${barColours.color} on ${barColours.background}`).toBeGreaterThanOrEqual(4.5);
          if (name === "after-dark-accent") expect(barColours.background).toBe(rgb("#EDEDED"));
          if (name === "after-light-accent") expect(barColours.background).toBe(rgb(ACCENT));
          await still(phone);
          if (shoot) await snap(phone, `guest-menu-bar-${name}.png`);
          await bar.click();
          const send = phone.getByRole("button", { name: /^Send/ }).first();
          await expect(send).toBeVisible();
          // The basket is drawn on the page colour too, its Send button standing out from it.
          expect((await colours(column)).background).toBe(pageBg);
          const sendColours = await colours(send);
          expect(contrast(sendColours.background, pageBg)).toBeGreaterThanOrEqual(3);
          expect(contrast(sendColours.color, sendColours.background)).toBeGreaterThanOrEqual(4.5);
          await still(phone);
          if (shoot) await snap(phone, `guest-basket-${name}.png`);

          if (name === "after-dark") {
            // A request's confirmation on the dark page: "Sent" under its row, in the sheet, and its words read on it.
            await phone.getByRole("button", { name: "Back to the menu" }).first().click();
            await phone.getByRole("button", { name: "Call staff" }).click();
            const requests = phone.getByRole("dialog", { name: "Call staff" });
            await requests.getByRole("button", { name: /Water/ }).click();
            const sent = requests.getByText("Sent", { exact: true });
            await expect(sent).toBeVisible();
            const t = await colours(sent);
            // The first painted background behind the line: the sheet's own.
            const sheetBg = await sent.evaluate((e) => {
              for (let n: Element | null = e; n; n = n.parentElement) {
                const bg = getComputedStyle(n).backgroundColor;
                if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return bg;
              }
              return "rgb(255, 255, 255)";
            });
            expect(contrast(t.color, sheetBg), `sent ${t.color} on ${sheetBg}`).toBeGreaterThanOrEqual(4.5);
            await still(phone);
            await snap(phone, "guest-request-sent-after-dark.png");
          }
        } finally {
          await phone.close();
        }
      });
    }
  } finally {
    await register("PATCH", `/v1/brands/${brandId}`, { background_color: null, accent_color: brand.accent_color });
    await register("PATCH", `/v1/channel-links/${link.id}`, { service_requests: link.service_requests });
    for (const id of orders) await settleOrder(id).catch(() => undefined);
  }
});
