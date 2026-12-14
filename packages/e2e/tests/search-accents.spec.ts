import type { Page } from "@playwright/test";
import { devLocal, expect, pairAndSignIn, register, SG_ADMIN, shot, signInBackOffice, test } from "./fixtures";

/**
 * Search leaves accents and case out: "creme brulee" finds "Crème brûlée", and "CRÈME" finds "Creme caramel" too. The
 * POS searches its menu in the browser; the back office's products list asks the register.
 */
const MANAGER_PIN = "222222";
const tag = crypto.randomUUID().slice(0, 6);
const names = { brulee: `${tag} Crème brûlée`, caramel: `${tag} Creme caramel` };

type Section = { id: string; name: string; parent_id: string | null; sort: number; items: { product_id: string; sort: number }[]; default_course_no?: number | null };
let ids: string[] = [];
let menuId = "";
let first: Section | null = null;
let sections: Section[] = [];
const put = (items: Section["items"]) => register("PATCH", `/v1/menus/${menuId}`, { sections: sections.map((s) => (s.id === first!.id ? { ...s, items } : s)) });

test.beforeAll(async () => {
  ids = [];
  for (const name of [names.brulee, names.caramel]) ids.push((await register<{ data: { id: string } }>("POST", "/v1/products", { name, price: 800 })).data.id);
  menuId = (await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/menus")).data.find((m) => m.brand_id === devLocal().brandId)!.id;
  sections = (await register<{ data: { sections: Section[] } }>("GET", `/v1/menus/${menuId}`)).data.sections;
  first = sections[0]!;
  await put([...first.items, ...ids.map((product_id, i) => ({ product_id, sort: 9990 + i }))]);
});

test.afterAll(async () => {
  // Leave the catalogue as found: other specs read the products list (its first row, say).
  if (first) await put(first.items).catch(() => undefined);
  for (const id of ids) await register("PATCH", `/v1/products/${id}`, { archived: true }).catch(() => undefined);
});

test("POS: the menu search finds a dish without its accents, and with accents an unaccented one", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  await pairAndSignIn(page, MANAGER_PIN);
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
  const search = page.getByPlaceholder("Search the menu");
  const tile = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });
  try {
    await search.fill(`${tag} creme brulee`);
    await expect(tile(names.brulee)).toBeVisible();
    await expect(tile(names.caramel)).toHaveCount(0);
    await shot(page, test.info().outputPath("pos-search-creme-brulee.png"));
    await search.fill(`${tag} CRÈME`);
    await expect(tile(names.brulee)).toBeVisible();
    await expect(tile(names.caramel)).toBeVisible();
  } finally {
    await cancelOrder(page);
  }
});

test("back office: Products finds a product without its accents, and with accents an unaccented one", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/menu/products");
  const search = page.getByRole("searchbox", { name: "Search products" });
  // The search is applied a moment after typing; until then the whole list shows. The header row and the matches.
  await search.fill(`${tag} creme brulee`);
  await expect(page.getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("row", { name: new RegExp(names.brulee) })).toBeVisible();
  await shot(page, test.info().outputPath("products-search-creme-brulee.png"));
  await search.fill(`${tag} CRÈME`);
  await expect(page.getByRole("row")).toHaveCount(3);
  await expect(page.getByRole("row", { name: new RegExp(names.caramel) })).toBeVisible();
});

async function cancelOrder(page: Page) {
  await page.getByRole("button", { name: "Order", exact: true }).click();
  await page.getByRole("menuitem", { name: "Cancel order" }).click();
  await page.getByRole("dialog", { name: "Cancel order" }).getByRole("button").first().click();
}
