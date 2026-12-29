import type { Page } from "@playwright/test";
import { API, devLocal, expect, keepsAppCookies, register, shot, signInBackOffice, test, WEB } from "./fixtures";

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
 * Orders writes the outlet it shows into its address (?outlet=) when there is no remembered scope, which is how WebKit
 * signs in on production builds (by cookie, keepsAppCookies false). The sign-in waits for the exact address it asked for,
 * so there it asks for the outlet too, and the page keeps the address as it is.
 */
async function openOrderAs(page: Page, role: StaffRole, orderId: string) {
  const path = keepsAppCookies(page) ? `/orders?order=${orderId}` : `/orders?order=${orderId}&outlet=${devLocal().outletId}`;
  await signInAs(page, role, path);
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

  test("Orders: the drawer has one history for every role, with no refused read", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const order = await register<{ data: { id: string; version: number } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
    try {
      for (const role of ["server", "cashier"] as const) {
        await page.context().clearCookies();
        await openOrderAs(page, role, order.data.id);
        const drawer = page.getByRole("dialog");
        await expect(drawer.getByText("Order history", { exact: true })).toBeVisible();
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await shot(page, shotPath(`order-drawer-${role}`));
        await expect(drawer.getByRole("alert")).toHaveCount(0);
        // A Server is told why the drawer has no refund, reopen or print buttons; a Cashier has them and no such line.
        await expect(drawer.getByText(/^View only\. A Cashier or above can/)).toHaveCount(role === "server" ? 1 : 0);
      }
      await page.context().clearCookies();
      await openOrderAs(page, "manager", order.data.id);
      await expect(page.getByRole("dialog").getByText("Order history", { exact: true })).toBeVisible();
      await expect(page.getByRole("dialog").getByText("Order opened", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("dialog").getByText("Activity", { exact: true })).toHaveCount(0);
    } finally {
      await register("POST", `/v1/orders/${order.data.id}/cancel`, { reason: "Test over" }).catch(() => undefined);
    }
  });

  test("Pricing: the Simulator tab is left out below Manager; a Manager has it, without drag handles", async ({ page }) => {
    await signInAs(page, "cashier", "/pricing/rules");
    const tabs = page.getByRole("navigation", { name: "Pricing sections" });
    await expect(tabs.getByRole("link", { name: "Rules" })).toBeVisible();
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await shot(page, shotPath("pricing-cashier"));
    await expect(tabs.getByRole("link", { name: "Simulator" })).toHaveCount(0);

    await page.context().clearCookies();
    await signInAs(page, "manager", "/pricing/rules");
    // Only a role that may save rules may set their order: a Manager sees the list without drag handles.
    await expect(page.getByRole("grid", { name: "Item discounts" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Reorder / })).toHaveCount(0);
    // Nor is a Manager told to drag, or which keys do, from a row or from the column headings above it.
    await expect(page.getByText("Applied from top to bottom.", { exact: true })).toBeVisible();
    await page.getByRole("grid", { name: "Item discounts", exact: true }).getByRole("row").nth(1).focus();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("grid", { name: "Item discounts", exact: true }).getByRole("columnheader", { name: "Name", exact: true })).toBeFocused();
    await expect(page.getByText("Press Enter, then the arrow keys.", { exact: true })).toHaveCount(0);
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
