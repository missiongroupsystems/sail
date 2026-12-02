import { expect, GUEST, test } from "./fixtures";

/** Stock Sail: the guest app's tab icon is Sail's own (app/icon.svg); head-links.extension.spec.ts checks a brand's. */
test("the guest app's tab icon is Sail's sail", async ({ page, request }) => {
  await page.goto(GUEST);
  const icon = page.locator('head link[rel="icon"]');
  await expect(icon).toHaveCount(1);
  await expect(icon).toHaveAttribute("href", /^\/icon\.svg/);
  const svg = await (await request.get(new URL((await icon.getAttribute("href"))!, GUEST).href)).text();
  expect(svg).toContain('d="M118 392');
});
