import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { devLocal, expect, register, SG_ADMIN, test, WEB } from "./fixtures";

/** Menu > Import with accented and Chinese names and allergens: templates, a file that is not UTF-8, a name-and-price file, the export. */

async function signIn(page: Page) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(SG_ADMIN);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
}

test("an import with accented and Chinese names and no SKUs keeps the names, and the export opens them as UTF-8", async ({ page }, info) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto(`${WEB}/menu/import`);

  // Before a file: what each entity needs, and a template to start from.
  await expect(page.getByText("Required columns")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download products template" }).click();
  const template = readFileSync(await (await download).path());
  expect([...template.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(template.toString("utf8")).toMatch(/^﻿name,price,sku,/);
  expect(template.toString("utf8")).toContain(",tags,allergens,");

  // A file saved in another encoding is refused, never read with replacement characters.
  const latin1 = info.outputPath("latin1-products.csv");
  writeFileSync(latin1, Buffer.from("name,price\nCr\xe8me,9.00\n", "latin1"));
  await page.locator("input[type=file]").setInputFiles(latin1);
  await expect(page.getByText("latin1-products.csv is not UTF-8. Save as CSV UTF-8 and choose again.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Check \d+ files?$/ })).toHaveCount(0);

  // Name and price, with accents in the header and the names, and allergens by code or name.
  const tag = String(Date.now()).slice(-6);
  const names = [`Crème brûlée ${tag}`, `Phở bò ${tag}`, `牛肉麵 ${tag}`];
  const file = info.outputPath("products.csv");
  const cells = ["Milk;eggs", "", " Peanuts | soy "];
  writeFileSync(file, `﻿Námé,Price,Allergens\n${names.map((n, i) => `${n},${9 + i}.00,${cells[i]}`).join("\n")}\n`);
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText(/is not UTF-8/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Column for Name" })).toHaveText("Námé");
  await expect(page.getByRole("button", { name: "Column for Allergens" })).toHaveText("Allergens");
  await page.getByRole("button", { name: "Column for Allergens" }).focus();
  await expect(page.getByText("Like gluten;milk, separated by ; or |")).toBeVisible();
  await page.getByRole("button", { name: "Check 1 file" }).click();
  await expect(page.getByRole("button", { name: "Import 3 changes" })).toBeEnabled();
  await expect(page.getByText(/3 rows have no SKU, old system ID or Sail ID/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Renamed products" })).toHaveCount(0);
  await page.getByRole("button", { name: "Import 3 changes" }).click();
  await expect(page.getByRole("grid", { name: "Import jobs" }).getByRole("row").nth(1)).toContainText("Imported");

  const products = await register<{ data: { name: string; sku: string | null; allergens: string[] }[] }>("GET", `/v1/products?q=${tag}&limit=10`);
  expect(products.data.map((p) => p.name).sort()).toEqual([...names].sort());
  expect(Object.fromEntries(products.data.map((p) => [p.name, p.allergens]))).toEqual({ [names[0]!]: ["eggs", "milk"], [names[1]!]: [], [names[2]!]: ["peanuts", "soy"] });
  for (const p of products.data) expect(p.sku).toMatch(/^\d{4,6}$/);

  // The export starts with a byte-order mark and carries the names as written.
  const res = await page.request.get(`${WEB}/api/v1/exports/products.csv`);
  const bytes = await res.body();
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  for (const n of names) expect(bytes.toString("utf8")).toContain(n);
});
