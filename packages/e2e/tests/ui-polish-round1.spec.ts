import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { API, devLocal, expect, freeTable, keyIn, pairAndSignIn, register, settleOrder, SG_ADMIN, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * UI polish, round 1: one test per item, each leaving its screenshots in the test's output (both themes where the
 * screen is themed). The assertions are the look the item asks for.
 */
const MANAGER_PIN = "222222";
const out = (name: string) => test.info().outputPath(`${name}.png`);
const signIn = (page: Page, path: string) => signInBackOffice(page, SG_ADMIN, devLocal().admin_password, path);
const run = () => `${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 100)}`;

async function setTheme(page: Page, theme: "day" | "service") {
  await page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
  await page.waitForTimeout(150);
}

/** A shot in each theme, the page put back to Day after. */
async function bothThemes(page: Page, name: string) {
  for (const theme of ["day", "service"] as const) {
    await setTheme(page, theme);
    await shot(page, out(`${name}-${theme}`));
  }
  await setTheme(page, "day");
}

test.describe("back office", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

  test("1: Settings > Stations: Lock after reads as its own field and its menu leaves its label in view", async ({ page }) => {
    await signIn(page, "/settings/stations");
    await page.getByRole("row").filter({ hasText: /POS station|Counter|Till|Station/ }).first().click();
    const sheet = page.getByRole("dialog");
    const trigger = sheet.getByRole("button", { name: /Lock after/ });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const list = page.getByRole("listbox");
    await expect(list).toBeVisible();
    await page.waitForTimeout(300);
    await bothThemes(page, "1-stations-lock-after-open");
    const label = sheet.getByText("Lock after", { exact: true });
    const l = (await label.boundingBox())!;
    const m = (await list.boundingBox())!;
    expect(m.y + m.height <= l.y || m.y >= l.y + l.height, "the menu does not cover its own label").toBe(true);
    await page.keyboard.press("Escape");
    // Its own field: a section of its own, not under Home screen in the same group.
    const home = sheet.getByText("Home screen", { exact: true });
    const lockSection = label.locator("xpath=ancestor::section[1]");
    const homeSection = home.locator("xpath=ancestor::section[1]");
    expect(await lockSection.evaluate((s) => s.outerHTML)).not.toBe(await homeSection.evaluate((s) => s.outerHTML));
  });

  test("3 and 5: the product sheet has no helper captions, and New modifier group stacks on it", async ({ page }) => {
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Add product", exact: true }).click();
    const product = page.getByRole("dialog").first();
    await expect(product.getByRole("heading", { name: "New product" })).toBeVisible();
    await page.waitForTimeout(300);
    await bothThemes(page, "5-product-sheet-new");
    await product.getByRole("heading", { name: "Tags" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await bothThemes(page, "5-product-sheet-tags");
    const captions = [await product.getByText("Groups products in reports and pricing.").count(), await product.getByText(/Leave blank to get the next number/).count(), await product.getByText(/Tags send items to printers/).count()];

    await product.getByRole("button", { name: "New modifier group" }).click();
    const dialogs = page.getByRole("dialog");
    await expect(dialogs).toHaveCount(2);
    await expect(dialogs.nth(1).getByRole("heading", { name: "New modifier group" })).toBeVisible();
    await page.waitForTimeout(400);
    await bothThemes(page, "3-new-modifier-group-over-product");
    const outer = (await dialogs.nth(0).boundingBox())!;
    const inner = (await dialogs.nth(1).boundingBox())!;
    expect(inner.width, "the nested sheet is no wider than the product sheet").toBeLessThanOrEqual(outer.width);
    expect(inner.x, "the product sheet's edge shows beside it").toBeGreaterThan(outer.x);
    expect(captions, "no captions under Category, SKU or Tags").toEqual([0, 0, 0]);
  });

  test("6: the products selection bar says the count once per action, with no N selected", async ({ page }) => {
    await signIn(page, "/menu/products");
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("row", { name: /Kopi Peng/ }).click();
    await page.getByRole("row", { name: /Laksa/ }).click();
    await expect(page.getByRole("button", { name: "Set prices for 2" })).toBeVisible();
    await page.waitForTimeout(200);
    await bothThemes(page, "6-products-selection-bar");
    await expect(page.getByText("2 selected", { exact: true })).toHaveCount(0);
  });

  test("7: the new discount sheet has no helper captions", async ({ page }) => {
    await signIn(page, "/pricing/rules");
    await page.getByRole("button", { name: "Add discount", exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("heading", { name: "New discount" })).toBeVisible();
    await page.waitForTimeout(300);
    await bothThemes(page, "7-rule-sheet-new");
    await sheet.getByText("Applies to", { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await bothThemes(page, "7-rule-sheet-applies-to");
    await expect(sheet.getByText(/Every change saves as a new version/)).toHaveCount(0);
    await expect(sheet.getByText("Exclusions win over the scope.")).toHaveCount(0);
  });

  test("8: Menu > Import: the mapping grid shows a field's note only while its select is in use; one short line at the foot", async ({ page }) => {
    await signIn(page, "/menu/import");
    const file = test.info().outputPath("products.csv");
    writeFileSync(file, `name,price,sku,tags\nPolish tea ${run()},3.50,,drinks\n`);
    await page.locator("input[type=file]").setInputFiles(file);
    await expect(page.getByRole("button", { name: "Column for name" })).toHaveText("name");
    await page.waitForTimeout(300);
    await bothThemes(page, "8-import-mapping");
    // A note is the select's description and stays in the page, visually hidden (1px, sr-only) until its row is in use.
    const sku = page.getByRole("button", { name: "Column for sku" });
    const noteOf = async (select: typeof sku) => page.locator(`[id="${await select.getAttribute("aria-describedby")}"]`);
    const shown = async (note: Awaited<ReturnType<typeof noteOf>>) => ((await note.boundingBox())?.width ?? 0) > 1;
    const described = page.locator("button[aria-describedby]");
    expect(await described.count()).toBeGreaterThan(1);
    for (const select of await described.all()) expect(await shown(await noteOf(select))).toBe(false);
    await expect(sku).toHaveAccessibleDescription("Made up when blank");
    // Every row is as tall as a row without a note, and each field's name sits on its select's centre line.
    const rows = page.locator("div.group").filter({ has: page.locator("button[aria-label^='Column for ']") });
    const heights = await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    expect(heights.length).toBeGreaterThan(4);
    for (const h of heights) expect(h).toBe(heights[0]);
    const centred = async (field: string) => {
      const select = page.locator(`button[aria-label="Column for ${field}"]`);
      const name = page.locator("div.group").filter({ has: select }).locator("span.font-mono");
      const [n, s] = [await name.boundingBox(), await select.boundingBox()];
      expect(Math.abs(n!.y + n!.height / 2 - (s!.y + s!.height / 2))).toBeLessThanOrEqual(1);
    };
    for (const field of ["name", "sku", "price"]) await centred(field);
    // Required fields stay marked.
    await expect(page.getByText("required", { exact: true })).toHaveCount(2);
    // Showing a note moves nothing: every element but the note (and the out-of-flow line that holds it) keeps its box.
    const noteId = await sku.getAttribute("aria-describedby");
    const boxes = () =>
      page.evaluate((id) => {
        const note = document.getElementById(id!)!;
        return Array.from(document.body.querySelectorAll("*")).filter((e) => e !== note && e !== note.parentElement).map((e) => JSON.stringify(e.getBoundingClientRect()));
      }, noteId);
    const before = await boxes();
    await sku.focus();
    expect(await shown(await noteOf(sku))).toBe(true);
    await expect(sku).toHaveAccessibleDescription("Made up when blank");
    const after = await boxes();
    expect(after.length).toBe(before.length);
    after.forEach((box, i) => expect(box, `element ${i}`).toBe(before[i]));
    for (const field of ["name", "sku", "price"]) await centred(field);
    await bothThemes(page, "8-import-mapping-sku-focused");
    const tags = page.getByRole("button", { name: "Column for tags" });
    await tags.click();
    expect(await shown(await noteOf(tags))).toBe(true);
    await expect(tags).toHaveAccessibleDescription("Separated by ; or |");
    await page.keyboard.press("Escape");
    await expect(page.getByText("Re-running is safe.")).toHaveCount(0);
    await expect(page.getByText("Used when a menus or layouts file has no brand column.")).toHaveCount(0);
    await expect(page.getByText("Used when an areas file has no outlet column.")).toHaveCount(0);
  });
});

/* ------------------------------------------------------------------ POS */

test.describe("POS", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("2: a held course fires with Fire, and its held lines are marked held as loose held lines are", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const merchant = await register<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant");
    const courseNames = merchant.data.settings.course_names;
    const products = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=100")).data;
    const pid = (name: string) => products.find((p) => p.name === name)!.id;
    const table = await freeTable(undefined, { inArea: true });
    const orderId = crypto.randomUUID();
    await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", "Mains"] });
    try {
      await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
      await register("POST", `/v1/orders/${orderId}/lines`, {
        lines: [
          { line_id: crypto.randomUUID(), product_id: pid("Popiah"), quantity: 1, course_no: 1 },
          { line_id: crypto.randomUUID(), product_id: pid("Hokkien Mee"), quantity: 2, course_no: 2, hold: true },
          { line_id: crypto.randomUUID(), product_id: pid("Kopi"), quantity: 1, hold: true },
        ],
      });
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).first().click();
      const order = page.getByRole("region", { name: "Order" });
      const mains = order.getByRole("group", { name: "Mains", exact: true });
      await expect(mains).toContainText("Held");
      await page.waitForTimeout(400);
      await bothThemes(page, "2-held-course");
      await expect(mains.getByRole("button", { name: "Fire Mains" })).toBeVisible();
      await expect(mains.getByRole("button", { name: "Send Mains" })).toHaveCount(0);
      // The line says it is held, as the loose held Kopi does.
      await expect(order.getByRole("button", { name: "1 Kopi, held" })).toBeVisible();
      await expect(mains.getByRole("button", { name: "2 Hokkien Mee, held" })).toBeVisible();
    } finally {
      await settleOrder(orderId);
      await register("PATCH", "/v1/merchant/settings", { course_names: courseNames });
    }
  });

  test("4: a freshly paired station is Day at 20:00; set to Auto, the lock screen keeps the schedule after Lock; the PIN dots read on the card", async ({ page }) => {
    const { outletId, stationId, brandId } = devLocal();
    const outlet = (await register<{ data: { id: string; service_theme_from: string | null }[] }>("GET", "/v1/outlets")).data.find((o) => o.id === outletId)!;
    // The outlet's schedule as a new outlet has it (Service from 18:00), and the till's clock at 20:00 in Singapore.
    await register("PATCH", `/v1/outlets/${outletId}`, { service_theme_from: "18:00" });
    const evening = new Date();
    evening.setUTCHours(12, 0, 0, 0);
    await page.clock.setFixedTime(evening);
    try {
      // A device set to dark changes nothing: only a choice on the station does.
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("about:blank");
      const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, {});
      await page.goto(`${WEB}/pos`);
      await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 180_000 });
      await page.getByRole("textbox", { name: "Pairing code from the back office" }).fill(data.code);
      await page.getByRole("button", { name: "Pair this iPad", exact: true }).click();
      await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
      await page.waitForTimeout(1500);
      await shot(page, out("4a-lock-fresh-pairing"));
      const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? "day");
      expect(await theme(), "a fresh station is Day in the evening: no one chose otherwise").toBe("day");
      await expect(page.locator('meta[name="theme-color"]'), "the browser bar in Day's background, whatever the device's setting").toHaveAttribute("content", "#f9f9f9");
      await keyIn(page, "PIN keys", MANAGER_PIN);
      await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
      expect(await theme(), "signed in, still Day").toBe("day");
      // Auto, chosen from the user menu, follows the outlet's schedule: Service at 20:00, on the lock screen too.
      await page.getByRole("button", { name: /Open user menu/ }).click();
      await page.getByRole("menuitem", { name: /Theme by schedule/ }).click();
      await expect.poll(theme).toBe("service");
      await page.getByRole("banner").getByRole("button", { name: "Lock", exact: true }).click();
      await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
      await page.waitForTimeout(800);
      await shot(page, out("4a-lock-after-sign-in"));
      expect(await theme(), "the lock screen keeps the station's Auto after Lock").toBe("service");

      // 4b: three digits in, in each theme; filled dots read on the card without an accent (the demo brand has none)
      // and with a light one (darkened for the Day card, ink in Service).
      const dotRatio = () =>
        page.locator('[role="status"][aria-label="3 of 6 digits entered"] > span').first().evaluate((el) => {
          const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
          const lum = (c: string) => {
            const [r, g, b] = rgb(c).map((v) => {
              const x = v / 255;
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          let card: Element | null = el.parentElement;
          while (card && /rgba\(.*, 0\)$|transparent/.test(getComputedStyle(card).backgroundColor)) card = card.parentElement;
          const [a, b] = [lum(getComputedStyle(el).backgroundColor), lum(getComputedStyle(card!).backgroundColor)].sort((x, y) => y - x);
          return (a! + 0.05) / (b! + 0.05);
        });
      for (const accent of [null, "#ffd84d"] as const) {
        if (accent) {
          await register("PATCH", `/v1/brands/${brandId}`, { accent_color: accent });
          await page.reload();
          await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
          await expect.poll(() => page.locator("main").evaluate((m) => (m as HTMLElement).style.getPropertyValue("--brand-accent"))).not.toBe("");
        }
        await keyIn(page, "PIN keys", "123");
        for (const theme of ["day", "service"] as const) {
          await setTheme(page, theme);
          await shot(page, out(`4b-pin-dots-${accent ? "accent" : "no-accent"}-${theme}`));
          expect(await dotRatio(), `filled PIN dot against the card (${accent ?? "no accent"}, ${theme})`).toBeGreaterThanOrEqual(3);
        }
        await setTheme(page, "day");
      }
      await setTheme(page, "day");
    } finally {
      await register("PATCH", `/v1/brands/${brandId}`, { accent_color: null });
      await register("PATCH", `/v1/outlets/${outletId}`, { service_theme_from: outlet.service_theme_from });
    }
  });
});

/* The order panel at the suite's own size (Desktop Chrome, 1280 x 720), where review5-front.spec.ts W5 measures it. */
test.describe("POS at 1280", () => {
  test("9: the QR order waiting header keeps the guest's whole name at the widest time of day", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const products = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=100")).data;
    const pid = (name: string) => products.find((p) => p.name === name)!.id;
    const table = await freeTable(undefined, { inArea: true });
    const orderId = crypto.randomUUID();
    await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
    try {
      await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: pid("Kopi"), quantity: 1 }] });
      await register("POST", `/v1/orders/${orderId}/fire`, {});
      const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
      const s = await fetch(`${API}/v1/guest/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: qr.data.url.split("/t/")[1], device_id: `polish-${crypto.randomUUID()}` }) });
      const guest = ((await s.json()) as { data: { guest_token: string } }).data.guest_token;
      const r = await fetch(`${API}/v1/guest/rounds`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${guest}`, "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ round_id: crypto.randomUUID(), guest_name: "Konstantina", lines: [{ line_id: crypto.randomUUID(), product_id: pid("Otah"), quantity: 1 }] }) });
      expect(r.status).toBe(201);

      let at: string | null = null;
      await page.route(/\/v1\/outlets\/[^/]+\/rounds\?/, async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { data: { submitted_at: string }[] };
        if (at) for (const x of body.data) x.submitted_at = at;
        await route.fulfill({ response: res, json: body });
      });
      await pairAndSignIn(page, MANAGER_PIN);
      // The widest time of day in the till's clock and font, given to the waiting round as its time.
      const widest = await page.evaluate(() => {
        const f = new Intl.DateTimeFormat("en-SG", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Singapore" });
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = `13px ${getComputedStyle(document.body).fontFamily}`;
        const day = new Date();
        day.setUTCHours(0, 0, 0, 0);
        let best = { at: day.toISOString(), w: 0, text: "" };
        for (let m = 0; m < 1440; m++) {
          const at = new Date(day.getTime() + m * 60_000);
          const text = f.format(at);
          const w = ctx.measureText(text).width;
          if (w > best.w) best = { at: at.toISOString(), w, text };
        }
        return best;
      });
      at = widest.at;
      // The rounds read goes stale after 5 s: the order screen reads it again, with the widest time.
      await page.waitForTimeout(5_500);
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).first().click();
      const panel = page.getByRole("region", { name: "Order" });
      const name = panel.getByText("Konstantina", { exact: false }).first();
      await expect(name).toBeVisible();
      await expect(panel.locator("[title^='QR order waiting']")).toHaveAttribute("title", new RegExp(widest.text.replace(/\s/g, "\\s")));
      await page.waitForTimeout(300);
      await bothThemes(page, "9-waiting-header-widest-time");
      const cut = await panel.locator("[title^='QR order waiting']").evaluate((header) => {
        const els = Array.from(header.querySelectorAll("span")).filter((e) => e.textContent?.includes("Konstantina") && !e.querySelector("span"));
        return els.map((e) => e.scrollWidth > e.clientWidth + 0.5);
      });
      expect(cut, `the name is whole beside ${widest.text}`).toEqual([false]);
    } finally {
      await settleOrder(orderId);
    }
  });
});
