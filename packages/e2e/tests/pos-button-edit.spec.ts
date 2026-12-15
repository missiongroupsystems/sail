import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, keyIn, pairAndSignIn, register, shot, test } from "./fixtures";

/**
 * Managers edit the menu buttons on the POS order screen: a Cashier enters edit mode with a Manager's PIN, colours a
 * section and one button, renames it, duplicates it onto another section, drags a button to the front and saves. The
 * bill and the search keep the product's own name. A save over someone else's is refused and said. An Admin, whom the
 * register lets change prices, reprices from a button with the warning that it is the product's price everywhere.
 * Each step is photographed in the Day and the Service theme (E2E_SHOTS_DIR, else the test's output folder).
 */
const CASHIER_PIN = "333333";
const MANAGER_PIN = "222222";
const ADMIN_PIN = "123456";

test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });

type Layout = { id: string; version: number; pages: { id: string; name: string; tiles: { id: string; kind: string; label: string; color: string; product_id?: string }[] }[] };
type Product = { id: string; name: string; price: number };

async function stationLayout(): Promise<Layout> {
  const { data } = await register<{ data: { id: string; layout_id: string | null }[] }>("GET", `/v1/outlets/${devLocal().outletId}/stations`);
  const id = data.find((s) => s.id === devLocal().stationId)!.layout_id!;
  return (await register<{ data: Layout }>("GET", `/v1/layouts/${id}`)).data;
}

/** Both themes, one after the other, of what is on screen now. */
async function shots(page: Page, name: string, target?: Locator) {
  const dir = process.env.E2E_SHOTS_DIR;
  for (const theme of ["day", "service"] as const) {
    await page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
    // Fills and inks change colour over 120ms: the picture is of the theme, not of the change.
    await page.waitForTimeout(400);
    await shot(target ?? page, dir ? `${dir}/${name}-${theme}.png` : test.info().outputPath(`${name}-${theme}.png`));
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

/** A section's buttons, on the order screen and in edit mode alike. */
const grid = (page: Page, section = "Mains") => page.getByRole("list", { name: section, exact: true });
const tileIn = (page: Page, name: RegExp, section = "Mains") => grid(page, section).getByRole("button", { name });
/** A colour swatch as a finger taps it: the round label around its radio. */
const swatch = (scope: Page | Locator, name: string) => scope.locator("label").filter({ has: ("page" in scope ? scope.page() : scope).getByRole("radio", { name, exact: true }) });
const first = (page: Page) => grid(page).getByRole("button").first();

test("POS: a manager colours, renames, duplicates and reorders the buttons, and the bill keeps the product's name", async ({ page, watch }) => {
  watch.allow({ status: 409, url: /\/v1\/layouts\//, why: "the stale save this test makes on purpose" });
  const original = await stationLayout();
  const laksa = (await register<{ data: Product[] }>("GET", "/v1/products?q=Laksa")).data.find((p) => p.name === "Laksa")!;
  try {
    await test.step("a Cashier opens edit mode from the user menu with a Manager's PIN", async () => {
      await pairAndSignIn(page, CASHIER_PIN);
      await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
      await expect(tileIn(page, /^Laksa/)).toBeVisible();
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await expect(page.getByRole("menuitem", { name: /Edit buttons/ })).toContainText("Manager");
      await page.getByRole("menuitem", { name: /Edit buttons/ }).click();
      await expect(page.getByRole("dialog", { name: "Manager approval" })).toContainText("Edit the menu buttons");
      await keyIn(page, "PIN keys", MANAGER_PIN);
      await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
      await shots(page, "1-edit-mode");
    });

    await test.step("a whole section takes one colour, then one button another", async () => {
      await page.getByRole("button", { name: "Colour Mains" }).click();
      await swatch(page, "Sage").click();
      await page.getByRole("button", { name: "Done" }).click();
      await tileIn(page, /^Laksa/).click();
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      await swatch(sheet, "Teal").click();
      await expect(sheet.getByRole("radio", { name: "Teal" })).toBeChecked();
      // Twelve colours, each a 44pt target.
      await expect(sheet.getByRole("radio")).toHaveCount(12);
      const box = await swatch(sheet, "Teal").boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      // A Cashier with a Manager's approval changes buttons, not prices.
      await expect(sheet.getByRole("button", { name: "Change price" })).toHaveCount(0);
      await shots(page, "2-colour");
    });

    await test.step("rename the button", async () => {
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      await sheet.getByRole("textbox", { name: "Label" }).fill("Laksa bowl");
      await shots(page, "3-rename");
    });

    await test.step("duplicate it onto Sides", async () => {
      await page.getByRole("dialog").getByRole("button", { name: "Duplicate to…" }).click();
      await page.getByRole("menuitem", { name: "Sides" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      await page.getByRole("navigation", { name: "Menu sections" }).getByRole("button", { name: "Sides" }).click();
      await expect(tileIn(page, /^Laksa bowl/, "Sides")).toBeVisible();
      await shots(page, "4-duplicate");
      await page.getByRole("navigation", { name: "Menu sections" }).getByRole("button", { name: "Mains" }).click();
    });

    await test.step("drag the last button of Mains to the front", async () => {
      const from = await tileIn(page, /^Nasi Lemak/).boundingBox();
      const to = await tileIn(page, /^Laksa bowl/).boundingBox();
      await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
      await page.mouse.down();
      const steps = 12;
      for (let i = 1; i <= steps; i++) await page.mouse.move(from!.x + from!.width / 2 + ((to!.x - from!.x) * i) / steps, from!.y + from!.height / 2 + ((to!.y - from!.y) * i) / steps);
      await expect(first(page)).toContainText("Nasi Lemak");
      await shots(page, "6-mid-drag");
      await page.mouse.up();
      await expect(first(page)).toContainText("Nasi Lemak");
    });

    await test.step("save: the order screen shows the new buttons, and the bill keeps the product's name", async () => {
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      await expect(first(page)).toContainText("Nasi Lemak");
      await tileIn(page, /^Laksa bowl/).click();
      // The product's own sheet and line: "Laksa", never the button's label.
      await expect(page.getByRole("dialog", { name: "Laksa" })).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "Add Laksa" }).click();
      await expect(page.getByRole("button", { name: "Send 1 to kitchen" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Laksa/ }).filter({ hasNotText: "bowl" }).last()).toBeVisible();
      await expect(page.getByText("Laksa bowl")).toHaveCount(1);
      // Search finds the product by its own name, in the button's colour.
      await page.getByRole("searchbox").fill("laksa");
      await expect(tileIn(page, /^Laksa,/)).toBeVisible();
      await page.getByRole("searchbox").fill("");
      const saved = await stationLayout();
      expect(saved.version).toBe(original.version + 1);
      const mains = saved.pages.find((p) => p.name === "Mains")!;
      expect(mains.tiles[0]!.label).toBe("Nasi Lemak");
      expect(mains.tiles.find((t) => t.product_id === laksa.id)).toMatchObject({ label: "Laksa bowl", color: "teal" });
      expect(mains.tiles.filter((t) => t.product_id !== laksa.id).every((t) => t.color === "sage")).toBe(true);
      expect(saved.pages.find((p) => p.name === "Sides")!.tiles.at(-1)).toMatchObject({ product_id: laksa.id, label: "Laksa bowl" });
      expect((await register<{ data: Product }>("GET", `/v1/products/${laksa.id}`)).data.name).toBe("Laksa");
    });

    await test.step("a save over someone else's is refused and said, the edits kept until they are dropped", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await expect(page.getByRole("menuitem", { name: /Edit buttons/ })).toBeEnabled();
      await page.getByRole("menuitem", { name: /Edit buttons/ }).click();
      await keyIn(page, "PIN keys", MANAGER_PIN);
      await tileIn(page, /^Nasi Lemak/).click();
      await page.getByRole("dialog").getByRole("button", { name: "Move later" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      const now = await stationLayout();
      await register("PATCH", `/v1/layouts/${now.id}`, { pages: now.pages, expected_version: now.version });
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Someone else changed these buttons. Your changes are not saved.")).toBeVisible();
      await expect(grid(page).getByRole("button").nth(1)).toContainText("Nasi Lemak");
      await page.getByRole("button", { name: "Load theirs" }).click();
      await expect(first(page)).toContainText("Nasi Lemak");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });

    await test.step("an Admin changes the product's price from its button, told it is the price everywhere", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Switch user" }).click();
      await keyIn(page, "PIN keys", ADMIN_PIN);
      await expect(tileIn(page, /^Laksa bowl/)).toBeVisible();
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Edit buttons" }).click();
      await tileIn(page, /^Laksa bowl/).click();
      await page.getByRole("dialog").getByRole("button", { name: "Change price" }).click();
      const sheet = page.getByRole("dialog", { name: "Price of Laksa" });
      await expect(sheet).toContainText("Changes the price of Laksa everywhere it is sold, not just on this button.");
      await page.getByRole("group", { name: "Amount keys" }).getByRole("button", { name: "Delete last digit" }).click();
      await shots(page, "5-reprice-confirm");
      await sheet.getByRole("button", { name: /^Change to/ }).click();
      await expect(page.getByText(/^Laksa is now .* everywhere it is sold$/)).toBeVisible();
      expect((await register<{ data: Product }>("GET", `/v1/products/${laksa.id}`)).data.price).toBe(Math.floor(laksa.price / 10));
      await page.getByRole("dialog", { name: "Laksa bowl" }).getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });
  } finally {
    // Other specs use the demo buttons and price as they were.
    const now = await stationLayout();
    await register("PATCH", `/v1/layouts/${now.id}`, { pages: original.pages, expected_version: now.version });
    await register("PATCH", `/v1/products/${laksa.id}`, { price: laksa.price });
  }
});
