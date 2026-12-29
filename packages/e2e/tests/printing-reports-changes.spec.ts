import type { Page } from "@playwright/test";
import { API, devLocal, expect, register, settleOrder, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * Printing, Reports and Changes as a person uses them (user tests T4 and T5): older audit entries, filters that leave
 * the address, the shift sheet's float, the test ticket, the print-jobs page, archived kitchen displays, the print hub's copy
 * command, audit details, a past day's order and the read-only Outlet sheet. Each test makes the records it needs at
 * the demo outlet and puts back what it opened.
 */

const shotPath = (name: string) => test.info().outputPath(`${name}.png`);

/** A screenshot once sheets, dialogs and menus have finished coming in or going out. */
async function settledShot(page: Page, name: string) {
  await expect(page.locator("[data-entering], [data-exiting]")).toHaveCount(0);
  await shot(page, shotPath(name));
}

async function signInAdmin(page: Page, path: string) {
  await signInBackOffice(page, "admin@sail.local", devLocal().admin_password, path);
}

/** A new staff member of the role, signed in to the back office at `path` (as role-controls.spec.ts does). */
async function signInAs(page: Page, role: "manager" | "finance", path: string) {
  const suffix = `${role}${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 100)}`;
  const email = `prc.${suffix}@sail.local`;
  const password = `quiet harbour lantern ${String(Date.now()).slice(-4)} round`;
  const created = await register<{ data: { id: string } }>("POST", "/v1/staff", { name: `Tester ${suffix}`, email, role });
  const link = await register<{ data: { url: string | null } }>("POST", `/v1/staff/${created.data.id}/invite`, {});
  const token = new URL(link.data.url!).hash.replace(/^#token=/, "");
  const accepted = await fetch(`${API}/v1/auth/links/accept`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ token, password }) });
  expect(accepted.ok).toBe(true);
  await signInBackOffice(page, email, password, path);
}

async function newPrinter(name: string) {
  const { outletId } = devLocal();
  return (await register<{ data: { id: string; ip: string } }>("POST", "/v1/printers", { outlet_id: outletId, name, ip: "10.9.0.7", role: "kitchen", include_tags: ["prc-none"] })).data;
}

/**
 * Prints the jobs given as a relay would (claim, then ack): a test ticket left queued at the demo outlet, which has no
 * printer of its own, would put "Printing is offline" on the POS of every spec after this one.
 */
async function printJobs(jobIds: string[]) {
  const { outletId } = devLocal();
  const relay = (await register<{ data: { id: string } }>("POST", "/v1/relays", { outlet_id: outletId, name: `PRC cleanup ${String(Date.now()).slice(-5)}` })).data;
  try {
    const code = (await register<{ data: { code: string } }>("POST", `/v1/relays/${relay.id}/pairing-code`, {})).data.code;
    const paired = await fetch(`${API}/v1/relays/pair`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ code }) });
    expect(paired.ok).toBe(true);
    const token = ((await paired.json()) as { data: { relay_token: string } }).data.relay_token;
    const asRelay = (path: string, body: unknown) => fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    for (const id of jobIds) {
      expect((await asRelay(`/v1/relays/${relay.id}/jobs/${id}/claim`, {})).ok).toBe(true);
      expect((await asRelay(`/v1/relays/${relay.id}/jobs/${id}/ack`, { ok: true })).ok).toBe(true);
    }
  } finally {
    await register("PATCH", `/v1/relays/${relay.id}`, { archived: true });
  }
}

test.describe("printing, reports and changes", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

  test("Changes: Show older entries reads the next page", async ({ page }) => {
    // More than one page (50) of entries in the brand: renaming one printer writes an entry each time.
    const printer = await newPrinter("PRC paging");
    for (let i = 0; i < 55; i++) await register("PATCH", `/v1/printers/${printer.id}`, { name: `PRC paging ${i}` });
    try {
      await signInAdmin(page, "/audit");
      const table = page.getByRole("grid", { name: "Activity" });
      await expect(page.getByText("50 entries shown")).toBeVisible();
      await page.getByRole("button", { name: "Show older entries" }).click();
      await expect(page.getByText(/^(\d+) entries/)).not.toHaveText("50 entries shown");
      await settledShot(page, "audit-older");
      await expect(page.getByText("Something went wrong")).toHaveCount(0);
      expect(await table.getByRole("row").count()).toBeGreaterThan(51);
    } finally {
      await register("PATCH", `/v1/printers/${printer.id}`, { archived: true });
    }
  });

  test("Changes: Clear filters and Any leave the address, so a reload shows every entry", async ({ page }) => {
    await signInAdmin(page, "/audit?action=business_days.close&target=printer");
    await expect(page.getByText("No entries match")).toBeVisible();
    // One filter set back to Any leaves the address.
    await page.getByRole("button", { name: /^.+ What$/ }).click();
    await page.getByRole("option", { name: "Everything" }).click();
    await expect(page).toHaveURL(`${WEB}/audit?action=business_days.close`);
    // Clear filters leaves it bare.
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(`${WEB}/audit`);

    // The address opened again, as a reload or a shared link does, shows every entry. It opens in a second tab: the
    // rail prefetches every section, and WebKit reports a reload that cuts one short as a console error.
    const again = await page.context().newPage();
    try {
      await again.goto(page.url());
      await expect(again.getByRole("grid", { name: "Activity" })).toBeVisible();
      await expect(again.getByText("No entries match")).toHaveCount(0);
      await expect(again.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
      await settledShot(again, "audit-cleared-reload");
    } finally {
      await again.close();
    }
  });

  test("Changes: a printer save names what changed in the sheet's words, and a save with no change adds nothing", async ({ page }) => {
    const printer = await newPrinter("PRC details");
    try {
      await register("PATCH", `/v1/printers/${printer.id}`, { ip: "10.9.0.8" });
      const before = (await register<{ data: { target_id: string }[] }>("GET", "/v1/audit?action=printers.update&limit=100")).data.filter((a) => a.target_id === printer.id).length;
      await signInAdmin(page, "/printing/printers");
      await page.getByRole("row").filter({ hasText: "PRC details" }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const after = (await register<{ data: { target_id: string }[] }>("GET", "/v1/audit?action=printers.update&limit=100")).data.filter((a) => a.target_id === printer.id).length;
      expect(after).toBe(before);

      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.goto(`${WEB}/audit?action=printers.update`);
      const row = page.getByRole("row").filter({ hasText: "PRC details" }).first();
      await expect(row).toBeVisible();
      await settledShot(page, "audit-printer-details");
      await expect(row).toContainText("IP address: 10.9.0.8");
      await expect(row).not.toContainText("Ip:");
    } finally {
      await register("PATCH", `/v1/printers/${printer.id}`, { archived: true });
    }
  });

  test("Printers: a save with a bad port opens Advanced, shows the error and puts the focus on Port", async ({ page }) => {
    const printer = await newPrinter("PRC port");
    try {
      await signInAdmin(page, "/printing/printers");
      await page.getByRole("row").filter({ hasText: "PRC port" }).click();
      const sheet = page.getByRole("dialog");
      const advanced = sheet.locator("details").filter({ has: page.locator("summary", { hasText: "Advanced" }) });
      await expect(advanced).not.toHaveAttribute("open", "");
      // A bad port typed, then Advanced closed again before Save.
      await advanced.locator("summary").click();
      await sheet.getByLabel("Port", { exact: true }).fill("70000");
      await advanced.locator("summary").click();
      await expect(advanced).not.toHaveAttribute("open", "");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(advanced).toHaveAttribute("open", "");
      await expect(advanced.getByText("Ports run from 1 to 65535")).toBeVisible();
      await expect(sheet.getByLabel("Port", { exact: true })).toBeFocused();
      await settledShot(page, "printer-bad-port");
      await expect(sheet).toBeVisible();
    } finally {
      await register("PATCH", `/v1/printers/${printer.id}`, { archived: true });
    }
  });

  test("Reports: the shift sheet shows the float by denomination as money", async ({ page }) => {
    const { outletId } = devLocal();
    const shift = await register<{ data: { id: string } }>("POST", "/v1/shifts", { outlet_id: outletId, station_id: null, name: "PRC float", float_cents: 21_500, float_counts: { "10000": 2, "500": 3 } });
    try {
      await signInAdmin(page, `/reports/shifts?status=open&outlet=${outletId}`);
      await page.getByRole("row").filter({ hasText: "PRC float" }).click();
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByText(/Float counted by notes and coins/)).toBeVisible();
      await settledShot(page, "shift-sheet");
      await expect(sheet.getByText(/Float counted by notes and coins/)).toHaveText(/2 × \S*100, 3 × \S*5$/);
      // The sheet's heading writes the business day in words, as every other date on the page.
      await expect(sheet.getByText(/business day \d{4}-\d{2}-\d{2}/)).toHaveCount(0);
    } finally {
      await register("POST", `/v1/shifts/${shift.data.id}/close`, { counted_cash_cents: 21_500, variance_reason: "End of an end-to-end test" }).catch(() => undefined);
      // The POS opens the next shift from the last close's count: a plain close after it, so later specs see one total.
      const plain = await register<{ data: { id: string } }>("POST", "/v1/shifts", { outlet_id: outletId, station_id: null, name: "PRC plain", float_cents: 5_000 });
      await register("POST", `/v1/shifts/${plain.data.id}/close`, { counted_cash_cents: 5_000 });
    }
  });

  test("Print jobs: the test ticket is headed with the brand, names the printer, and the preview has a close button", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const brand = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/brands")).data.find((b) => b.id === brandId)!;
    const name = `PRC ticket ${String(Date.now()).slice(-5)}`;
    const printer = await newPrinter(name);
    const jobs: string[] = [];
    try {
      jobs.push(...(await register<{ data: { id: string }[] }>("POST", `/v1/printers/${printer.id}/test`, {})).data.map((j) => j.id));
      await signInAdmin(page, `/printing/jobs?outlet=${outletId}`);
      await page.getByRole("button", { name: "Any printer Printer", exact: true }).click();
      await page.getByRole("option", { name }).click();
      await page.getByRole("button", { name: "Preview" }).first().click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("TEST PRINT").first()).toBeVisible();
      await settledShot(page, "job-preview");
      await expect(dialog).toContainText(brand.name);
      await expect(dialog).toContainText(`Printer: ${name}`);
      await expect(dialog).not.toContainText("Station:");
      await expect(dialog).not.toContainText(/^Sail$/m);
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toHaveCount(0);
    } finally {
      await printJobs(jobs);
      await register("PATCH", `/v1/printers/${printer.id}`, { archived: true });
    }
  });

  test("Print jobs: a refused read shows the error alone, not an empty list", async ({ page, watch }) => {
    watch.allow({ status: 503, url: /\/print-jobs/, why: "the test refuses the read" });
    watch.allowConsole(/503|Failed to load resource/);
    const { outletId } = devLocal();
    await page.route(/\/v1\/outlets\/[^/]+\/print-jobs/, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable", message: "Not answering", remedy: "Try again in a moment." }) }));
    await signInAdmin(page, `/printing/jobs?outlet=${outletId}`);
    await expect(page.getByRole("alert").filter({ hasText: "Not answering" })).toBeVisible();
    await settledShot(page, "jobs-api-error");
    // No table at all: an empty one would say there are no jobs when the read failed.
    await expect(page.getByRole("grid", { name: "Print jobs" })).toHaveCount(0);
    await expect(page.getByText("No print jobs")).toHaveCount(0);
  });

  test("Printers: an archived kitchen display can be listed and restored", async ({ page }) => {
    const { outletId } = devLocal();
    const name = `PRC display ${String(Date.now()).slice(-5)}`;
    const d = (await register<{ data: { id: string } }>("POST", "/v1/display-destinations", { outlet_id: outletId, name })).data;
    await register("PATCH", `/v1/display-destinations/${d.id}`, { archived: true });
    try {
      await signInAdmin(page, `/printing/printers?outlet=${outletId}`);
      const displays = page.getByRole("region", { name: "Kitchen displays" });
      await expect(displays.getByRole("row").first()).toBeVisible();
      await expect(displays.getByRole("row").filter({ hasText: name })).toHaveCount(0);
      await displays.getByText("Show archived").click();
      const row = displays.getByRole("row").filter({ hasText: name });
      await expect(row).toContainText("Archived");
      await displays.scrollIntoViewIfNeeded();
      await settledShot(page, "displays-archived");
      await row.click();
      await page.getByRole("dialog").getByRole("button", { name: "Restore display" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(row).not.toContainText("Archived");
    } finally {
      await register("PATCH", `/v1/display-destinations/${d.id}`, { archived: true });
    }
  });

  test("Print hubs: Copy command says so when the browser refuses the clipboard", async ({ page }) => {
    const { outletId } = devLocal();
    const name = `PRC relay ${String(Date.now()).slice(-5)}`;
    const relay = (await register<{ data: { id: string } }>("POST", "/v1/relays", { outlet_id: outletId, name })).data;
    try {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) } });
      });
      await signInAdmin(page, `/printing/relays?outlet=${outletId}`);
      await page.getByRole("button", { name: new RegExp(name) }).click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: "Pair", exact: true }).click();
      await sheet.getByText("Technical setup").click();
      await sheet.getByRole("button", { name: "Copy command" }).click();
      await expect(sheet.getByRole("alert")).toContainText("did not allow copying");
      await settledShot(page, "relay-copy-refused");
    } finally {
      await register("PATCH", `/v1/relays/${relay.id}`, { archived: true });
    }
  });

  test("Orders: a past day's paid order says how to correct it, for Finance", async ({ page }) => {
    const { outletId, brandId } = devLocal();
    const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
    const products = await register<{ data: { id: string; price: number; kind: string }[] }>("GET", `/v1/products?limit=50`);
    const product = products.data.find((p) => p.kind !== "component" && p.price > 0)!;
    await register("POST", `/v1/orders/${order.data.id}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: product.id, quantity: 1 }] });
    await settleOrder(order.data.id);
    // The register keeps no past days in the demo data: the order's answer is moved to a day before, as one would read.
    await page.route(new RegExp(`/v1/orders/${order.data.id}$`), async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { data: { business_date: string } };
      body.data.business_date = "2026-01-05";
      await route.fulfill({ response: res, body: JSON.stringify(body) });
    });
    await signInAs(page, "finance", `/orders?order=${order.data.id}&outlet=${outletId}`);
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("button", { name: "Reopen order" })).toBeDisabled();
    await settledShot(page, "order-drawer-finance");
    await expect(drawer).toContainText("Correct a past day with a refund");
  });

  test("Settings: the read-only Outlet sheet says why it is locked", async ({ page }) => {
    await signInAs(page, "manager", "/settings/outlets");
    await page.getByRole("grid").getByRole("row").nth(1).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await settledShot(page, "outlet-sheet-manager");
    await expect(sheet.getByText("Changing this needs an Admin.")).toBeVisible();
  });
});
