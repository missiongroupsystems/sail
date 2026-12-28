import type { Locator, Page } from "@playwright/test";
import { API, devLocal, expect, leaveChecklistOpen, pairAndSignIn, register, SG_ADMIN, shot, signInToken, test, WEB } from "./fixtures";

/**
 * The fourth live test's findings that show on screen (tester S, `bda1270`, "Other things noticed"). The finding's id
 * is in each test's name. L2 and L6 are register and receipt findings: `server/test/live-round4.test.ts` and
 * `shared/src/escpos/escpos.test.ts`.
 */
const MANAGER_PIN = "222222";

async function officeSignIn(page: Page, email = SG_ADMIN, password = devLocal().admin_password) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
}

/** A back-office login for a new staff member of this role. */
async function loginFor(role: "manager" | "server" | "cashier" | "finance") {
  const suffix = `${role}${String(Date.now()).slice(-6)}`;
  const email = `${suffix}@sail.local`;
  const password = `quiet harbour lantern ${String(Date.now()).slice(-4)} round`;
  const created = await register<{ data: { id: string } }>("POST", "/v1/staff", { name: `Round Four ${suffix}`, email, role });
  const link = await register<{ data: { url: string | null } }>("POST", `/v1/staff/${created.data.id}/invite`, {});
  const token = new URL(link.data.url!).hash.replace(/^#token=/, "");
  await fetch(`${API}/v1/auth/links/accept`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ token, password }) });
  await signInToken(API, email, password);
  return { email, password };
}

/** Every field a person could type into, pick from or switch inside `scope`, and every chip's Remove, that is still on. */
function enabledFields(scope: Locator) {
  return scope.locator("input:not([type=hidden]):enabled, textarea:enabled, button[aria-haspopup=listbox]:enabled, button[aria-label^='Remove ']:enabled");
}

test("L1: Manager and Server open a table's details on Floor & QR, read only, and the intro matches what they can do", async ({ page }) => {
  test.setTimeout(300_000);
  for (const role of ["manager", "server"] as const) {
    const who = await loginFor(role);
    await officeSignIn(page, who.email, who.password);
    await page.goto(`${WEB}/floor`);
    await expect(page.getByText("Select a table to see its name, seats and shape. The QR codes and their sheet need an Admin.")).toBeVisible();
    await expect(page.getByText(/Drag a table to move it/)).toHaveCount(0);
    const plan = page.getByRole("application", { name: /Floor plan/ });
    const table = plan.getByRole("button").first();
    const name = (await table.getAttribute("aria-label"))!.split(",")[0]!;
    await table.click();
    await expect(table).toHaveAttribute("aria-pressed", "true");
    const panel = page.locator("aside").filter({ has: page.getByRole("button", { name: /^(Archive|Restore)$/ }) });
    await expect(panel.getByRole("heading", { name })).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue(name);
    await expect(panel.getByRole("textbox", { name: "Name" })).toBeDisabled();
    // Changes apply as they are made (polish-pilot A5), so there is no Save table; a role that may not edit gets no "Saved" line either.
    await expect(panel.getByRole("button", { name: "Save table" })).toHaveCount(0);
    await expect(panel.getByText("Saved", { exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /^(Archive|Restore)$/ })).toBeDisabled();
    await expect(panel.getByText("Changing this needs an Admin.")).toBeVisible();
    // The table's code itself is an Admin's (it lets a phone order at the table): the panel says where it is instead.
    await expect(panel.getByText(`The code on ${name} is printed on the QR sheet. Downloading the sheet and replacing a code need an Admin.`)).toBeVisible();
    await expect(enabledFields(panel)).toHaveCount(0);
    await page.context().clearCookies();
  }
  // An Admin still gets the editing intro and live fields.
  await officeSignIn(page);
  await page.goto(`${WEB}/floor`);
  await expect(page.getByText(/Select a table or decor to edit it\. Drag to move/)).toBeVisible();
  await page.getByRole("application", { name: /Floor plan/ }).getByRole("button").first().click();
  await expect(page.locator("aside").getByRole("textbox", { name: "Name" })).toBeEnabled();
  // Nothing has been saved yet, so the panel has no status line until a change goes through.
  await expect(page.locator("aside").getByText("Saved", { exact: true })).toHaveCount(0);
});

// Pages with a record sheet behind a row, and the merchant settings form. One test per role, as in live-round3: the
// four roles in one test needed a fifteen-minute timeout on the development servers.
const SHEET_PAGES = ["/team", "/menu/products", "/menu/categories", "/menu/modifiers", "/menu/availability", "/pricing/rules", "/pricing/customers", "/printing/printers", "/settings/outlets", "/settings/brands", "/settings/stations", "/settings/tax", "/settings/payment-methods", "/settings/void-reasons", "/settings/channels"];
for (const role of ["manager", "finance", "cashier", "server"] as const) {
  test(`L3 (${role}): for a ${role}, a sheet or form whose Save is off has every field off too`, async ({ page, watch }) => {
    test.setTimeout(300_000);
    watch.allow({ status: 403, url: /\/team$/, why: "Team is a higher-role page for some of these roles" });
    const who = await loginFor(role);
    await officeSignIn(page, who.email, who.password);
    // The tester's case: the merchant settings' fields and the "Remove …" chips of the notes and coins.
    await page.goto(`${WEB}/settings/merchant`);
    await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(page.getByRole("textbox", { name: "Name" })).toBeDisabled();
    // Locked chips are their text alone, with no Remove to press (round 8 S-8).
    await expect(page.locator("[data-tag]").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    await expect(enabledFields(page.locator("main form"))).toHaveCount(0);
    // The product sheet's "Attach a modifier group".
    await page.goto(`${WEB}/menu/products`);
    await page.getByRole("grid").getByRole("row").nth(1).click();
    const product = page.getByRole("dialog");
    await expect(product.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(product.getByRole("button", { name: /Attach a modifier group/ })).toBeDisabled();
    await expect(enabledFields(product)).toHaveCount(0);
    await page.keyboard.press("Escape");
    // Categories are a list of buttons, not a table.
    await page.goto(`${WEB}/menu/categories`);
    const categories = await register<{ data: { name: string; archived?: boolean }[] }>("GET", "/v1/categories");
    await page.getByRole("button", { name: categories.data.find((c) => !c.archived)!.name, exact: true }).first().click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /^Save/ }).last()).toBeDisabled();
    await expect(enabledFields(page.getByRole("dialog"))).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Move .+ (up|down)$/ })).toHaveCount(0);
    let walked = 0;
    for (const path of SHEET_PAGES) {
      await page.goto(`${WEB}${path}`);
      await expect(page.locator("main")).toBeVisible();
      const row = page.getByRole("grid").getByRole("row").nth(1);
      if (!(await row.isVisible().catch(() => false))) continue;
      // An empty table's only row is its empty state, which opens nothing.
      if (!(await row.click({ timeout: 3_000 }).then(() => true, () => false))) continue;
      const sheet = page.getByRole("dialog");
      if (!(await sheet.isVisible().catch(() => false))) continue;
      const save = sheet.getByRole("button", { name: /^Save/ }).last();
      // Only a sheet this role may not save is read only; a Cashier may still change a customer.
      // A sheet that offers only Close (Printers) is read only too.
      const readOnly = (await save.count()) ? (await save.isDisabled()) && (await sheet.getByText(/^Changing this needs /).count()) > 0 : (await sheet.getByRole("button", { name: "Close", exact: true }).count()) > 0;
      if (readOnly) {
        await expect.soft(enabledFields(sheet), `${role} ${path}`).toHaveCount(0, { timeout: 3_000 });
        walked++;
      }
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    }
    expect(walked, role).toBeGreaterThanOrEqual(8);
    await page.context().clearCookies();
  });
}

test("L4: at 390 wide the back office's Sign out and user menu are at least 44px tall", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await officeSignIn(page);
  for (const button of [page.getByRole("button", { name: "Sign out" }), page.getByRole("button", { name: /Open user menu/ })]) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  for (const link of await page.getByRole("navigation").first().getByRole("link").all()) {
    const box = await link.boundingBox();
    if (box) expect(box.height, await link.getAttribute("aria-label") ?? "").toBeGreaterThanOrEqual(44);
  }
});

test("L5: the closed-shift card names who opened the shift and who closed it", async ({ page }) => {
  test.setTimeout(300_000);
  const { outletId, stationId } = devLocal();
  const shift = await register<{ data: { id: string; opened_by: string } }>("POST", "/v1/shifts", { outlet_id: outletId, station_id: stationId, float_cents: 10_000 });
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Shift", exact: true }).click();
    await page.getByRole("button", { name: "Close shift", exact: true }).click();
    await leaveChecklistOpen(page);
    await page.getByRole("button", { name: /^Next: count the cash/ }).click();
    await page.getByRole("textbox", { name: "Cash counted in the drawer" }).fill("100.00");
    await page.getByRole("button", { name: /^Close shift · counted \$100\.00/ }).click();
    await expect(page.getByRole("heading", { name: "Shift closed" })).toBeVisible();
    const opener = shift.data.opened_by;
    const line = page.getByText(new RegExp(`^Opened .+ by ${opener} · closed .+ by .+$`));
    await expect(line).toBeVisible();
    const closer = (await line.textContent())!.replace(/^.* · closed .+ by /, "");
    expect(closer).not.toBe(opener);
    await shot(page, "test-results/pos-shift-closed-names.png");
  } finally {
    await register("POST", `/v1/shifts/${shift.data.id}/close`, { counted_cash_cents: 10_000 }).catch(() => undefined);
  }
});

// The close-shift checklist is four register reads. Whichever answers last, an item is not "resolved" until its own read
// has answered since the close started, and the count cannot start before then (a "No open orders" shown while the
// orders were still loading, or from a copy cached by an earlier screen, let the count start with orders open, and a
// read answering while the person pressed Next turned the button off under the press).
const READS = [
  { name: "open orders", url: /\/v1\/outlets\/[^/]+\/orders\?.*open_only=true/, item: /^Checking open orders from this station…$/ },
  { name: "QR orders", url: /\/v1\/outlets\/[^/]+\/rounds\?.*status=pending/, item: /^Checking QR orders waiting at this outlet…$/ },
  { name: "late tickets", url: /\/v1\/outlets\/[^/]+\/print-jobs\?.*late=true/, item: /^Checking ticket printing at this outlet…$/ },
  { name: "table requests", url: /\/v1\/outlets\/[^/]+\/service-requests\?.*status=open/, item: /^Checking table requests open at this outlet…$/ },
  { name: "open orders, already loaded once,", url: /\/v1\/outlets\/[^/]+\/orders\?.*open_only=true/, item: /^Checking open orders from this station…$/, warm: true },
];
for (const read of READS) {
  test(`L5 (${read.name} answer last): the close-shift checklist waits for the register's answer before the count`, async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId, stationId } = devLocal();
    const shift = await register<{ data: { id: string } }>("POST", "/v1/shifts", { outlet_id: outletId, station_id: stationId, float_cents: 10_000 });
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    const hold = () =>
      page.route(read.url, async (route) => {
        await released;
        await route.continue();
      });
    try {
      if (!("warm" in read)) await hold();
      await pairAndSignIn(page, MANAGER_PIN);
      const destinations = page.getByRole("navigation", { name: "Destinations" });
      const firstAnswer = "warm" in read ? page.waitForResponse(read.url) : null;
      await destinations.getByRole("button", { name: "Shift", exact: true }).click();
      if (firstAnswer) {
        // The read answers once while the shift is open; the close must still wait for an answer of its own.
        await firstAnswer;
        await expect(page.getByRole("region", { name: "This station's shift" }).getByRole("heading", { name: "Shift open" })).toBeVisible();
        await hold();
      }
      await page.getByRole("button", { name: "Close shift", exact: true }).click();
      const checklist = page.getByRole("list", { name: "Before closing" });
      await expect(checklist.getByText(read.item)).toBeVisible();
      await expect(page.getByRole("button", { name: "Checking the register…" })).toBeDisabled();
      await expect(page.getByRole("button", { name: /^Next: count the cash/ })).toHaveCount(0);
      release();
      await expect(checklist.getByText(read.item)).toHaveCount(0);
      // Each all-clear line says so plainly ("No tickets not printed at this outlet" was a double negative).
      await expect(checklist.getByText(/^(Every ticket printed at this outlet|\d+ tickets? not printed at this outlet|Could not check ticket printing at this outlet)$/)).toBeVisible();
      await expect(checklist.getByText(/^No tickets/)).toHaveCount(0);
      await leaveChecklistOpen(page);
      await page.getByRole("button", { name: /^Next: count the cash/ }).click();
      await page.getByRole("textbox", { name: "Cash counted in the drawer" }).fill("100.00");
      await page.getByRole("button", { name: /^Close shift · counted \$100\.00/ }).click();
      await expect(page.getByRole("heading", { name: "Shift closed" })).toBeVisible();
    } finally {
      release();
      await register("POST", `/v1/shifts/${shift.data.id}/close`, { counted_cash_cents: 10_000 }).catch(() => undefined);
    }
  });
}
