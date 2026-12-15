import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, pairAndSignIn, register, shot, signInBackOffice, test } from "./fixtures";

/**
 * Address lookup in the browser, through the API to a stand-in OneMap inside the API process: address lookup is off in
 * the e2e API (no OneMap account), and this spec alone turns it on for its tests and off again (SAIL_DEV_ONEMAP_STUB,
 * packages/server/scripts/onemap-stub.ts). The stand-in answers three Harbour Avenue addresses for any text and never
 * touches the network. Typing suggests, a choice fills the field with the label, Escape keeps the text as typed.
 * Set E2E_SHOTS=<dir> to keep a screenshot of each step in the Day and Service themes.
 */
const SHOTS = process.env.E2E_SHOTS;
const LABEL = "10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956";
const LABELS = [LABEL, "8 HARBOUR AVENUE, QUAYSIDE ARCADE, Singapore 018955", "2 HARBOUR AVENUE, Singapore 018972"];

/** The stand-in OneMap's control server, from .dev-local.json. */
const stub = (path: string, method = "POST") => {
  const url = (devLocal() as { onemap_stub?: string }).onemap_stub;
  if (!url) throw new Error("no onemap_stub in .dev-local.json: start the API with SAIL_DEV_ONEMAP_STUB=1 (playwright.config.ts does)");
  return fetch(`${url}${path}`, { method });
};
test.beforeAll(async () => void (await stub("/on")));
test.afterAll(async () => void (await stub("/off")));
/** The texts the API has asked OneMap for so far (a repeated text is answered from the API's cache, not asked again). */
const asked = async () => (await (await stub("/asked", "GET")).json()) as string[];
const setTheme = (page: Page, theme: "day" | "service") => page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
const snap = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  await shot(page, `${SHOTS}/${test.info().project.name}-${name}.png`);
};

/** Type, see the suggestions, choose the first with the keyboard; then type free text and close the list with Escape. */
async function suggestAndChoose(page: Page, field: Locator, name: string) {
  await field.fill("");
  await field.pressSequentially("harbour", { delay: 30 });
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await expect(list.getByRole("option")).toHaveText(LABELS);
  await expect(field).toHaveAttribute("aria-expanded", "true");
  expect(await asked()).toContain("harbour");
  await snap(page, `${name}-open`);
  await field.press("ArrowDown");
  await expect(field).toHaveAttribute("aria-activedescendant", /.+/);
  await field.press("Enter");
  await expect(field).toHaveValue(LABEL);
  await expect(list).toBeHidden();
  await snap(page, `${name}-chosen`);
  // The label chosen is not looked up again.
  await page.waitForTimeout(400);
  expect(await asked()).not.toContain(LABEL);
  // Free text stays as typed: Escape closes the list and nothing changes the field.
  await field.fill("");
  await field.pressSequentially("Lane behind the market", { delay: 10 });
  await expect(list).toBeVisible();
  await field.press("Escape");
  await expect(list).toBeHidden();
  await expect(field).toHaveValue("Lane behind the market");
  // Escape closed the list, not the sheet the field is on.
  await expect(field).toBeVisible();
}

test("the outlet address suggests Singapore addresses and keeps free text, in the Day and Service themes", async ({ page }) => {
  test.setTimeout(300_000);
  const { outletId } = devLocal();
  const outlet = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/outlets")).data.find((o) => o.id === outletId)!;
  await signInBackOffice(page, "admin@sail.local", devLocal().admin_password, "/settings/outlets");
  for (const theme of ["day", "service"] as const) {
    await setTheme(page, theme);
    const sheet = page.getByRole("dialog", { name: outlet.name });
    const row = page.getByRole("rowheader", { name: outlet.name, exact: true });
    await expect(async () => {
      await row.click({ timeout: 5_000 });
      await expect(sheet).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000 });
    const field = sheet.getByRole("combobox", { name: "Address" });
    await suggestAndChoose(page, field, `outlet-address-${theme}`);
    // Leave without saving: the demo outlet keeps its address.
    await sheet.getByRole("button", { name: /^(Close|Cancel)$/ }).first().click();
    const discard = page.getByRole("button", { name: /^Discard/ });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(sheet).toBeHidden();
  }
});

test("the POS delivery address suggests Singapore addresses and keeps free text, in the Day and Service themes", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, "333333");
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Orders", exact: true }).click();
  for (const theme of ["day", "service"] as const) {
    await setTheme(page, theme);
    await page.getByRole("button", { name: "New order" }).click();
    await page.getByRole("menuitem", { name: "Delivery" }).click();
    const sheet = page.getByRole("dialog", { name: "New delivery order" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("textbox", { name: "Customer name" }).fill("Mei");
    const field = sheet.getByRole("combobox", { name: "Delivery address" });
    await suggestAndChoose(page, field, `pos-delivery-address-${theme}`);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
});
