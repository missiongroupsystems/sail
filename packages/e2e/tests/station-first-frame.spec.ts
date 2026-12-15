import { expect, test, WEB } from "./fixtures";

/**
 * The back office's Service choice is a cookie the root layout paints on <html>. A POS or kitchen display in the same
 * browser paints its own stored theme (sail.pos.theme, Day when none) from the first frame, not the back office's.
 */
const FIRST_FRAME = `window.__firstFrame = undefined; requestAnimationFrame(() => { window.__firstFrame = document.documentElement.getAttribute("data-theme"); });`;

for (const path of ["/pos", "/kds"]) {
  test(`${path}: a fresh station paints Day from the first frame though the back office chose Service`, async ({ page, context }) => {
    await context.addCookies([{ name: "sail_theme", value: "service", url: WEB }]);
    await context.addInitScript(FIRST_FRAME);
    await page.goto(`${WEB}${path}`, { waitUntil: "commit" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __firstFrame?: string | null }).__firstFrame)).toBe(null);
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  });

  test(`${path}: a station set to Service paints Service from the first frame`, async ({ page, context }) => {
    await context.addInitScript(() => localStorage.setItem("sail.pos.theme", JSON.stringify({ state: { mode: "service", serviceFrom: null }, version: 1 })));
    await context.addInitScript(FIRST_FRAME);
    await page.goto(`${WEB}${path}`, { waitUntil: "commit" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __firstFrame?: string | null }).__firstFrame)).toBe("service");
  });
}
