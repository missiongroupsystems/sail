import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, register, SG_ADMIN, shot, signInBackOffice, test } from "./fixtures";

/**
 * The back office's Menu pages as an Admin uses them: bulk prices, the Menus editor's restore and reordering, and the
 * refusals and hints its sheets and dialogs show. Each test makes its own records, named with a run suffix.
 */

type Product = { id: string; name: string; price: number; sku: string | null };
type Category = { id: string; name: string; parent_id: string | null; sort: number; archived: boolean };
type Menu = { id: string; name: string; archived: boolean; sections: { id: string; name: string; parent_id: string | null; sort: number; items: { product_id: string; sort: number }[] }[] };

const run = () => `${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 100)}`;
const shotPath = (name: string) => test.info().outputPath(`${name}.png`);
const signIn = (page: Page, path: string) => signInBackOffice(page, SG_ADMIN, devLocal().admin_password, path);
const product = async (name: string, price: number, sku: string) => (await register<{ data: Product }>("POST", "/v1/products", { name, price, sku })).data;

/** The menu picked in the toolbar's Menu select. */
async function chooseMenu(page: Page, name: string) {
  await page.getByRole("button", { name: /Menu$/ }).click();
  await page.getByRole("option", { name: new RegExp(`^${name}\\b`) }).click();
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
}

/** Section headings in the order the editor shows them. */
const sectionOrder = (page: Page) => page.getByRole("heading", { level: 3 }).allInnerTexts();

/**
 * A keyboard drag: focus the handle, Space to pick up, the arrow straight after with no wait (a quick hand: the drag
 * library's own sensor lost that key, T2 bug 7), then Space to drop once the move is announced.
 */
async function keyboardMove(page: Page, handle: Locator, key: "ArrowUp" | "ArrowDown") {
  await handle.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press(key);
  // The library announces each row the dragged one is over; on pick-up that is its own place.
  await expect(page.getByRole("status").filter({ hasText: /Draggable item (\S+) was moved over droppable area (?!\1\.)\S+\.$/ })).toHaveCount(1);
  await page.keyboard.press("Space");
  await expect(page.locator("[aria-pressed='true']")).toHaveCount(0);
}

/** A pointer drag from one handle to the middle of another element, in small steps as a hand moves. */
async function pointerDrag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 - 10, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

test.describe("Menu pages as an Admin", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

  test("Bulk price edit: a negative percentage lowers the prices, in the preview and in the register", async ({ page }) => {
    const id = run();
    const a = await product(`zz Bulk down ${id} A`, 480, `BD-${id}-A`);
    const b = await product(`zz Bulk down ${id} B`, 1250, `BD-${id}-B`);
    await signIn(page, "/menu/products");
    // Typed again until the list answers: a search typed before the page has hydrated is lost (WebKit, production).
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Search products" }).fill(`BD-${id}`);
      await expect(page.getByRole("row")).toHaveCount(3, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("row", { name: new RegExp(a.name) }).click();
    await page.getByRole("row", { name: new RegExp(b.name) }).click();
    await page.getByRole("button", { name: "Set prices for 2" }).click();
    const sheet = page.getByRole("dialog", { name: "Set prices for 2 products" });
    await sheet.getByRole("button", { name: /Set base price to/ }).click();
    await page.getByRole("option", { name: /Change by a percentage/ }).click();
    await sheet.getByRole("textbox", { name: "Percentage" }).fill("-5");
    // The preview is the register's: 480 less 5% is 456, 1250 less 5% is 1187.50, rounded to 1188.
    const rows = sheet.getByRole("row");
    await expect(rows.filter({ hasText: a.name })).toContainText(/4[.,]56/);
    await expect(rows.filter({ hasText: b.name })).toContainText(/11[.,]88/);
    await expect(rows.filter({ hasText: a.name })).toContainText(/[−-]\D{0,3}0[.,]24/);
    await shot(sheet, shotPath("bulk-price-negative-percent"));
    await sheet.getByRole("button", { name: "Save 2 prices" }).click();
    await expect(sheet).toBeHidden();
    const after = (await register<{ data: Product[] }>("GET", `/v1/products?q=BD-${id}&limit=10`)).data;
    expect(after.find((p) => p.id === a.id)?.price).toBe(456);
    expect(after.find((p) => p.id === b.id)?.price).toBe(1188);
  });

  test("Bulk price edit: a price changed by someone else while the sheet is open is said, and the fresh preview is saved", async ({ page, watch }) => {
    watch.allow({ status: 409, url: /\/api\/v1\/products\/bulk-price$/, why: "the register refuses the save made from a stale price" });
    const id = run();
    const a = await product(`zz Bulk stale ${id}`, 480, `BS-${id}`);
    await signIn(page, "/menu/products");
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Search products" }).fill(`BS-${id}`);
      await expect(page.getByRole("row")).toHaveCount(2, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("row", { name: new RegExp(a.name) }).click();
    await page.getByRole("button", { name: "Set prices for 1" }).click();
    const sheet = page.getByRole("dialog", { name: "Set prices for 1 product" });
    await sheet.getByRole("button", { name: /Set base price to/ }).click();
    await page.getByRole("option", { name: /Change by a percentage/ }).click();
    await sheet.getByRole("textbox", { name: "Percentage" }).fill("-5");
    const row = sheet.getByRole("row").filter({ hasText: a.name });
    await expect(row).toContainText(/4[.,]56/);
    // Another session changes the price while the sheet is open.
    await register("PATCH", `/v1/products/${a.id}`, { price: 500 });
    await sheet.getByRole("button", { name: "Save 1 price" }).click();
    await expect(sheet.getByRole("alert")).toContainText("Prices changed since this sheet was opened");
    // The preview is now worked out from 5.00: 4.75, and nothing was saved.
    await expect(row).toContainText(/5[.,]00/);
    await expect(row).toContainText(/4[.,]75/);
    expect((await register<{ data: Product }>("GET", `/v1/products/${a.id}`)).data.price).toBe(500);
    await shot(sheet, shotPath("bulk-price-stale"));
    await sheet.getByRole("button", { name: "Save 1 price" }).click();
    await expect(sheet).toBeHidden();
    expect((await register<{ data: Product }>("GET", `/v1/products/${a.id}`)).data.price).toBe(475);
  });

  test("Bulk price edit: a percentage that would make a price zero is refused in the sheet", async ({ page }) => {
    const id = run();
    await product(`zz Bulk free ${id}`, 480, `BF-${id}`);
    await signIn(page, "/menu/products");
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Search products" }).fill(`BF-${id}`);
      await expect(page.getByRole("row")).toHaveCount(2, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("row", { name: new RegExp(`zz Bulk free ${id}`) }).click();
    await page.getByRole("button", { name: "Set prices for 1" }).click();
    const sheet = page.getByRole("dialog", { name: "Set prices for 1 product" });
    await sheet.getByRole("button", { name: /Set base price to/ }).click();
    await page.getByRole("option", { name: /Change by a percentage/ }).click();
    await expect(page.getByRole("listbox")).toBeHidden();
    await sheet.getByRole("textbox", { name: "Percentage" }).fill("-100");
    await expect(sheet.getByRole("textbox", { name: "Percentage" })).toHaveAttribute("aria-invalid", "true");
    await expect(sheet.getByText("This would make a price zero. To make something free, set its price directly.")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Save 1 price" })).toBeDisabled();
    await shot(sheet, shotPath("bulk-price-zero"));
    await sheet.getByRole("textbox", { name: "Percentage" }).fill("-50");
    await expect(sheet.getByRole("button", { name: "Save 1 price" })).toBeEnabled();
  });

  test("Bulk price edit: a percentage that is not a number is refused, and nothing can be saved", async ({ page }) => {
    const id = run();
    await product(`zz Bulk bad ${id}`, 480, `BB-${id}`);
    await signIn(page, "/menu/products");
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Search products" }).fill(`BB-${id}`);
      await expect(page.getByRole("row")).toHaveCount(2, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("row", { name: new RegExp(`zz Bulk bad ${id}`) }).click();
    await page.getByRole("button", { name: "Set prices for 1" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: /Set base price to/ }).click();
    await page.getByRole("option", { name: /Change by a percentage/ }).click();
    await sheet.getByRole("textbox", { name: "Percentage" }).fill("5-");
    await expect(sheet.getByRole("textbox", { name: "Percentage" })).toHaveAttribute("aria-invalid", "true");
    await expect(sheet.getByRole("button", { name: "Save 1 price" })).toBeDisabled();
  });

  test("Menus: restoring an archived menu with Show archived on keeps the page and the menu", async ({ page }) => {
    // The page's console errors fail the test (the watch fixture): the crash logged "Cannot change the id of an item".
    const name = `zz Restore ${run()}`;
    await signIn(page, "/menu/menus");
    // As the person does it: add the menu, archive it, then find it with Show archived and restore it.
    await page.getByRole("button", { name: "Add menu" }).click();
    const dialog = page.getByRole("dialog", { name: "New menu" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(name);
    await dialog.getByRole("button", { name: "Add menu" }).click();
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
    await page.getByRole("button", { name: "More for this menu" }).click();
    await page.getByRole("menuitem", { name: "Archive menu" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Archive menu" }).click();
    await expect(page.getByRole("heading", { name, level: 2 })).toBeHidden();
    await page.getByText("Show archived", { exact: true }).click();
    await chooseMenu(page, name);
    await expect(page.getByRole("main").getByText("Archived", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More for this menu" }).click();
    await page.getByRole("menuitem", { name: "Restore menu" }).click();
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
    await expect(page.getByRole("main").getByText("Archived", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/could not be loaded/)).toHaveCount(0);
    await shot(page, shotPath("menus-restored"));
    const menus = (await register<{ data: Menu[] }>("GET", "/v1/menus?include_archived=true")).data;
    expect(menus.find((m) => m.name === name)?.archived).toBe(false);
  });

  test("Menus: sections reorder by keyboard and by pointer, and products by keyboard", async ({ page }) => {
    const id = run();
    const p1 = await product(`zz Reorder ${id} one`, 300, `RO-${id}-1`);
    const p2 = await product(`zz Reorder ${id} two`, 400, `RO-${id}-2`);
    const [A, sub, B] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const name = `zz Reorder ${id}`;
    const menu = (
      await register<{ data: Menu }>("POST", "/v1/menus", {
        brand_id: devLocal().brandId,
        name,
        sections: [
          { id: A, name: "Section A", items: [{ product_id: p1.id }, { product_id: p2.id }] },
          { id: sub, name: "Sub of A", parent_id: A, items: [] },
          { id: B, name: "Section B", items: [] },
        ],
      })
    ).data;
    await signIn(page, "/menu/menus");
    await chooseMenu(page, name);
    expect(await sectionOrder(page)).toEqual(["Section A", "Sub of A", "Section B"]);

    // As the report did it: Section B's handle dragged onto Section A's, then moved back down with the keyboard.
    await pointerDrag(page, page.getByRole("button", { name: "Reorder Section B" }), page.getByRole("button", { name: "Reorder Section A" }));
    await expect.poll(() => sectionOrder(page)).toEqual(["Section B", "Section A", "Sub of A"]);
    await keyboardMove(page, page.getByRole("button", { name: "Reorder Section B" }), "ArrowDown");
    await expect.poll(() => sectionOrder(page)).toEqual(["Section A", "Sub of A", "Section B"]);
    await keyboardMove(page, page.getByRole("button", { name: "Reorder Section B" }), "ArrowUp");
    await expect.poll(() => sectionOrder(page)).toEqual(["Section B", "Section A", "Sub of A"]);

    const items = () => page.getByRole("button", { name: /^Reorder zz Reorder / }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(await items()).toEqual([`Reorder ${p1.name}`, `Reorder ${p2.name}`]);
    await keyboardMove(page, page.getByRole("button", { name: `Reorder ${p1.name}` }), "ArrowDown");
    await expect.poll(items).toEqual([`Reorder ${p2.name}`, `Reorder ${p1.name}`]);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
    const saved = (await register<{ data: Menu }>("GET", `/v1/menus/${menu.id}`)).data;
    const tops = saved.sections.filter((s) => !s.parent_id).sort((x, y) => x.sort - y.sort);
    expect(tops.map((s) => s.name)).toEqual(["Section B", "Section A"]);
    expect(tops[1]!.items.slice().sort((x, y) => x.sort - y.sort).map((i) => i.product_id)).toEqual([p2.id, p1.id]);
  });

  test("New menu: Cancel leaves no name and no error behind", async ({ page, watch }) => {
    watch.allow({ status: 409, url: /\/api\/v1\/menus$/, why: "the route answers the new menu with a refusal" });
    await signIn(page, "/menu/menus");
    // The register refuses this one menu: the route answers as the register does for a conflict.
    await page.route(/\/api\/v1\/menus$/, (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "state_conflict", message: "A record with the same unique value already exists", remedy: "Use a different value or update the existing record." }) }) : route.fallback(),
    );
    await page.getByRole("button", { name: "Add menu" }).click();
    const dialog = page.getByRole("dialog", { name: "New menu" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Refused menu");
    await dialog.getByRole("button", { name: "Add menu" }).click();
    await expect(dialog).toContainText("same unique value");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Add menu" }).click();
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("");
    await expect(dialog).not.toContainText("same unique value");
  });

  test("Add product: a SKU another product has is refused under SKU", async ({ page, watch }) => {
    watch.allow({ status: 409, url: /\/api\/v1\/products$/, why: "the register refuses the duplicate SKU" });
    const id = run();
    const taken = await product(`zz Sku taken ${id}`, 300, `SKU-${id}`);
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(`zz Sku second ${id}`);
    await sheet.getByRole("textbox", { name: "SKU" }).fill(taken.sku!);
    await sheet.getByRole("textbox", { name: /Base price|Price/ }).first().fill("3");
    await sheet.getByRole("button", { name: "Add product" }).click();
    const sku = sheet.getByRole("textbox", { name: "SKU" });
    await expect(sku).toHaveAttribute("aria-invalid", "true");
    await expect(sku).toHaveAccessibleDescription(/Another product already uses this SKU/);
    await shot(sheet, shotPath("product-sku-refused"));
  });

  test("Add category: a top-level name already in use is said before it is saved", async ({ page }) => {
    const name = `zz Twice ${run()}`;
    await register("POST", "/v1/categories", { name, parent_id: null });
    await signIn(page, "/menu/categories");
    await page.getByRole("button", { name: "Add category" }).click();
    const sheet = page.getByRole("dialog");
    const field = sheet.getByRole("textbox", { name: "Name" });
    await field.fill(name.toUpperCase());
    await expect(sheet).toContainText(`Another category is already called ${name} at the top level.`);
    await shot(sheet, shotPath("category-same-name"));
    // A sub-category of another parent may share the name: only siblings are compared.
    await field.fill("Cold drinks x");
    await expect(sheet).not.toContainText("Another category");
  });

  test("Categories: Move down, Move down, Move up ends one place down, after a reload too", async ({ page }) => {
    const id = run();
    // Three of our own at the end of the top level, so the moves are among them. The one that moves is named last, so
    // a tie in sort order would put it after the others, as the register's order does.
    const top = (await register<{ data: Category[] }>("GET", "/v1/categories")).data.filter((c) => !c.parent_id);
    const base = Math.max(0, ...top.map((c) => c.sort)) + 10;
    for (const [n, sort] of [["c", base], ["a", base + 1], ["b", base + 2]] as const) {
      const made = (await register<{ data: Category }>("POST", "/v1/categories", { name: `zz Move ${id} ${n}`, parent_id: null })).data;
      await register("PATCH", `/v1/categories/${made.id}`, { sort });
    }
    const order = async () => {
      const all = (await register<{ data: Category[] }>("GET", "/v1/categories")).data.filter((c) => !c.parent_id && !c.archived);
      return all.sort((x, y) => x.sort - y.sort || x.name.localeCompare(y.name, "en")).map((c) => c.name).filter((n) => n.includes(`Move ${id}`));
    };
    await signIn(page, "/menu/categories");
    const first = `zz Move ${id} c`;
    expect(await order()).toEqual([first, `zz Move ${id} a`, `zz Move ${id} b`]);
    const rowIndex = () => page.getByRole("button", { name: /^Move .* up$/ }).evaluateAll((els, n) => els.findIndex((e) => e.getAttribute("aria-label") === `Move ${n} up`), first);
    const start = await rowIndex();
    const down = page.getByRole("button", { name: `Move ${first} down` });
    const up = page.getByRole("button", { name: `Move ${first} up` });
    // Each press waits for the row to move, as a person waits to see it, and no longer.
    await down.click();
    await expect.poll(rowIndex, { intervals: [50] }).toBeGreaterThan(start);
    const once = await rowIndex();
    await expect(down).toBeEnabled();
    await down.click();
    await expect.poll(rowIndex, { intervals: [50] }).toBeGreaterThan(once);
    await expect(up).toBeEnabled();
    await up.click();
    await expect.poll(rowIndex, { intervals: [50] }).toBeLessThan(once + 1);
    await expect(down).toBeEnabled();
    await expect.poll(order).toEqual([`zz Move ${id} a`, first, `zz Move ${id} b`]);
    await page.reload();
    await expect.poll(rowIndex).toBe(once);
  });

  // The same double-click guard as Categories, found by looking for the pattern elsewhere: a table moved with the arrow
  // keys and back sends a change word for word like one a moment earlier.
  test("Floor: a table moved right, left and right with the keyboard ends one place right", async ({ page }) => {
    const id = run();
    const outletId = devLocal().outletId;
    const area = (await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name: `zz Moves ${id}`, sort: 62 })).data;
    const table = (await register<{ data: { id: string; x: number } }>("POST", "/v1/tables", { outlet_id: outletId, area_id: area.id, name: `M${id}`, x: 2, y: 2, w: 2, h: 2 })).data;
    try {
      await signIn(page, "/floor");
      await page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name: `zz Moves ${id}`, exact: true }).click();
      const tile = page.getByRole("button", { name: new RegExp(`^M${id},`) });
      await tile.focus();
      const xNow = async () => (await register<{ data: { id: string; x: number }[] }>("GET", `/v1/tables?outlet_id=${outletId}`)).data.find((t) => t.id === table.id)?.x;
      const left = () => tile.evaluate((e) => (e as HTMLElement).style.left);
      // Each change the browser sends, answered; the guard's shared answer sends none.
      let patched = 0;
      page.on("response", (r) => {
        if (r.request().method() === "PATCH" && r.url().includes(`/v1/tables/${table.id}`)) patched++;
      });
      const at2 = await left();
      // Each key waits only for the tile to move, so all three are sent within the guard's second.
      await page.keyboard.press("ArrowRight");
      await expect.poll(left).not.toBe(at2);
      const at3 = await left();
      await page.keyboard.press("ArrowLeft");
      await expect.poll(left).toBe(at2);
      await page.keyboard.press("ArrowRight");
      await expect.poll(left).toBe(at3);
      // Still there once every change has been answered and the plan read again.
      await expect.poll(() => patched).toBe(3);
      await expect.poll(xNow).toBe(3);
      await expect.poll(left).toBe(at3);
    } finally {
      await register("PATCH", `/v1/tables/${table.id}`, { archived: true });
    }
  });
  test("Add product: a blank SKU gets the next number, shown once saved", async ({ page }) => {
    const id = run();
    const name = `zz Auto sku ${id}`;
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product" }).click();
    const sheet = page.getByRole("dialog", { name: "New product" });
    // No hint under SKU: a blank one still gets the next number, which the list shows once saved.
    await expect(sheet.getByRole("textbox", { name: "SKU" })).toHaveAccessibleDescription("");
    await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await sheet.getByRole("textbox", { name: /Base price|Price/ }).first().fill("3");
    await sheet.getByRole("button", { name: "Add product" }).click();
    await expect(sheet).toBeHidden();
    const saved = (await register<{ data: Product[] }>("GET", `/v1/products?q=${encodeURIComponent(name)}`)).data[0]!;
    expect(saved.sku).toMatch(/^\d{4,}$/);
    await page.getByRole("searchbox", { name: "Search products" }).fill(name);
    const row = page.getByRole("row", { name: new RegExp(name) });
    // The search is applied a moment after typing, and until then the whole list is shown, this product far down it:
    // a click there could land as the search's one row moved to the top. The header and the one product first.
    await expect(page.getByRole("row")).toHaveCount(2);
    await expect(row).toContainText(saved.sku!);
    await row.click();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await expect(page.getByRole("dialog", { name }).getByRole("textbox", { name: "SKU" })).toHaveValue(saved.sku!);
  });

  test("Product sheet: says which printers its tags reach, and adds a printer's tag in one click", async ({ page }) => {
    const { outletId } = devLocal();
    const printer = (pid: string, name: string, over: Record<string, unknown>) => ({ id: pid, outlet_id: outletId, name, ip: "10.0.0.1", port: 9100, paper_width: "80mm", role: "kitchen", station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], copies: 1, backup_printer_id: null, is_default_kitchen: false, supports_status: true, code_page_cjk: false, cut: true, beep: false, archived: false, ...over });
    // The demo outlet has no printers: these answer the sheet's read of them, and print nothing.
    const printers = [printer("00000000-0000-4000-8000-0000000000a1", "Grill", { include_tags: ["grill"] }), printer("00000000-0000-4000-8000-0000000000a2", "Bar", { include_tags: ["bar"], order_types: ["delivery"] }), printer("00000000-0000-4000-8000-0000000000a3", "Pass", { is_default_kitchen: true })];
    await page.route(/\/api\/v1\/printers(\?|$)/, (route) => (route.request().method() === "GET" ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: printers, next_cursor: null }) }) : route.fallback()));
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product" }).click();
    const sheet = page.getByRole("dialog", { name: "New product" });
    // No caption under Tags: "Prints to" says what the tags do for this product.
    await expect(sheet.getByText(/Tags send items to printers/)).toHaveCount(0);
    await expect(sheet.getByText("Prints to: Pass")).toBeVisible();
    await sheet.getByRole("button", { name: "Add tag grill" }).click();
    await expect(sheet.getByText("Prints to: Grill")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Remove grill" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Add tag grill" })).toHaveCount(0);
    // A printer for some orders is named with its limit, and the printer that takes the rest.
    await sheet.getByRole("button", { name: "Remove grill" }).click();
    await sheet.getByRole("button", { name: "Add tag bar" }).click();
    await expect(sheet.getByText("Prints to: Bar (delivery only), otherwise Pass")).toBeVisible();
    await shot(sheet, shotPath("product-prints-to"));
  });

  test("Product, category and modifier group sheets ask before typed input is dropped", async ({ page }) => {
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product" }).click();
    const sheet = page.getByRole("dialog", { name: "New product" });
    const name = sheet.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Half typed");
    const discard = page.getByRole("alertdialog", { name: "Discard changes?" });
    // Escape, the scrim, the × and Cancel all ask.
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await shot(page, shotPath("product-discard"));
    await discard.getByRole("button", { name: "Keep editing" }).click();
    await expect(discard).toBeHidden();
    await expect(name).toHaveValue("Half typed");
    await page.mouse.click(20, 450);
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Keep editing" }).click();
    await expect(discard).toBeHidden();
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Keep editing" }).click();
    await expect(discard).toBeHidden();
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await discard.getByRole("button", { name: "Discard changes" }).click();
    await expect(sheet).toBeHidden();
    // Untouched, it closes at once.
    await page.getByRole("button", { name: "Add product" }).click();
    await expect(name).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(discard).toHaveCount(0);

    for (const [path, add, title] of [["/menu/categories", "Add category", "New category"], ["/menu/modifiers", "Add modifier group", "New modifier group"]] as const) {
      await page.goto(page.url().replace(/\/menu\/.*/, path));
      await page.getByRole("button", { name: add }).click();
      const other = page.getByRole("dialog", { name: title });
      await other.getByRole("textbox", { name: "Name", exact: true }).fill("Half typed");
      await other.getByRole("button", { name: "Cancel" }).click();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      // The focus is back on Cancel once the question has gone, and Escape asks again.
      await expect(other.getByRole("button", { name: "Cancel" })).toBeFocused();
      await expect(other.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Half typed");
      await page.keyboard.press("Escape");
      await discard.getByRole("button", { name: "Discard changes" }).click();
      await expect(other).toBeHidden();
    }
  });

  test("Product sheet: New modifier group opens over it and attaches the group it adds", async ({ page }) => {
    const id = run();
    const option = await product(`zz Option ${id}`, 0, `OPT-${id}`);
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product" }).click();
    const sheet = page.getByRole("dialog", { name: "New product" });
    await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(`zz With group ${id}`);
    await sheet.getByRole("textbox", { name: /Base price|Price/ }).first().fill("4");
    const opener = sheet.getByRole("button", { name: "New modifier group" });
    await opener.click();
    const group = page.getByRole("dialog", { name: "New modifier group" });
    await expect(group).toBeVisible();
    await expect(group.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
    // Escape with nothing typed closes the group's sheet alone, and the focus goes back to the button.
    await page.keyboard.press("Escape");
    await expect(group).toBeHidden();
    await expect(sheet).toBeVisible();
    await expect(opener).toBeFocused();
    await opener.click();
    await group.getByRole("textbox", { name: "Name", exact: true }).fill(`zz Group ${id}`);
    const search = group.getByRole("searchbox", { name: "Add an option" });
    await search.fill(option.name);
    await group.getByRole("list", { name: "Results" }).getByRole("button", { name: new RegExp(option.name) }).first().click();
    await shot(page, shotPath("product-new-group-stacked"));
    await group.getByRole("button", { name: "Add modifier group" }).click();
    await expect(group).toBeHidden();
    await expect(sheet).toContainText(`zz Group ${id}`);
    await sheet.getByRole("button", { name: "Add product" }).click();
    await expect(sheet).toBeHidden();
    const saved = (await register<{ data: (Product & { modifier_group_ids: string[] })[] }>("GET", `/v1/products?q=${encodeURIComponent(`zz With group ${id}`)}`)).data[0]!;
    const groups = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/modifier-groups?limit=500")).data;
    expect(saved.modifier_group_ids).toEqual([groups.find((g) => g.name === `zz Group ${id}`)!.id]);
  });

  test("Products: Select, two rows, Archive 2 asks once and archives both", async ({ page }) => {
    const id = run();
    const a = await product(`zz Archive ${id} A`, 300, `AR-${id}-A`);
    const b = await product(`zz Archive ${id} B`, 400, `AR-${id}-B`);
    const kept = await product(`zz Archive ${id} C`, 500, `AR-${id}-C`);
    await signIn(page, "/menu/products");
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Search products" }).fill(`AR-${id}`);
      await expect(page.getByRole("row")).toHaveCount(4, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await expect(page.getByRole("button", { name: "Archive 0" })).toBeDisabled();
    await page.getByRole("row", { name: new RegExp(a.name) }).click();
    await page.getByRole("row", { name: new RegExp(b.name) }).click();
    await shot(page, shotPath("products-select-archive"));
    await page.getByRole("button", { name: "Archive 2" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Archive 2 products?" });
    await shot(confirm, shotPath("products-archive-confirm"));
    await confirm.getByRole("button", { name: "Archive 2 products" }).click();
    await expect(confirm).toBeHidden();
    // The list leaves select mode and shows only the one left.
    await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(2);
    await expect(page.getByRole("row", { name: new RegExp(kept.name) })).toBeVisible();
    const after = (await register<{ data: (Product & { archived: boolean })[] }>("GET", `/v1/products?q=AR-${id}&include_archived=true&limit=10`)).data;
    expect(Object.fromEntries(after.map((p) => [p.id, p.archived]))).toEqual({ [a.id]: true, [b.id]: true, [kept.id]: false });
  });

  test("Menus: a product's name opens its sheet; saved, the row changes and the unsaved order stays", async ({ page }) => {
    const id = run();
    const p1 = await product(`zz Edit ${id} one`, 300, `ED-${id}-1`);
    const p2 = await product(`zz Edit ${id} two`, 400, `ED-${id}-2`);
    const name = `zz Edit ${id}`;
    const menu = (await register<{ data: Menu }>("POST", "/v1/menus", { brand_id: devLocal().brandId, name, sections: [{ name: "Section A", items: [{ product_id: p1.id }, { product_id: p2.id }] }] })).data;
    await signIn(page, "/menu/menus");
    await chooseMenu(page, name);
    const items = () => page.getByRole("button", { name: /^Reorder zz Edit / }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    // An unsaved change first: the two products swapped.
    await keyboardMove(page, page.getByRole("button", { name: `Reorder ${p1.name}` }), "ArrowDown");
    await expect.poll(items).toEqual([`Reorder ${p2.name}`, `Reorder ${p1.name}`]);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await page.getByRole("button", { name: `Edit ${p1.name}` }).click();
    const sheet = page.getByRole("dialog", { name: p1.name });
    await expect(sheet.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(p1.name);
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot(page, shotPath("menus-product-sheet"));
    const renamed = `zz Edit ${id} renamed`;
    await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await expect(page.getByRole("button", { name: `Edit ${renamed}` })).toBeVisible();
    await expect.poll(items).toEqual([`Reorder ${p2.name}`, `Reorder ${renamed}`]);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await shot(page, shotPath("menus-product-renamed"));
    expect((await register<{ data: Product }>("GET", `/v1/products/${p1.id}`)).data.name).toBe(renamed);
    // The menu itself is as it was until the order is saved.
    const stored = (await register<{ data: Menu }>("GET", `/v1/menus/${menu.id}`)).data;
    expect(stored.sections[0]!.items.slice().sort((x, y) => x.sort - y.sort).map((i) => i.product_id)).toEqual([p1.id, p2.id]);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  });
});
