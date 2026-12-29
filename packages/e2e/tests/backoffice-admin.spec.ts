import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, keepsAppCookies, leaveToday, register, SG_ADMIN, shot, signInBackOffice, test, TWIN_ADMIN, WEB } from "./fixtures";

/**
 * What two Admins found driving the back office: the scope picker, archived customers, the floor's save status, a
 * person added outside the scope, and Settings and Pricing details. Each test is the report's steps. Set
 * E2E_SHOTS=<dir> to keep a screenshot of each screen at 1440×900 (the before and after of the change).
 */
const SHOTS = process.env.E2E_SHOTS;
const snap = async (page: Page, name: string) => {
  if (!SHOTS) return;
  // Once a sheet or a popover has finished coming in: no animation is still running.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  await shot(page, `${SHOTS}/${test.info().project.name}-${name}.png`);
};
const stamp = () => String(Date.now()).slice(-6);
const twin = <T>(method: string, path: string, body?: unknown) => register<T>(method, path, body, TWIN_ADMIN);

async function signIn(page: Page, email = SG_ADMIN, path = "/today") {
  await signInBackOffice(page, email, devLocal().admin_password, path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

/**
 * WebKit on a production build drops the Secure scope cookie /api/prefs sets on http://localhost (keepsAppCookies), and
 * does not take a Set-Cookie from a fulfilled route either, so a scope chosen there would not stick. There the request
 * still goes to the app (which writes it to the register), and the scope it sent is remembered as a non-Secure cookie
 * before the page has its answer, so the page's refresh reads it as it would the app's own.
 */
async function keepScopeCookie(page: Page) {
  if (keepsAppCookies(page)) return;
  await page.route("**/api/prefs", async (route) => {
    const answer = await route.fetch();
    const scope = (route.request().postDataJSON() as { scope?: { brandId: string; outletId: string | null } }).scope;
    if (answer.ok() && scope) await rememberScope(page, scope);
    await route.fulfill({ response: answer });
  });
}

/** A scope remembered for this browser, as the sign-in form leaves it from the register (not Secure, so WebKit keeps it). */
async function rememberScope(page: Page, scope: { brandId: string; outletId: string | null }) {
  await page.context().addCookies([{ name: "sail_scope", value: JSON.stringify(scope), url: WEB, httpOnly: true, sameSite: "Lax" }]);
}

/** Presses until what it opens is there: a press before the page has hydrated does nothing. */
async function openWith(trigger: Locator, opened: Locator) {
  await expect(async () => {
    await trigger.click({ timeout: 5_000 });
    await expect(opened).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 120_000 });
}

/** The Twin Group's second brand and its two outlets (brand-scope.spec.ts makes the same ones, by the same names). */
async function quayCoffee() {
  const brands = (await twin<{ data: { id: string; name: string }[] }>("GET", "/v1/brands")).data;
  const brandId = brands.find((b) => b.name === "Quay Coffee")?.id ?? (await twin<{ data: { id: string } }>("POST", "/v1/brands", { name: "Quay Coffee" })).data.id;
  const have = (await twin<{ data: { id: string; name: string }[] }>("GET", "/v1/outlets")).data;
  const outlet = async (name: string) => have.find((o) => o.name === name)?.id ?? (await twin<{ data: { id: string } }>("POST", "/v1/outlets", { name, brand_id: brandId })).data.id;
  return { brandId, dock: await outlet("Quay Coffee · Dock"), arcade: await outlet("Quay Coffee · Arcade") };
}

test.describe("back office, as an Admin", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("scope picker: All outlets of a brand reads as chosen on a page that shows one outlet, and the trigger says which it shows", async ({ page }) => {
    test.setTimeout(300_000);
    const quay = await quayCoffee();
    const harbour = devLocal().twin;
    await keepScopeCookie(page);
    try {
      await signIn(page, TWIN_ADMIN, "/settings/stations");
      const trigger = page.getByRole("button", { name: /^Brand and outlet:/ }).first();
      const picker = page.getByRole("dialog", { name: "Choose brand and outlet" });
      await openWith(trigger, picker);
      await picker.getByRole("button", { name: /Brand/ }).click();
      await page.getByRole("option", { name: "Quay Coffee" }).click();
      await expect(trigger).toHaveAccessibleName(/Quay Coffee/);
      // One outlet, then all of them again.
      if (!(await picker.isVisible())) await openWith(trigger, picker);
      await picker.getByRole("button", { name: /Outlet/ }).click();
      await page.getByRole("option", { name: "Quay Coffee · Dock" }).click();
      await expect.poll(async () => (await page.context().cookies()).find((c) => c.name === "sail_scope")?.value ?? "").toContain(quay.dock);
      if (!(await picker.isVisible())) await openWith(trigger, picker);
      await picker.getByRole("button", { name: /Outlet/ }).click();
      // Stations follows the scope on the page itself: the choice is posted, with no server render of the page.
      await page.getByRole("option", { name: "All outlets of Quay Coffee" }).click();
      await expect(picker.getByRole("button", { name: /Outlet/ })).toContainText("All outlets of Quay Coffee");
      // Remembered once the register has answered: a reload before that would still carry the outlet.
      await expect.poll(async () => decodeURIComponent((await page.context().cookies()).find((c) => c.name === "sail_scope")?.value ?? "")).toContain('"outletId":null');
      await page.reload();
      // The page still shows one outlet's stations, but the scope is all of the brand's: the trigger names the scope,
      // and says on a quiet second line which outlet this page shows, the one its outlet row marks.
      const shown = (await page.getByRole("navigation", { name: "Outlets" }).locator('[aria-current="true"]').innerText()).trim();
      await expect(trigger).toHaveAccessibleName(`Brand and outlet: Twin Group ▸ Quay Coffee ▸ All outlets, showing Quay Coffee · ${shown} on this page`);
      await expect(trigger).toContainText(`showing ${shown} on this page`);
      await snap(page, "scope-trigger-all-outlets");
      await openWith(trigger, picker);
      await expect(picker.getByRole("button", { name: /Outlet/ })).toContainText("All outlets of Quay Coffee");
      await picker.getByRole("button", { name: /Outlet/ }).click();
      await snap(page, "scope-all-outlets");
      await expect(page.getByRole("option", { selected: true })).toHaveText("All outlets of Quay Coffee");
      await page.keyboard.press("Escape");
    } finally {
      // The register remembers the scope for the next sign-in: put it back on the first brand.
      await twin("PUT", "/v1/me/scope", { brand_id: harbour.brandId, outlet_id: null });
    }
  });

  test("customers: any part of a name finds them, and an archived customer can be listed and restored", async ({ page }) => {
    test.setTimeout(300_000);
    const id = stamp();
    // Letters only after the first word, so the name search is not answered by the mobile's digits.
    const tag = [...id].map((d) => "abcdefghij"[Number(d)]).join("");
    const name = `Zed Another${tag}`;
    const mobile = `+659${id}1`;
    const made = await register<{ data: { id: string } }>("PUT", "/v1/customers", { name, mobile });
    // A second customer, so the full list (shown while a search is answered) is never the one row a search finds.
    await register("PUT", "/v1/customers", { name: `Decoy ${tag}`, mobile: `+658${id}2` });
    await signIn(page, SG_ADMIN, "/pricing/customers");
    const find = page.getByRole("searchbox", { name: "Find a customer" });
    const rows = page.getByRole("grid", { name: "Customers" }).or(page.getByRole("table", { name: "Customers" }));
    // Typed again until the list answers: text typed before the page has hydrated never reaches the search.
    await expect(async () => {
      await find.fill("");
      await find.fill(`Another${tag}`);
      await expect(rows.getByRole("rowheader")).toHaveCount(1, { timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    await snap(page, "customers-part-of-name");
    await expect(rows.getByRole("rowheader", { name: new RegExp(name) })).toBeVisible();
    // The mobile number rule stands: its digits find the customer.
    await find.fill(id);
    await expect(rows.getByRole("rowheader", { name: new RegExp(name) })).toBeVisible();

    // Archived through the register: the page is read again, as it would be on the next visit.
    await register("PUT", "/v1/customers", { id: made.data.id, name, mobile, archived: true });
    await page.reload();
    await find.fill(`Another${tag}`);
    await expect(page.getByText("No customers match")).toBeVisible();
    await page.getByText("Show archived", { exact: true }).click();
    const row = rows.getByRole("rowheader", { name: new RegExp(name) });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Archived");
    await snap(page, "customers-archived");
    const sheet = page.getByRole("dialog", { name });
    await openWith(row, sheet);
    await sheet.getByRole("button", { name: "Restore customer" }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await register<{ data: { id: string; archived: boolean }[] }>("GET", `/v1/customers?q=${encodeURIComponent(name)}`)).data.find((c) => c.id === made.data.id)?.archived).toBe(false);
  });

  test("floor: a seats value that cannot be saved reads Not saved yet, not Saved", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    const areaName = `Seats ${stamp()}`;
    const area = await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name: areaName, sort: 61 });
    const table = await register<{ data: { id: string; name: string } }>("POST", "/v1/tables", { outlet_id: outletId, area_id: area.data.id, name: "S1", seats: 4, x: 0, y: 0, w: 2, h: 2 });
    try {
      await signIn(page, SG_ADMIN, "/floor");
      const plan = page.getByRole("application", { name: `Floor plan for ${areaName}` });
      await openWith(page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name: areaName, exact: true }), plan);
      await plan.getByRole("button", { name: /^S1, 4 seats/ }).click();
      const panel = page.locator("aside");
      // A change that saves brings the status line.
      await panel.getByRole("textbox", { name: "Seats" }).fill("5");
      await panel.getByRole("textbox", { name: "Seats" }).press("Enter");
      await expect(panel.getByText("Saved", { exact: true })).toBeVisible();
      await panel.getByRole("textbox", { name: "Seats" }).fill("100");
      await panel.getByRole("textbox", { name: "Seats" }).press("Enter");
      await expect(panel.getByText("From 1 to 99 seats")).toBeVisible();
      await expect(panel.getByText("Not saved yet.")).toBeVisible();
      await snap(page, "floor-seats-invalid");
      await expect(panel.getByText("Saved", { exact: true })).toHaveCount(0);
    } finally {
      await register("PATCH", `/v1/tables/${table.data.id}`, { archived: true });
    }
  });

  test("team: a person added for an outlet outside the scope is said to be added, and why they are not listed, until the scope changes", async ({ page }) => {
    test.setTimeout(300_000);
    await keepScopeCookie(page);
    const quay = await quayCoffee();
    const harbour = devLocal().twin;
    const name = `Out Of Scope ${stamp()}`;
    // The scope on one outlet; the new person works only at the brand's other one.
    await twin("PUT", "/v1/me/scope", { brand_id: quay.brandId, outlet_id: quay.dock });
    // The form's sign-in brings the register's scope; a sign-in by token (WebKit on a build) does not, so the browser
    // is given the same one first.
    await rememberScope(page, { brandId: quay.brandId, outletId: quay.dock });
    try {
      await signIn(page, TWIN_ADMIN, "/team");
      await expect(page.getByText(/who can work at Quay Coffee · Dock/)).toBeVisible();
      const sheet = page.getByRole("dialog", { name: "New staff member" });
      await openWith(page.getByRole("button", { name: "Add staff member" }), sheet);
      await sheet.getByLabel("Name", { exact: true }).fill(name);
      await sheet.getByText(/Arcade$/).click();
      await expect(sheet.getByRole("checkbox", { name: /Arcade/ })).toBeChecked();
      await sheet.getByRole("button", { name: "Add staff member" }).click();
      await expect(sheet).toBeHidden();
      const note = page.getByRole("status").filter({ hasText: `Added ${name}` });
      await expect(note).toContainText("outside Quay Coffee · Dock");
      await snap(page, "team-added-outside");
      await expect(page.getByRole("rowheader", { name: new RegExp(name) })).toHaveCount(0);
      // Another scope lists other people: the note about the last one goes, and the person is listed under all outlets.
      const trigger = page.getByRole("button", { name: /^Brand and outlet:/ }).first();
      const picker = page.getByRole("dialog", { name: "Choose brand and outlet" });
      await openWith(trigger, picker);
      await picker.getByRole("button", { name: /Outlet/ }).click();
      await page.getByRole("option", { name: "All outlets of Quay Coffee" }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("rowheader", { name: new RegExp(name) })).toBeVisible();
      await expect(note).toHaveCount(0);
    } finally {
      await twin("PUT", "/v1/me/scope", { brand_id: harbour.brandId, outlet_id: null });
      const staff = (await twin<{ data: { id: string; name: string }[] }>("GET", "/v1/staff")).data.find((s) => s.name === name);
      if (staff) await twin("PATCH", `/v1/staff/${staff.id}`, { active: false });
    }
  });

  test("tax classes: the Rate column shows each component's rate", async ({ page }) => {
    test.setTimeout(300_000);
    const name = `Reduced ${stamp()}`;
    const made = await register<{ data: { id: string } }>("POST", "/v1/tax-classes", { name, components: [{ name: "Levy", bps: 500 }] });
    try {
      await signIn(page, SG_ADMIN, "/settings/tax");
      const row = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(name) }) });
      await expect(row).toBeVisible();
      await snap(page, "tax-classes");
      await expect(row).toContainText("Levy 5%");
      // A name that already carries its rate is not given it twice.
      await expect(page.getByRole("row").filter({ hasText: /GST 9%/ }).first()).not.toContainText("9% 9%");
      // "Default" is a plain word, not a status: not in the paid green.
      await expect(page.getByRole("row").filter({ hasText: /Default/ }).locator(".text-status-paid")).toHaveCount(0);
    } finally {
      await register("PATCH", `/v1/tax-classes/${made.data.id}`, { archived: true });
    }
  });

  test("pricing: checks write amounts as money; one fixed primary; Archive rule is not a red fill", async ({ page }) => {
    test.setTimeout(300_000);
    const key = `cap_money_${stamp()}`;
    // A manual discount nobody applies: the other specs' prices do not change.
    await register("POST", "/v1/pricing-rules", { rule_key: key, body: { kind: "discount", name: `Cap check ${key.slice(-6)}`, calc: "fixed_per_order", level: "order", value: { type: "open", min: 500, max: 1000 }, cap: 100, scope: { type: "all" }, priority: 50, application: "manual", min_role: "manager", report_class: "promo" } });
    try {
      await signIn(page, SG_ADMIN, "/pricing/rules");
      await expect(page.getByText(/has a cap \(/)).toBeVisible();
      await snap(page, "pricing-rules");
      await expect(page.getByText(/has a cap \(\$1\.00\) below its minimum value \(\$5\.00\)/)).toBeVisible();
      await expect(page.getByText(/\(100\)|\(500\)/)).toHaveCount(0);
      // One primary that does not move with the counts: Add fee.
      await expect(page.getByRole("button", { name: "Add fee" })).toHaveClass(/bg-primary/);
      await expect(page.getByRole("button", { name: "Add discount" })).not.toHaveClass(/bg-primary/);
      const sheet = page.getByRole("dialog", { name: `Cap check ${key.slice(-6)}` });
      await openWith(page.getByRole("rowheader", { name: new RegExp(`Cap check ${key.slice(-6)}`) }), sheet);
      await snap(page, "pricing-rule-sheet");
      await expect(sheet.getByRole("button", { name: "Archive rule…" })).not.toHaveClass(/bg-status-alert/);
    } finally {
      await register("POST", `/v1/pricing-rules/${key}/archive`, {});
    }
  });

  test("pricing: two discounts swapped with the keyboard keep the new order after a reload", async ({ page, watch }) => {
    test.setTimeout(300_000);
    // Another spec may save a discount between this page's load and the drop: the register refuses the stale order once.
    watch.allow({ status: 409, url: /\/v1\/pricing-rules\/order$/, why: "a discount saved meanwhile makes the first drop stale; it is made again" });
    const tag = stamp();
    const first = `Order first ${tag}`;
    const second = `Order second ${tag}`;
    // Manual discounts nobody applies, so the other specs' prices do not change; each new one goes last.
    for (const [key, name] of [[`order_a_${tag}`, first], [`order_b_${tag}`, second]]) {
      await register("POST", "/v1/pricing-rules", { rule_key: key, body: { kind: "discount", name, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo" } });
    }
    try {
      await signIn(page, SG_ADMIN, "/pricing/rules");
      // Item discounts are taken before whole-order ones: each list has its own grid and its own order.
      const discounts = page.getByRole("grid", { name: "Item discounts" });
      await expect(page.getByRole("grid", { name: "Whole-order discounts" })).toBeVisible();
      const names = async () => (await discounts.getByRole("rowheader").allInnerTexts()).filter((t) => t.includes(tag));
      await expect.poll(names).toEqual([first, second]);
      await expect(page.getByText("Applied from top to bottom. Drag to change the order.")).toBeVisible();
      // The grid hands focus to its own row first; the second focus lands on the handle.
      const handle = discounts.getByRole("button", { name: `Reorder ${second}` });
      const pickUp = async () => {
        await handle.focus();
        await handle.focus();
        await expect(handle).toBeFocused();
        await page.keyboard.press("Enter");
      };
      const gridOfFocus = () => page.evaluate(() => document.activeElement?.closest("[role=grid]")?.getAttribute("aria-label") ?? null);
      // A drag finds places only in its own list: Tab walks every place it can land, and never reaches the other list.
      await pickUp();
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        expect(await gridOfFocus()).toBe("Item discounts");
      }
      // The keys are said only while the keyboard has a rule; the other lists fade while one is picked up.
      await expect(page.getByText("Press Enter, then the arrow keys.", { exact: true })).toBeVisible();
      const wrap = (list: string) => page.getByRole("grid", { name: list, exact: true }).locator("xpath=ancestor::section[1]/div[contains(@class,'transition-opacity')]");
      await expect(wrap("Whole-order discounts")).toHaveCSS("opacity", "0.4");
      await expect(wrap("Item discounts")).toHaveCSS("opacity", "1");
      await page.keyboard.press("Escape");
      await expect(wrap("Whole-order discounts")).toHaveCSS("opacity", "1");
      // The arrow keys walk the places it can land (named in the browser's language); stop on the one just above the
      // first discount: the row after the focused place is that discount.
      const rowAfterPlace = () =>
        page.evaluate(() => {
          let next = document.activeElement?.closest("tr")?.nextElementSibling;
          while (next && !next.getAttribute("data-key")) next = next.nextElementSibling;
          return next?.getAttribute("data-key") ?? null;
        });
      const move = async () => {
        await pickUp();
        for (let i = 0; i < 40 && (await rowAfterPlace()) !== `order_a_${tag}`; i++) await page.keyboard.press("ArrowUp");
        expect(await rowAfterPlace()).toBe(`order_a_${tag}`);
        const saved = page.waitForResponse((r) => r.url().endsWith("/v1/pricing-rules/order") && r.request().method() === "POST");
        await page.keyboard.press("Enter");
        // The moved rule's handle keeps the focus while the order saves, so the keyboard goes on from there.
        await expect(handle).toBeFocused();
        return (await saved).status();
      };
      let status = await move();
      if (status === 409) {
        // Another spec saved a discount between this page's load and the drop: the list reloads as the register has it,
        // and the same move is made again once.
        await expect(page.getByText("Someone else changed these rules. The list is up to date; drag again.")).toBeVisible();
        await expect.poll(names).toEqual([first, second]);
        status = await move();
      }
      expect(status).toBe(200);
      await expect.poll(names).toEqual([second, first]);
      await expect(handle).toBeFocused();
      await page.reload();
      await expect.poll(names).toEqual([second, first]);
    } finally {
      for (const key of [`order_a_${tag}`, `order_b_${tag}`]) await register("POST", `/v1/pricing-rules/${key}/archive`, {}).catch(() => {});
    }
  });

  test("pricing: a drag handle takes a touch and a screen reader's tap itself, never opening its row", async ({ browser, browserName }) => {
    test.skip(browserName !== "chromium", "touches are sent through the Chrome DevTools Protocol");
    test.setTimeout(300_000);
    const tag = stamp();
    const names = [`Touch first ${tag}`, `Touch second ${tag}`];
    for (const [i, name] of names.entries()) {
      await register("POST", "/v1/pricing-rules", { rule_key: `touch_${i}_${tag}`, body: { kind: "discount", name, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo" } });
    }
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true, timezoneId: test.info().project.use.timezoneId, locale: test.info().project.use.locale });
    try {
      const page = await ctx.newPage();
      await signIn(page, SG_ADMIN, "/pricing/rules");
      const handle = page.getByRole("grid", { name: "Item discounts" }).getByRole("button", { name: `Reorder ${names[1]}` });
      await expect(handle).toBeVisible();
      // The rule checks load after the list and then replace their "Checking" line (with a panel, or with nothing), which
      // moves both tables: a touch sent at a place measured before that lands beside the handle. Measure once they are in.
      await expect(page.getByText("Checking the active rule set…")).toHaveCount(0);
      const box = (await handle.boundingBox())!;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const handleAt = (x: number, y: number) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label") ?? null, { x, y });
      expect(await handleAt(at.x, at.y)).toBe(`Reorder ${names[1]}`);
      // A screen reader's double tap (a touch with no contact area at the control's centre, as VoiceOver sends) picks the rule up.
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...at, radiusX: 0, radiusY: 0, force: 1 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(page.locator(`tr[data-key="touch_1_${tag}"][data-dragging]`)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(page.locator("tr[data-dragging]")).toHaveCount(0);
      // A finger on the handle lands on the handle (the table lets pointers through a drag button; only a mouse should be), so the
      // row under it does not take the tap: the rule's sheet does not open.
      const now = (await handle.boundingBox())!;
      expect(await handleAt(now.x + now.width / 2, now.y + now.height / 2)).toBe(`Reorder ${names[1]}`);
      await page.touchscreen.tap(now.x + now.width / 2, now.y + now.height / 2);
      // The sheet opens a frame after a row's tap; give it time to, then check it did not.
      await page.waitForTimeout(500);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } finally {
      await ctx.close();
      for (const i of [0, 1]) await register("POST", `/v1/pricing-rules/touch_${i}_${tag}/archive`, {}).catch(() => {});
    }
  });

  test("pricing: the lists fit the page without scrolling sideways, and a discount moved to the other list says so before it is saved", async ({ page }) => {
    test.setTimeout(300_000);
    const tag = stamp();
    const name = `Moves list ${tag}`;
    const waiting = `Wait ${tag}`;
    const later = { kind: "discount", name: waiting, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo" };
    await register("POST", "/v1/pricing-rules", { rule_key: `waits_${tag}`, body: later });
    await register("POST", "/v1/pricing-rules", { rule_key: `waits_${tag}`, body: later, effective_from: new Date(Date.now() + 7 * 86_400_000).toISOString() });
    await register("POST", "/v1/pricing-rules", { rule_key: `moves_${tag}`, body: { kind: "discount", name, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo" } });
    try {
      await signIn(page, SG_ADMIN, "/pricing/rules");
      for (const width of [1024, 640, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const list of ["Fees", "Item discounts", "Whole-order discounts"]) {
          const over = () => page.getByRole("grid", { name: list, exact: true }).evaluate((g) => g.parentElement!.scrollWidth - g.parentElement!.clientWidth);
          await expect.poll(over).toBeLessThanOrEqual(0);
        }
        const handle = (await page.getByRole("button", { name: `Reorder ${name}`, exact: true }).boundingBox())!;
        expect(Math.min(handle.width, handle.height)).toBeGreaterThanOrEqual(44);
        // A version waiting to start is said inside the Name column, never over the value beside it.
        const waits = page.getByRole("rowheader", { name: new RegExp(`^${waiting}`) });
        await expect(waits.getByText(/^v2 scheduled from /)).toBeVisible();
        expect(await waits.evaluate((c) => c.scrollWidth - c.clientWidth)).toBeLessThanOrEqual(0);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      const sheet = page.getByRole("dialog", { name, exact: true });
      await openWith(page.getByRole("rowheader", { name, exact: true }), sheet);
      const moves = sheet.getByText("Moves this rule to Whole-order discounts when you save.", { exact: true });
      await expect(moves).toHaveCount(0);
      await sheet.getByRole("button", { name: /Taken off$/ }).click();
      await page.getByRole("option", { name: /^The whole order/ }).click();
      await expect(moves).toBeVisible();
      // A scheduled version moves the rule when it starts, not when it is saved.
      await sheet.getByRole("button", { name: /Takes effect$/ }).click();
      await page.getByRole("option", { name: "At a scheduled time", exact: true }).click();
      await expect(sheet.getByText("Moves this rule to Whole-order discounts when the new version starts.", { exact: true })).toBeVisible();
      await sheet.getByRole("button", { name: /Takes effect$/ }).click();
      await page.getByRole("option", { name: "Now", exact: true }).click();
      await expect(moves).toBeVisible();
      await sheet.getByRole("button", { name: "Save as new version, effective now", exact: true }).click();
      await expect(page.getByRole("grid", { name: "Whole-order discounts", exact: true }).getByRole("rowheader", { name, exact: true })).toBeVisible();
    } finally {
      for (const key of [`moves_${tag}`, `waits_${tag}`]) await register("POST", `/v1/pricing-rules/${key}/archive`, {}).catch(() => {});
    }
  });

  test("pricing: the rule sheet's Internal ID comes last, an Open label and no order number, and a tag scope that needs all of its tags", async ({ page }) => {
    test.setTimeout(300_000);
    const tag = stamp();
    const name = `All tags ${tag}`;
    // A discount of the same list made just before: the new one must land after it. Other specs add discounts at the
    // same time, so "last" is checked among this test's own rules only.
    const before = `Made before ${tag}`;
    await register("POST", "/v1/pricing-rules", { rule_key: `before_${tag}`, body: { kind: "discount", name: before, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo" } });
    try {
      await signIn(page, SG_ADMIN, "/pricing/rules");
      await page.getByRole("button", { name: "Add discount" }).click();
      const sheet = page.getByRole("dialog", { name: "New discount" });
      await sheet.getByRole("textbox", { name: "Name" }).fill(name);
      // The internal ID follows the name, after Kind and Reports as: most people never touch it.
      const id = sheet.getByRole("textbox", { name: "Internal ID" });
      await expect(id).toHaveValue(/^all[_-]tags[_-]\d+$/);
      const reportsAs = await sheet.getByRole("button", { name: /Reports as/ }).boundingBox();
      expect((await id.boundingBox())!.y).toBeGreaterThan(reportsAs!.y);
      // The order is set by dragging in the list: the sheet has no number for it.
      await expect(sheet.getByRole("textbox", { name: "Runs in order (lowest first)" })).toHaveCount(0);
      await sheet.getByRole("button", { name: /Value/ }).click();
      await expect(page.getByRole("option", { name: /^Open/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await sheet.getByRole("textbox", { name: "Percentage" }).fill("10");
      await sheet.getByRole("button", { name: /^.+ Which items$/ }).click();
      await page.getByRole("option", { name: "Products with a tag" }).click();
      const tags = sheet.getByRole("textbox", { name: "Tags" });
      await tags.fill("vegan");
      await tags.press("Enter");
      await tags.fill("spicy");
      await tags.press("Enter");
      await expect(sheet.getByRole("button", { name: /Matches/ })).toContainText("Any of these tags");
      await sheet.getByRole("button", { name: /Matches/ }).click();
      await page.getByRole("option", { name: "All of these tags" }).click();
      await snap(page, "pricing-rule-all-tags");
      const saved = page.waitForResponse((r) => r.url().endsWith("/v1/pricing-rules") && r.request().method() === "POST");
      await sheet.getByRole("button", { name: "Add rule, effective now" }).click();
      const body = (await (await saved).json()) as { data: { rule_key: string; body: { scope: unknown } } };
      expect(body.data.body.scope).toEqual({ type: "tags", tags: ["vegan", "spicy"], match: "all" });
      await page.getByRole("button", { name: "Done" }).click().catch(() => {});
      await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("All tags: vegan, spicy");
      // A new rule goes last among its list.
      const mine = async () => (await page.getByRole("grid", { name: "Item discounts" }).getByRole("rowheader").allInnerTexts()).filter((t) => t.includes(tag));
      await expect.poll(mine).toEqual([before, name]);
    } finally {
      const rules = await register<{ data: { rule_key: string; body: { name: string } }[] }>("GET", "/v1/pricing-rules");
      for (const r of rules.data.filter((x) => x.body.name === name || x.body.name === before)) await register("POST", `/v1/pricing-rules/${r.rule_key}/archive`, {}).catch(() => {});
    }
  });

  test("orders: All orders takes a range of business dates kept in the address, refuses a backwards range, and says when the list is cut", async ({ page, watch }) => {
    test.setTimeout(300_000);
    // The test moves between addresses quickly; WebKit reports the side menu's route prefetches each move cuts short.
    // Only those: a read of the register cut short or refused still fails the test.
    watch.allowConsole(/Failed to fetch RSC payload for [^ ]+\. Falling back to browser navigation\. TypeError: Load failed/);
    watch.allowConsole(/\?_rsc=[^ ]* due to access control checks/);
    const { outletId, brandId } = devLocal();
    const ref = `Range ${stamp()}`;
    const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", takeaway_ref: ref, outlet_id: outletId, brand_id: brandId });
    const today = (await register<{ data: { business_date: string } }>("GET", `/v1/outlets/${outletId}/floor`)).data.business_date;
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    // The status tab "All" carries the register's count of every order that matches, however many rows are shown.
    const statusAll = page.getByRole("group", { name: "Status" }).getByRole("button").first();
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const listed = (from: string, to: string) => page.waitForRequest((r) => /\/v1\/outlets\/[^/]+\/orders\?/.test(r.url()) && r.url().includes(`business_date_from=${from}`) && r.url().includes(`business_date_to=${to}`));
    try {
      await signIn(page);
      // Today's own reads and prefetches finish before the page moves on: in WebKit a cut-off one is a console error.
      await leaveToday(page);
      await test.step("today's range lists the order, and a reload keeps the range", async () => {
        const asked = listed(today, today);
        await page.goto(`${WEB}/orders?range=all&from=${today}&to=${today}`);
        await asked;
        await expect(page.getByRole("main")).toContainText(ref);
        await expect(page.getByRole("textbox", { name: "From" })).toBeVisible();
        await page.reload();
        await expect(page).toHaveURL(new RegExp(`from=${today}&to=${today}|to=${today}&from=${today}`));
        await expect(page.getByRole("main")).toContainText(ref);
        await snap(page, "orders-range");
      });
      await test.step("an older range leaves it out", async () => {
        const asked = listed(yesterday, yesterday);
        await page.goto(`${WEB}/orders?range=all&from=${yesterday}&to=${yesterday}`);
        await asked;
        // The count comes with the answer: the read is done before the next step moves the page (WebKit reports one cut short).
        await expect(statusAll).toContainText(/\d/);
        await expect(page.getByRole("main")).not.toContainText(ref);
      });
      await test.step("a link with the old single date opens as that day", async () => {
        await page.goto(`${WEB}/orders?range=all&date=${today}`);
        await expect(page).toHaveURL(/from=/);
        await expect(page.getByRole("main")).toContainText(ref);
        // The old date leaves the address once read, so a cleared To stays cleared after a reload.
        await expect(page).not.toHaveURL(/[?&]date=/);
        await page.getByRole("button", { name: "Clear To" }).click();
        await expect(page).not.toHaveURL(/[?&]to=/);
        // The reloaded page reads From to today (an empty To is today); it is done before the next step moves the page.
        const asked = listed(today, today);
        await page.reload();
        await expect(page.getByRole("textbox", { name: "To" })).toHaveValue("");
        await asked;
        await expect(page.getByRole("main")).toContainText(ref);
      });
      await test.step("From after To is said under To, and nothing is asked of the register", async () => {
        let asked = false;
        page.on("request", (r) => {
          if (r.url().includes(`business_date_from=${today}&business_date_to=${yesterday}`)) asked = true;
        });
        await page.goto(`${WEB}/orders?range=all&from=${yesterday}&to=${yesterday}`);
        await expect(statusAll).toContainText(/\d/);
        // Moving From past To leaves no rows, counts or cap line from the range before.
        await page.getByRole("textbox", { name: "From" }).fill(today);
        await expect(page.getByText("The start date must not be after the end date.")).toBeVisible();
        await expect(statusAll).not.toContainText(/\d/);
        await expect(page.getByRole("main")).toContainText("No orders match");
        expect(asked).toBe(false);
      });
      await test.step("From after today with To empty is refused the same way, and nothing is asked", async () => {
        let asked = false;
        page.on("request", (r) => {
          if (r.url().includes(`business_date_from=${tomorrow}`)) asked = true;
        });
        await page.goto(`${WEB}/orders?range=all&from=${tomorrow}`);
        await expect(page.getByText("The start date must not be after the end date.")).toBeVisible();
        await expect(page.getByRole("main")).not.toContainText("business_date_from");
        expect(asked).toBe(false);
      });
      await test.step("a list cut at 200 says so in one line, and a list of exactly 200 does not", async () => {
        // The page asks for one more than it shows; the register answers with that many copies of the order, then with
        // exactly 200, and that count, as it would for a busy range. The tab says the count; the table stops at 200.
        let length = 201;
        await page.route(/\/v1\/outlets\/[^/]+\/orders\?/, async (route) => {
          const answer = await route.fetch();
          const json = (await answer.json()) as { data: { id: string }[]; next_cursor: null; counts: { orders: number } };
          const one = json.data[0]!;
          await route.fulfill({ response: answer, json: { ...json, counts: { ...json.counts, orders: length }, data: Array.from({ length }, (_, i) => ({ ...one, id: `${one.id.slice(0, -3)}${String(i).padStart(3, "0")}` })) } });
        });
        const asked = page.waitForRequest((r) => /\/v1\/outlets\/[^/]+\/orders\?/.test(r.url()) && r.url().includes("limit=201"));
        await page.goto(`${WEB}/orders?range=all&from=${today}&to=${today}`);
        await asked;
        await expect(page.getByText("Showing the newest 200. Narrow the dates to see older orders.")).toBeVisible();
        await expect(statusAll).toContainText("201");
        length = 200;
        await page.reload();
        await expect(statusAll).toContainText("200");
        await expect(page.getByText("Showing the newest 200.")).toHaveCount(0);
        await page.unroute(/\/v1\/outlets\/[^/]+\/orders\?/);
      });
    } finally {
      await register("POST", `/v1/orders/${order.data.id}/cancel`, { reason: "e2e" }).catch(() => {});
    }
  });

  test("channel link: a sixth table request label says Up to 5, not nothing", async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page, SG_ADMIN, "/settings/channels");
    const sheet = page.getByRole("dialog", { name: "Put a menu live" });
    await openWith(page.getByRole("button", { name: "Put a menu live" }), sheet);
    await sheet.getByRole("button", { name: /Channel/ }).click();
    await page.getByRole("option", { name: "QR ordering" }).click();
    const labels = sheet.getByRole("textbox", { name: "Table request labels" });
    // Four come with a new link: a fifth fits, a sixth does not.
    for (const label of ["Napkins", "Menu"]) {
      await labels.fill(label);
      await labels.press("Enter");
    }
    await sheet.getByText("Up to 5", { exact: false }).last().scrollIntoViewIfNeeded();
    await snap(page, "channel-link-labels");
    await expect(sheet.getByText("Up to 5 table request labels")).toBeVisible();
    await sheet.getByRole("button", { name: "Cancel" }).click();
  });

  test("payment methods: the list numbers the methods 1..n, Move up and Move down change that place, and the sheet has no number to type", async ({ page }) => {
    test.setTimeout(300_000);
    const name = `Voucher ${stamp()}`;
    const places = async () => (await register<{ data: { id: string; archived: boolean; sort: number }[] }>("GET", "/v1/tender-types")).data.filter((t) => !t.archived).sort((a, b) => a.sort - b.sort).map((t) => t.id);
    // Created at a place beyond the last: it goes last.
    const made = await register<{ data: { id: string } }>("POST", "/v1/tender-types", { name, is_cash: false, opens_drawer: false, is_terminal: false, requires_approval: true, requires_reference: false, sort: 999 });
    try {
      const n = (await places()).length;
      expect((await places()).at(-1)).toBe(made.data.id);
      await signIn(page, SG_ADMIN, "/settings/payment-methods");
      const table = page.getByRole("grid", { name: "Payment methods" }).or(page.getByRole("table", { name: "Payment methods" }));
      const row = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(name) }) });
      await expect(row).toBeVisible();
      // Whatever the stored numbers, the Order column reads 1..n with no gaps or repeats.
      const firstCells = table.getByRole("row").filter({ has: page.getByRole("rowheader") }).locator("> :first-child");
      await expect(firstCells).toHaveText(Array.from({ length: n }, (_, i) => String(i + 1)));
      await snap(page, "payment-methods");
      const cell = row.locator("> :first-child");
      await expect(cell).toHaveText(String(n));
      await expect(row.getByRole("button", { name: `Move ${name} down` })).toBeDisabled();
      // Moved up one place: it reads n - 1, the register (and so the POS) lists it there, and the list stays 1..n.
      await row.getByRole("button", { name: `Move ${name} up` }).click();
      await expect(cell).toHaveText(String(n - 1));
      await expect(firstCells).toHaveText(Array.from({ length: n }, (_, i) => String(i + 1)));
      await expect.poll(async () => (await places()).indexOf(made.data.id)).toBe(n - 2);
      // And back down: last again, and the move survives a reload.
      await row.getByRole("button", { name: `Move ${name} down` }).click();
      await expect(cell).toHaveText(String(n));
      await page.reload();
      await expect(cell).toHaveText(String(n));
      expect((await places()).at(-1)).toBe(made.data.id);
      // The sheet edits the method, not its place: no Order field, and a save moves nothing.
      const sheet = page.getByRole("dialog", { name });
      await openWith(row.getByRole("rowheader"), sheet);
      await expect(sheet.getByRole("textbox", { name: "Order" })).toHaveCount(0);
      await snap(page, "payment-method-sheet");
      const before = await places();
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      expect(await places()).toEqual(before);
    } finally {
      // Back to last before it is archived, so the other methods keep the order the other specs expect.
      await register("PATCH", `/v1/tender-types/${made.data.id}`, { sort: 999 });
      await register("PATCH", `/v1/tender-types/${made.data.id}`, { archived: true });
    }
  });

  test("not found: the page carries the product's logo", async ({ page, watch }) => {
    test.setTimeout(300_000);
    watch.allow({ status: 404, url: /\/no-page-here(\?_rsc=[^/]*)?$/, why: "the page that is not there is the point of the test" });
    // Straight to the address, not through Today: leaving Today at once cuts its rail prefetches short (WebKit logs them).
    await signIn(page, SG_ADMIN, "/no-page-here");
    await expect(page.getByRole("heading", { name: "There is no page here" })).toBeVisible();
    await snap(page, "not-found");
    await expect(page.getByRole("img", { name: "Sail" })).toBeVisible();
  });

  test("outlets: a registration number is not broken across lines", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    const before = (await register<{ data: { id: string; business_registration_no: string | null; tax_registration_no: string | null }[] }>("GET", "/v1/outlets")).data.find((o) => o.id === outletId)!;
    await register("PATCH", `/v1/outlets/${outletId}`, { business_registration_no: "FAKE-UEN-0712345", tax_registration_no: "FAKE-GST-0712345" });
    try {
      await signIn(page, SG_ADMIN, "/settings/outlets");
      await expect(page.getByText("FAKE-UEN-0712345", { exact: true })).toBeVisible();
      await snap(page, "outlets");
      for (const text of ["FAKE-UEN-0712345", "FAKE-GST-0712345"]) {
        // Read until the table holds still: a body replaced after hydration has no boxes for a moment.
        await expect.poll(() => page.getByText(text, { exact: true }).evaluate((el) => el.getClientRects().length), { message: `${text} on one line` }).toBe(1);
      }
    } finally {
      await register("PATCH", `/v1/outlets/${outletId}`, { business_registration_no: before.business_registration_no, tax_registration_no: before.tax_registration_no });
    }
  });

  test("outlets: the legal name is set beside the registration numbers, saved trimmed, and cleared back to the merchant's", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    type O = { id: string; name: string; legal_name: string | null };
    const stored = async () => (await register<{ data: O[] }>("GET", "/v1/outlets")).data.find((o) => o.id === outletId)!;
    const before = await stored();
    const legal = `Harbour Quay ${stamp()} Pte. Ltd.`;
    try {
      await register("PATCH", `/v1/outlets/${outletId}`, { legal_name: null });
      await signIn(page, SG_ADMIN, "/settings/outlets");
      const table = page.getByRole("grid", { name: "Outlets" }).or(page.getByRole("table", { name: "Outlets" }));
      const row = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: before.name, exact: true }) });
      const sheet = page.getByRole("dialog", { name: before.name });
      const field = sheet.getByRole("textbox", { name: "Legal name" });
      await openWith(row.getByRole("rowheader"), sheet);
      // Empty, with its hint, just above the registration numbers.
      await expect(field).toHaveValue("");
      await expect(sheet.getByText("If empty, invoices use the merchant's name and receipts print none.", { exact: true })).toBeVisible();
      const { business_registration_label } = (await register<{ data: { settings: { business_registration_label: string } } }>("GET", "/v1/merchant")).data.settings;
      const registration = sheet.getByRole("textbox", { name: business_registration_label, exact: true });
      await expect(registration).toBeVisible();
      const [fieldBox, registrationBox] = [await field.boundingBox(), await registration.boundingBox()];
      expect(fieldBox!.y).toBeLessThan(registrationBox!.y);

      await field.fill(`  ${legal}  `);
      await snap(page, "outlet-legal-name");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(async () => (await stored()).legal_name).toBe(legal);

      // Opened again it shows the name; emptied, the outlet goes back to the merchant's name.
      await openWith(row.getByRole("rowheader"), sheet);
      await expect(field).toHaveValue(legal);
      await field.fill("");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(async () => (await stored()).legal_name).toBeNull();
    } finally {
      await register("PATCH", `/v1/outlets/${outletId}`, { legal_name: before.legal_name });
    }
  });
});
