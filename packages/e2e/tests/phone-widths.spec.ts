import { devLocal, expect, register, settleOrder, signInBackOffice, test, TWIN_ADMIN, WEB } from "./fixtures";

/**
 * A brand with several outlets on a phone: the row of outlet names scrolls inside itself, so no page is wider than the
 * screen, and a long printer name stays inside the button while the request is sent. On the same outlet, Today and
 * Orders count the same open orders. The brand is made for this spec and archived after it.
 */
const twin = <T>(method: string, path: string, body?: unknown) => register<{ data: T }>(method, path, body, TWIN_ADMIN).then((r) => r.data);
const OUTLETS = ["Riverside Market", "Central Station", "Garden Terrace", "Old Post Office"];
const LONG_PRINTER = "Upstairs pastry kitchen printer beside the walk-in fridge";
const made = { brandId: "", outletIds: [] as string[], orderIds: [] as string[] };

test.beforeAll(async () => {
  made.brandId = (await twin<{ id: string }>("POST", "/v1/brands", { name: "Zest Bowls" })).id;
  for (const name of OUTLETS) made.outletIds.push((await twin<{ id: string }>("POST", "/v1/outlets", { name: `Zest Bowls · ${name}`, brand_id: made.brandId })).id);
  const outlet_id = made.outletIds[0]!;
  const product = await twin<{ id: string }>("POST", "/v1/products", { name: "Zest bowl", price: 900, brand_id: made.brandId });
  const menu = await twin<{ id: string }>("POST", "/v1/menus", { name: "Zest menu", brand_id: made.brandId, sections: [{ name: "All", items: [{ product_id: product.id }] }] });
  await twin("POST", "/v1/channel-links", { channel: "pos", outlet_id, menu_id: menu.id });
  // Tickets go to the printer that is not the default, which takes only what no other printer does.
  await twin("POST", "/v1/printers", { outlet_id, name: "Kitchen", ip: "10.8.0.1" });
  await twin("POST", "/v1/printers", { outlet_id, name: LONG_PRINTER, ip: "10.8.0.2", is_default_kitchen: true });
  // One order with an item, and one with none.
  for (const lines of [[{ line_id: crypto.randomUUID(), product_id: product.id, quantity: 1 }], []]) {
    const order = await twin<{ id: string }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id });
    made.orderIds.push(order.id);
    if (!lines.length) continue;
    await twin("POST", `/v1/orders/${order.id}/lines`, { lines });
    await twin("POST", `/v1/orders/${order.id}/fire`, {});
  }
});

test.afterAll(async () => {
  for (const id of made.orderIds) await settleOrder(id, TWIN_ADMIN);
  for (const id of made.outletIds) await twin("PATCH", `/v1/outlets/${id}`, { archived: true });
  await twin("PATCH", `/v1/brands/${made.brandId}`, { archived: true });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a brand's four outlets, a long printer name and an empty open order", async ({ page }) => {
    test.setTimeout(480_000);
    await signInBackOffice(page, TWIN_ADMIN, devLocal().admin_password);
    const saved = await page.request.post(`${WEB}/api/prefs`, { data: { scope: { brandId: made.brandId, outletId: made.outletIds[0] } }, timeout: 300_000 });
    expect(saved.ok()).toBe(true);

    for (const path of ["/printing/printers", "/printing/relays", "/printing/jobs", "/floor", "/settings/stations"]) {
      await test.step(`${path} is no wider than the screen`, async () => {
        await page.goto(`${WEB}${path}`);
        const row = page.getByRole("navigation", { name: "Outlets", exact: true });
        await expect(row.getByRole("button", { name: "Riverside Market", exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        // The names still reach past the screen, inside the row, and the bar behind them is as long as they are.
        const { shown, all, bar } = await row.evaluate((n) => ({ shown: n.clientWidth, all: n.scrollWidth, bar: n.firstElementChild!.getBoundingClientRect().width }));
        expect(all).toBeGreaterThan(shown);
        expect(Math.abs(bar - all)).toBeLessThanOrEqual(1);
      });
    }

    await test.step("the open orders are the same number on Today and on Orders", async () => {
      const tile = (label: string) => page.locator("main").getByText(label, { exact: true }).first().locator("../..");
      await page.goto(`${WEB}/today`);
      await expect(tile("Open now")).toHaveText(/^Open now\s*2$/);
      await page.goto(`${WEB}/orders`);
      await expect(tile("Open")).toHaveText(/^Open\s*2$/);
    });

    await test.step("the label stays inside its button while the request is sent", async () => {
      await page.goto(`${WEB}/printing/jobs`);
      await page.getByRole("button", { name: "Print on another printer", exact: true }).first().click();
      const button = page.getByRole("dialog").getByRole("button", { name: `Print on ${LONG_PRINTER}` });
      // Held, never sent: the button keeps its spinner.
      await page.route("**/v1/print-jobs/reroute", () => undefined);
      await button.click();
      await expect(button.locator("svg")).toBeVisible();
      const over = await button.evaluate((b) => {
        const box = b.getBoundingClientRect();
        return Math.max(...Array.from(b.querySelectorAll("svg, span")).map((x) => Math.max(box.left - x.getBoundingClientRect().left, x.getBoundingClientRect().right - box.right)));
      });
      expect(over).toBeLessThanOrEqual(0);
    });
  });
});
