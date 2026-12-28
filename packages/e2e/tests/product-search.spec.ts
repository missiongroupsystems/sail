import type { Page } from "@playwright/test";
import { devLocal, expect, SG_ADMIN, shot, test, WEB } from "./fixtures";

/**
 * Menus & sections, "+ Products": the picker's rows read from the left like every other list, name first and price
 * at the right (live check: the text once sat in the middle of its row). Ticked rows go into the section at once.
 */
async function signIn(page: Page) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(SG_ADMIN);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
}

test("the product picker's rows are left-aligned, with the price at the right; ticked ones go into the section", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.goto(`${WEB}/menu/menus`);
  await page.getByRole("button", { name: "Products", exact: true }).first().click();
  const picker = page.getByRole("dialog");
  await picker.getByRole("searchbox", { name: "Search products" }).fill("a");
  const results = picker.getByRole("list", { name: "Products" });
  await expect(results.getByRole("listitem").first()).toBeVisible();
  const rows = await results.getByRole("listitem").evaluateAll((items) =>
    items.map((li) => {
      const box = li.getBoundingClientRect();
      const s = getComputedStyle(li);
      const name = li.querySelector("label")!.getBoundingClientRect();
      const price = li.lastElementChild!.getBoundingClientRect();
      return { label: li.textContent, left: name.left - box.left - parseFloat(s.paddingLeft), right: box.right - parseFloat(s.paddingRight) - price.right };
    }),
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    // The name starts at the row's padding and the price ends at it.
    expect(r.left, `${r.label}: text starts at the left`).toBeLessThanOrEqual(1);
    expect(r.right, `${r.label}: the price ends at the right`).toBeLessThanOrEqual(1);
  }
  await shot(page, test.info().outputPath("menus-product-search.png"));

  // Two ticked: the button counts them, and both land in the section (not saved: the demo menu stays as it is).
  for (const n of [0, 1]) await results.getByRole("listitem").nth(n).locator("label").click();
  await picker.getByRole("button", { name: "Add 2 products" }).click();
  await expect(picker).toBeHidden();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});
