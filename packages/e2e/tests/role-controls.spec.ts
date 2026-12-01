import type { Page } from "@playwright/test";
import { API, devLocal, expect, register, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * A back-office control a role may not use is left out for that role, and an action the register refuses says why on
 * the page. Each test signs in as a new staff member of the role concerned.
 */

type StaffRole = "server" | "cashier" | "manager";

async function staffAs(role: StaffRole): Promise<{ id: string; email: string; password: string }> {
  const suffix = `${role}${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 100)}`;
  const email = `controls.${suffix}@sail.local`;
  const password = `quiet harbour lantern ${String(Date.now()).slice(-4)} round`;
  const created = await register<{ data: { id: string } }>("POST", "/v1/staff", { name: `Controls ${suffix}`, email, role });
  const link = await register<{ data: { url: string | null } }>("POST", `/v1/staff/${created.data.id}/invite`, {});
  const token = new URL(link.data.url!).hash.replace(/^#token=/, "");
  const accepted = await fetch(`${API}/v1/auth/links/accept`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ token, password }) });
  expect(accepted.ok).toBe(true);
  return { id: created.data.id, email, password };
}

async function signInAs(page: Page, role: StaffRole, path: string) {
  const who = await staffAs(role);
  await signInBackOffice(page, who.email, who.password, path);
  return who;
}

/**
 * Orders writes the outlet it shows into its address (?outlet=) when there is no remembered scope (WebKit on production
 * builds signs in by cookie, without one), so sign in on a page whose address stays put and open the order from there.
 */
async function openOrderAs(page: Page, role: StaffRole, orderId: string) {
  await signInAs(page, role, "/menu/products");
  // Leave only once the rail's prefetches are done: WebKit reports a prefetch a navigation cuts short as a console error.
  await expect(page.getByRole("heading", { name: "Menu", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.goto(`${WEB}/orders?order=${orderId}`);
}

const shotPath = (name: string) => test.info().outputPath(`${name}.png`);

test.describe("controls a role may not use", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

  test("Menu: Export products CSV is left out below Manager, and a Manager's download is the CSV", async ({ page }) => {
    await signInAs(page, "cashier", "/menu/products");
    await expect(page.getByRole("heading", { name: "Menu", level: 1 })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Products" }).or(page.getByRole("link", { name: "Products", exact: true })).first()).toBeVisible();
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await shot(page, shotPath("menu-cashier"));
    await expect(page.getByRole("link", { name: "Export products CSV" })).toHaveCount(0);
    // What the link would have fetched: the register refuses the export below Manager.
    expect((await page.request.get(`${WEB}/api/v1/exports/products.csv`)).status()).toBe(403);

    await page.context().clearCookies();
    await signInAs(page, "manager", "/menu/products");
    const link = page.getByRole("link", { name: "Export products CSV" });
    await expect(link).toBeVisible();
    const res = await page.request.get(`${WEB}/api/v1/exports/products.csv`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/csv");
  });

  test("Orders: the drawer leaves out Audit below Manager, with no refused read; a Manager sees it", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const order = await register<{ data: { id: string; version: number } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
    try {
      for (const role of ["server", "cashier"] as const) {
        await page.context().clearCookies();
        await openOrderAs(page, role, order.data.id);
        const drawer = page.getByRole("dialog");
        await expect(drawer.getByText("Events", { exact: true })).toBeVisible();
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await shot(page, shotPath(`order-drawer-${role}`));
        await expect(drawer.getByText("Audit", { exact: true })).toHaveCount(0);
        await expect(drawer.getByRole("alert")).toHaveCount(0);
      }
      await page.context().clearCookies();
      await openOrderAs(page, "manager", order.data.id);
      await expect(page.getByRole("dialog").getByText("Audit", { exact: true })).toBeVisible();
      await expect(page.getByRole("dialog").getByText(/Opened order/).first()).toBeVisible();
    } finally {
      await register("POST", `/v1/orders/${order.data.id}/cancel`, { reason: "Test over" }).catch(() => undefined);
    }
  });

  test("Pricing: the Simulator tab is left out below Manager; a Manager has it", async ({ page }) => {
    await signInAs(page, "cashier", "/pricing/rules");
    const tabs = page.getByRole("navigation", { name: "Pricing sections" });
    await expect(tabs.getByRole("link", { name: "Rules" })).toBeVisible();
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await shot(page, shotPath("pricing-cashier"));
    await expect(tabs.getByRole("link", { name: "Simulator" })).toHaveCount(0);

    await page.context().clearCookies();
    await signInAs(page, "manager", "/pricing/rules");
    await page.getByRole("navigation", { name: "Pricing sections" }).getByRole("link", { name: "Simulator" }).click();
    await expect(page).toHaveURL(`${WEB}/pricing/simulator`);
    await expect(page.getByRole("heading", { name: "This page needs a higher role" })).toHaveCount(0);
  });

  test("Sold out: a refused Remove cap says why on the page", async ({ page, watch }) => {
    const { outletId } = devLocal();
    const products = await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=5");
    const product = products.data[0]!;
    await register("POST", "/v1/stock/daily-cap", { outlet_id: outletId, product_id: product.id, quantity: 20 });
    try {
      const manager = await signInAs(page, "manager", "/menu/sold-out");
      const row = page.getByRole("row").filter({ hasText: product.name });
      await expect(row.getByRole("button", { name: "Remove cap" })).toBeVisible();
      // While the page is open, an Admin lowers this person to Cashier: the register now refuses a daily cap.
      await register("PATCH", `/v1/staff/${manager.id}`, { role: "cashier" });
      watch.allow({ status: 403, url: /\/v1\/stock\/daily-cap$/, why: "the register refuses a daily cap to a Cashier" });
      await row.getByRole("button", { name: "Remove cap" }).click();
      const alert = page.getByRole("main").getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText(/manager/i);
      await shot(page, shotPath("sold-out-refused"));
      // The cap is still there: the register refused it.
      await expect(row.getByText(/Daily cap 20/)).toBeVisible();
    } finally {
      await register("POST", "/v1/stock/daily-cap", { outlet_id: outletId, product_id: product.id, quantity: null });
    }
  });

  test("Customers: a Cashier adds a customer, and the groups, which need a Manager, are left out of the sheet", async ({ page }) => {
    await signInAs(page, "cashier", "/pricing/customers");
    await page.getByRole("button", { name: "Add customer" }).click();
    const sheet = page.getByRole("dialog");
    const name = `Walk-in ${String(Date.now()).slice(-6)}`;
    await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await sheet.getByRole("button", { name: "Add customer" }).click();
    await page.waitForTimeout(300);
    await shot(page, shotPath("customer-sheet-cashier"));
    await expect(sheet).toBeHidden();
    await page.getByRole("row").filter({ hasText: name }).click();
    await expect(page.getByRole("dialog").getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
    await expect(page.getByRole("dialog").getByRole("group", { name: "Groups" })).toHaveCount(0);
  });
});
