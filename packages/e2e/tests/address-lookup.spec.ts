import type { Locator, Page, Route } from "@playwright/test";
import { devLocal, expect, pairAndSignIn, register, shot, signInBackOffice, test } from "./fixtures";

/**
 * Address lookup in the browser, with `addresses.search` answered here at the network layer: the e2e API has address
 * lookup on (dummy OneMap settings in playwright.config.ts) and OneMap is never called, because every search the page
 * makes is fulfilled before it leaves the browser. Typing suggests, a choice fills the field with the label, Escape
 * keeps the text as typed. Set E2E_SHOTS=<dir> to keep a screenshot of each step in the Day and Service themes.
 */
const SHOTS = process.env.E2E_SHOTS;
const LABEL = "10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956";
const suggestions = [LABEL, "8 HARBOUR AVENUE, QUAYSIDE ARCADE, Singapore 018955", "2 HARBOUR AVENUE, Singapore 018972"].map((label) => ({ label, postal_code: null, block: null, road: null, building: null, lat: null, lng: null }));

/** Answers every address search the page makes, and keeps the text of each. */
async function answerSearches(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/\/v1\/addresses\/search\?/, (route: Route) => {
    asked.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: suggestions }) });
  });
  return asked;
}
const setTheme = (page: Page, theme: "day" | "service") => page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
const snap = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  await shot(page, `${SHOTS}/${test.info().project.name}-${name}.png`);
};

/** Type, see the suggestions, choose the first with the keyboard; then type free text and close the list with Escape. */
async function suggestAndChoose(page: Page, field: Locator, asked: string[], name: string) {
  await field.fill("");
  await field.pressSequentially("harbour", { delay: 30 });
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await expect(list.getByRole("option")).toHaveText(suggestions.map((s) => s.label));
  await expect(field).toHaveAttribute("aria-expanded", "true");
  expect(asked.at(-1)).toBe("harbour");
  await snap(page, `${name}-open`);
  await field.press("ArrowDown");
  await expect(field).toHaveAttribute("aria-activedescendant", /.+/);
  await field.press("Enter");
  await expect(field).toHaveValue(LABEL);
  await expect(list).toBeHidden();
  await snap(page, `${name}-chosen`);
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
  const asked = await answerSearches(page);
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
    await suggestAndChoose(page, field, asked, `outlet-address-${theme}`);
    // Leave without saving: the demo outlet keeps its address.
    await sheet.getByRole("button", { name: /^(Close|Cancel)$/ }).first().click();
    const discard = page.getByRole("button", { name: /^Discard/ });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(sheet).toBeHidden();
  }
});

test("the POS delivery address suggests Singapore addresses and keeps free text, in the Day and Service themes", async ({ page }) => {
  test.setTimeout(300_000);
  const asked = await answerSearches(page);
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
    await suggestAndChoose(page, field, asked, `pos-delivery-address-${theme}`);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
});
