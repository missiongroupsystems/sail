import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, keyIn, pairAndSignIn, register, shot, test } from "./fixtures";

/**
 * Managers edit the menu buttons on the POS order screen: a Cashier enters edit mode with a Manager's PIN, colours a
 * section and one button, renames it, duplicates it onto another section, drags a button to the front and saves. The
 * bill and the search keep the product's own name. A save over someone else's is refused and said. A Manager changes
 * the product's base price from a button, told it is not the button's alone. A top tab with unsaved edits asks first.
 * A station with no buttons of its own makes them with its first save; offline there is no edit mode, and a lock ends
 * it. On a touchscreen a swipe scrolls, a press-and-hold carries a button, and a hold let go without moving opens it.
 * Each step is photographed in the Day and the Service theme (E2E_SHOTS_DIR, else the test's output folder).
 */
const CASHIER_PIN = "333333";
const MANAGER_PIN = "222222";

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
/** Edit buttons from the user menu, once the order just opened is loaded and offers it. */
async function openEditor(page: Page) {
  const edit = page.getByRole("menuitem", { name: /Edit buttons/ });
  await expect(async () => {
    if (!(await edit.isVisible())) await page.getByRole("button", { name: /Open user menu/ }).click();
    await expect(edit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await edit.click();
}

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
      await expect(page.getByText(/^Tap a button to edit it\. (Hold and drag|Drag) to move it\.$/)).toBeVisible();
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

    await test.step("rename the button: Done waits for a label", async () => {
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      await sheet.getByRole("textbox", { name: "Label" }).fill("");
      await expect(sheet.getByRole("button", { name: "Done" })).toBeDisabled();
      await sheet.getByRole("textbox", { name: "Label" }).fill("Laksa bowl");
      await expect(sheet.getByRole("button", { name: "Done" })).toBeEnabled();
      await shots(page, "3-rename");
    });

    await test.step("duplicate it onto Sides", async () => {
      await page.getByRole("dialog").getByRole("button", { name: "Copy to…" }).click();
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
      await page.getByRole("button", { name: "Discard mine, use latest" }).click();
      await expect(first(page)).toContainText("Nasi Lemak");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });

    await test.step("a Manager changes the product's base price from its button, told it is not the button's alone", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Switch user" }).click();
      await keyIn(page, "PIN keys", MANAGER_PIN);
      await expect(tileIn(page, /^Laksa bowl/)).toBeVisible();
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Edit buttons" }).click();
      await tileIn(page, /^Laksa bowl/).click();
      await shots(page, "5a-tile-sheet-manager");
      await page.getByRole("dialog").getByRole("button", { name: "Change price" }).click();
      const sheet = page.getByRole("dialog", { name: "Price of Laksa" });
      await expect(sheet).toContainText("Changes the base price of Laksa, not just this button. A price set for one order type stays.");
      // Unchanged, there is nothing to confirm; changed, the button names the old price and the new.
      await expect(sheet.getByRole("button", { name: /^Change .+ to .+$/ })).toBeDisabled();
      // The first key replaces the price the keypad opened with: 1-6-0 is 1.60, the current price still said under it.
      await keyIn(page, "Amount keys", "160");
      const confirm = sheet.getByRole("button", { name: /^Change .+ to .+$/ });
      await expect(confirm).toBeEnabled();
      const [was, now] = (await confirm.textContent())!.replace(/^Change /, "").split(" to ");
      expect(was).not.toBe(now);
      await expect(sheet.getByText(`Now ${was}`)).toBeVisible();
      await shots(page, "5-reprice-confirm");
      await confirm.click();
      await expect(page.getByText(`Laksa is now ${now}`, { exact: true })).toBeVisible();
      expect((await register<{ data: Product }>("GET", `/v1/products/${laksa.id}`)).data.price).toBe(160);
      await page.getByRole("dialog", { name: "Laksa bowl" }).getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });

    await test.step("Reset gives a button back its product's name and the default colour; Cancel asks before dropping it", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Edit buttons" }).click();
      await tileIn(page, /^Laksa bowl/).click();
      // The sheet is named after the button's label, which Reset changes.
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: "Restore name and colour" }).click();
      await expect(sheet.getByRole("textbox", { name: "Label" })).toHaveValue("Laksa");
      await expect(sheet.getByRole("radio", { name: "Stone" })).toBeChecked();
      await sheet.getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: "Cancel" }).click();
      const ask = page.getByRole("alertdialog", { name: "Discard changes?" });
      await expect(ask).toBeVisible();
      await shots(page, "7-discard");
      await ask.getByRole("button", { name: "Keep editing" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      await expect(tileIn(page, /^Laksa bowl/)).toBeVisible();
    });

    await test.step("a top tab with an unsaved rename asks the same Discard changes? first", async () => {
      const before = await stationLayout();
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: "Edit buttons" }).click();
      await tileIn(page, /^Laksa bowl/).click();
      await page.getByRole("dialog").getByRole("textbox", { name: "Label" }).fill("Soup");
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      const floorTab = page.getByRole("navigation", { name: "Destinations" }).getByText("Floor", { exact: true });
      await floorTab.click();
      const ask = page.getByRole("alertdialog", { name: "Discard changes?" });
      await expect(ask).toBeVisible();
      await ask.getByRole("button", { name: "Keep editing" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
      await expect(tileIn(page, /^Soup/)).toBeVisible();
      await floorTab.click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Takeaway order", exact: true })).toBeVisible();
      expect((await stationLayout()).version).toBe(before.version);
    });

    await test.step("a top tab tapped while a save is on its way waits for it, then leaves, without asking", async () => {
      const before = await stationLayout();
      await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
      await openEditor(page);
      await tileIn(page, /^Laksa bowl/).click();
      await page.getByRole("dialog").getByRole("textbox", { name: "Label" }).fill("Soup");
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      await page.route(/\/v1\/layouts\//, async (route) => (route.request().method() === "PATCH" ? (await held, route.continue()) : route.continue()));
      await page.getByRole("button", { name: "Save" }).click();
      await page.getByRole("navigation", { name: "Destinations" }).getByText("Floor", { exact: true }).click();
      await page.waitForTimeout(500);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
      release();
      await expect(page.getByRole("button", { name: "Takeaway order", exact: true })).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await page.unroute(/\/v1\/layouts\//);
      expect((await stationLayout()).version).toBe(before.version + 1);
    });
  } finally {
    // Other specs use the demo buttons and price as they were.
    const now = await stationLayout();
    await register("PATCH", `/v1/layouts/${now.id}`, { pages: original.pages, expected_version: now.version });
    await register("PATCH", `/v1/products/${laksa.id}`, { price: laksa.price });
  }
});

async function stationRecord(): Promise<{ id: string; layout_id: string | null }> {
  const { data } = await register<{ data: { id: string; layout_id: string | null }[] }>("GET", `/v1/outlets/${devLocal().outletId}/stations`);
  return data.find((s) => s.id === devLocal().stationId)!;
}

test("POS: a station with no buttons of its own makes them with its first save; offline there is no edit mode; a lock ends it", async ({ page, watch }) => {
  watch.allowConsole(/ERR_INTERNET_DISCONNECTED|internal error|Load failed|network connection|Failed to fetch/i);
  const before = (await stationRecord()).layout_id;
  await register("PATCH", `/v1/stations/${devLocal().stationId}`, { layout_id: null });
  let made: string | null = null;
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
    // The menu's own buttons: a page per section.
    await expect(tileIn(page, /^Laksa/, "Noodles")).toBeVisible();

    await test.step("offline, Edit buttons cannot be entered", async () => {
      await page.context().setOffline(true);
      await expect(page.getByText(/^Offline · payments are paused( · last update .+)?$/)).toBeVisible({ timeout: 10_000 });
      await page.getByRole("button", { name: /Open user menu/ }).click();
      const item = page.getByRole("menuitem", { name: /Edit buttons/ });
      await expect(item).toBeDisabled();
      // The banner says offline; the item keeps its own name, disabled.
      await expect(item).not.toContainText("Offline");
      await page.keyboard.press("Escape");
      await page.context().setOffline(false);
      await expect(page.getByText(/^Offline · payments are paused( · last update .+)?$/)).toHaveCount(0, { timeout: 30_000 });
    });

    await test.step("a menu that cannot be read is said, with Retry, not placeholders for ever", async () => {
      watch.allow({ status: 503, url: /\/v1\/channel-links\/[^/]+\/menu/, why: "the menu held back on purpose" });
      await page.route(/\/v1\/channel-links\/[^/]+\/menu/, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable", message: "Busy. Try again in a moment." }) }));
      await page.reload();
      const pin = page.getByRole("group", { name: "PIN keys" });
      await expect(pin.or(page.getByRole("navigation", { name: "Destinations" })).first()).toBeVisible({ timeout: 60_000 });
      if (await pin.count()) await keyIn(page, "PIN keys", MANAGER_PIN);
      await page.getByRole("navigation", { name: "Destinations" }).getByText("Floor", { exact: true }).click();
      await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
      await openEditor(page);
      // The editor's own Retry, next to its error line (another banner, such as printing, can offer one too).
      const retry = page.getByText("Busy. Try again in a moment.").locator("xpath=ancestor::*[following-sibling::button][1]/following-sibling::button[1]");
      await expect(retry).toBeVisible({ timeout: 30_000 });
      await shots(page, "8-menu-not-read");
      await page.unroute(/\/v1\/channel-links\/[^/]+\/menu/);
      await retry.click();
      await expect(tileIn(page, /^Laksa/, "Noodles")).toBeVisible();
      await expect(retry).toHaveCount(0);
      await shots(page, "9-editor-header");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });

    await test.step("the first save gives the station its own buttons", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: /Edit buttons/ }).click();
      await tileIn(page, /^Laksa/, "Noodles").click();
      await swatch(page.getByRole("dialog", { name: "Laksa" }), "Plum").click();
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
      made = (await stationRecord()).layout_id;
      expect(made).not.toBeNull();
      const saved = await stationLayout();
      expect(saved.version).toBe(1);
      expect(saved.pages.flatMap((p) => p.tiles).find((t) => /^Laksa/.test(t.label))).toMatchObject({ color: "plum" });
    });

    await test.step("a lock ends edit mode: the next sign-in is on the order, not in the editor", async () => {
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: /Edit buttons/ }).click();
      await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
      await page.getByRole("banner").getByRole("button", { name: "Lock", exact: true }).click();
      await keyIn(page, "PIN keys", MANAGER_PIN);
      await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
      await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
    });
  } finally {
    await register("PATCH", `/v1/stations/${devLocal().stationId}`, { layout_id: before });
    if (made) await register("PATCH", `/v1/layouts/${made}`, { archived: true });
  }
});

test("POS: on a touchscreen a quick swipe carries nothing, and press-and-hold carries a button", async ({ page, browserName }) => {
  // The finger is driven through the Chrome DevTools Protocol, which only Chromium has.
  test.skip(browserName !== "chromium", "touch gestures are sent over CDP, Chromium only");
  await pairAndSignIn(page, MANAGER_PIN);
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
  await expect(tileIn(page, /^Laksa/)).toBeVisible();
  await page.getByRole("button", { name: /Open user menu/ }).click();
  await page.getByRole("menuitem", { name: /Edit buttons/ }).click();
  await expect(page.getByText("Menu buttons", { exact: true })).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  try {
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const centre = async (l: Locator) => {
      const b = (await l.boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const firstName = (await first(page).textContent())!;
    const lastTile = grid(page).getByRole("button").last();
    const lastName = (await lastTile.textContent())!;
    const glide = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      for (let i = 1; i <= 10; i++) await touch("touchMove", from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
    };
    // The grid lifts a held button (its place in the grid gets the carried look) once the hold is recognised: the test
    // waits for that, not for a fixed time that a slow runner's timer can outlast.
    const lifted = (l: Locator) => expect(l.locator("xpath=ancestor::*[@data-tile][1]")).toHaveClass(/cursor-grabbing/);

    // A swipe that starts on a button scrolls, it does not pick the button up.
    let from = await centre(lastTile);
    let to = await centre(first(page));
    await touch("touchStart", from.x, from.y);
    await glide(from, to);
    await touch("touchEnd");
    await expect(first(page)).toHaveText(firstName);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Nor is it lifted once the hold time has passed: the swipe's press is over.
    await page.waitForTimeout(400);
    await expect(grid(page).locator("[data-tile].cursor-grabbing")).toHaveCount(0);

    // Held for a moment, the button is carried to the front.
    from = await centre(lastTile);
    to = await centre(first(page));
    await touch("touchStart", from.x, from.y);
    await lifted(lastTile);
    await glide(from, to);
    await touch("touchEnd");
    await expect(first(page)).toHaveText(lastName);

    // Held until lifted and let go where it was lifted: a tap, the button stays put and its sheet opens.
    const second = grid(page).getByRole("button").nth(1);
    const secondName = (await second.textContent())!;
    from = await centre(second);
    await touch("touchStart", from.x, from.y);
    await lifted(second);
    await touch("touchEnd");
    await expect(page.getByRole("dialog")).toBeVisible();
    const label = await page.getByRole("dialog").getByRole("textbox", { name: "Label" }).inputValue();
    expect(label.length > 0 && secondName.startsWith(label)).toBe(true);
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(grid(page).getByRole("button").nth(1)).toHaveText(secondName);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByText("Menu buttons", { exact: true })).toHaveCount(0);
  } finally {
    // The browser is shared with the next test file: the session that drove the finger goes with this test.
    await cdp.detach().catch(() => {});
  }
});
