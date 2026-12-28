import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, freeTable, GUEST, pairAndSignIn, pairedDisplay, register, settleOrder, SG_ADMIN, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * A guest's allergy flagged on an order line, from the POS and from the guest's phone: the "Allergy" pills on the sheet
 * the dish is added from, none chosen; the flags as small pills on the order line; the same flags in the alert tone on
 * the kitchen display's line; and `ALLERGY: ...` under the item on the printed kitchen ticket.
 */
const MANAGER_PIN = "222222";
const { outletId, brandId, admin_password } = devLocal();

/** Wait for a sheet to finish sliding in, so the shot shows it as a person sees it. */
const still = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));

/** A shot in the Day theme, then in Service. */
async function themed(page: Page, target: Page | Locator, name: string) {
  for (const theme of ["day", "service"] as const) {
    await page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
    // Colours ease between themes; shoot once they have settled.
    await page.waitForTimeout(300);
    await shot(target, test.info().outputPath(`${name}-${theme}.png`));
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

type Job = { kind: string; text: string };
const kitchenText = async (orderId: string) => (await register<{ data: Job[] }>("GET", `/v1/outlets/${outletId}/print-jobs?order_id=${orderId}`)).data.filter((j) => j.kind === "kitchen").map((j) => j.text).join("\n");
const orderOn = async (tableId: string) => (await register<{ data: { tables: { id: string; order: { id: string } | null }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)?.order?.id ?? "";

test("an allergy flagged on the POS and from the guest's phone reaches the kitchen display and the kitchen ticket", async ({ browser, page, watch }) => {
  test.setTimeout(420_000);
  const orders: string[] = [];
  // A kitchen printer for the test, routed by Laksa's tags, so the fire renders a kitchen ticket; archived at the end.
  const [laksa] = (await register<{ data: { name: string; tags: string[] }[] }>("GET", "/v1/products?q=Laksa")).data.filter((p) => p.name === "Laksa");
  const printer = (await register<{ data: { id: string } }>("POST", "/v1/printers", { outlet_id: outletId, name: "Allergy test kitchen", ip: "10.9.0.21", role: "kitchen", include_tags: laksa!.tags.length ? laksa!.tags : ["allergy-test"] })).data;
  if (!laksa!.tags.length) throw new Error("Laksa has no tags to route a printer by");
  const { context, kds } = await pairedDisplay(browser);
  watch.attach(kds);
  try {
    let posTable = "";
    await test.step("the POS: Laksa's sheet offers the Allergy pills, none chosen; Peanuts and Milk, then Add", async () => {
      await page.setViewportSize({ width: 1180, height: 820 });
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      const table = await freeTable(undefined, { inArea: true });
      posTable = table.name;
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name}, Free`) }).click();
      await page.getByRole("button", { name: "2 guests", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
      await expect.poll(() => orderOn(table.id)).not.toBe("");
      orders.push(await orderOn(table.id));

      await page.getByRole("button", { name: /^Laksa,/ }).click();
      const sheet = page.getByRole("dialog", { name: "Laksa" });
      const allergy = sheet.getByRole("toolbar", { name: "Allergy" });
      await expect(allergy.getByRole("button")).toHaveCount(14);
      await expect(allergy.getByRole("button", { pressed: true })).toHaveCount(0);
      await allergy.getByRole("button", { name: "Peanuts" }).click();
      await allergy.getByRole("button", { name: "Milk" }).click();
      await expect(allergy.getByRole("button", { pressed: true })).toHaveText(["Peanuts", "Milk"]);
      await allergy.scrollIntoViewIfNeeded();
      await still(page);
      await themed(page, sheet, "pos-sheet");
      await sheet.getByRole("button", { name: /^Add / }).click();
      await expect(sheet).toBeHidden();
    });

    await test.step("the order line shows its flags as small pills; a Kopi with none shows nothing", async () => {
      await page.getByPlaceholder("Search the menu").fill("Kopi");
      await page.getByRole("button", { name: /^Kopi,/ }).first().click();
      await page.getByPlaceholder("Search the menu").fill("");
      const order = page.getByRole("region", { name: "Order" });
      const laksa = order.getByRole("button", { name: /^1 Laksa, allergy: Peanuts, Milk/ });
      await expect(laksa).toBeVisible();
      await expect(laksa.locator("[data-allergy]")).toHaveText("PeanutsMilk");
      // The kitchen's alert tone and warning sign, small.
      await expect(laksa.locator("[data-allergy] svg")).toHaveCount(1);
      await expect(order.getByRole("button", { name: /^1 Kopi/ }).locator("[data-allergy]")).toHaveCount(0);
      await still(page);
      await themed(page, order, "pos-order-line");
      await page.getByRole("button", { name: "Send 2 to kitchen" }).click();
      await expect(order.getByText(/^Sent /)).toBeVisible();
    });

    await test.step("the kitchen display shows the flags on that line; the printed ticket says ALLERGY under the item", async () => {
      const ticket = kds.locator("[data-ticket]").filter({ hasText: `Table ${posTable}` }).first();
      await expect(ticket).toBeVisible({ timeout: 30_000 });
      const flags = ticket.locator('[data-allergy][aria-label="Allergy: Peanuts, Milk"]');
      await expect(flags).toBeVisible();
      await expect(ticket.locator("[data-allergy]")).toHaveCount(1);
      // Read from across the kitchen: no smaller than the line's modifier text. And said by the ticket's name.
      expect(parseFloat(await flags.locator("span").first().evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14.5);
      await expect(ticket).toHaveAttribute("aria-label", /laksa, allergy: Peanuts, Milk/i);
      await themed(kds, ticket, "kds-line");
      await expect.poll(() => kitchenText(orders[0]!), { timeout: 30_000 }).toContain("ALLERGY: PEANUTS, MILK");
      const rows = (await kitchenText(orders[0]!)).split("\n");
      const at = rows.findIndex((r) => r.includes("ALLERGY: PEANUTS, MILK"));
      expect(rows[at - 1]).toMatch(/laksa/i);
    });

    await test.step("the back office's order shows the flags under the line", async () => {
      const office = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      watch.attach(office);
      try {
        await signInBackOffice(office, SG_ADMIN, admin_password);
        await office.goto(`${WEB}/orders?order=${orders[0]!}`);
        const drawer = office.getByRole("dialog");
        const line = drawer.locator("li").filter({ hasText: "Laksa" }).first();
        await expect(line.locator('[data-allergy][aria-label="Allergy: Peanuts, Milk"]')).toBeVisible({ timeout: 120_000 });
        await expect(drawer.locator("li").filter({ hasText: "Kopi" }).first().locator("[data-allergy]")).toHaveCount(0);
        await still(office);
        await shot(line, test.info().outputPath("office-order-line.png"));
      } finally {
        await office.close();
      }
    });

    await test.step("the guest flags Sesame on their dish; staff accept the round; the kitchen sees it", async () => {
      const table = await freeTable();
      const orderId = crypto.randomUUID();
      await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
      orders.push(orderId);
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
      watch.attach(phone);
      try {
        const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
        await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
        await phone.getByRole("button", { name: /^Laksa,/ }).click();
        const sheet = phone.getByRole("dialog", { name: "Laksa" });
        const allergy = sheet.getByRole("toolbar", { name: "Tell the kitchen about an allergy" });
        await expect(allergy.getByRole("button")).toHaveCount(14);
        await expect(allergy.getByRole("button", { pressed: true })).toHaveCount(0);
        await allergy.getByRole("button", { name: "Sesame" }).click();
        await allergy.scrollIntoViewIfNeeded();
        await still(phone);
        await shot(phone, test.info().outputPath("guest-sheet.png"));
        await sheet.getByRole("button", { name: /^Add (to order|·)/ }).click();
        await expect(sheet).toBeHidden();
        await phone.getByRole("button", { name: /^Review order, 1 item/ }).click();
        await expect(phone.locator('[data-allergy][aria-label="Allergy: Sesame"]')).toBeVisible();
        await still(phone);
        await shot(phone, test.info().outputPath("guest-cart.png"));
        await phone.getByRole("button", { name: /^Send/ }).first().click();
        await expect(phone.getByRole("heading", { name: "Order sent" })).toBeVisible();
      } finally {
        await phone.close();
      }
      const rounds = await register<{ data: { id: string; order_id: string; lines: { allergy_flags: string[] }[] }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`);
      const round = rounds.data.find((r) => r.order_id === orderId)!;
      expect(round.lines.map((l) => l.allergy_flags)).toEqual([["sesame"]]);
      await register("POST", `/v1/rounds/${round.id}/accept`, {});
      const ticket = kds.locator("[data-ticket]").filter({ hasText: `Table ${table.name}` }).first();
      await expect(ticket.locator('[data-allergy][aria-label="Allergy: Sesame"]')).toBeVisible({ timeout: 30_000 });
      await themed(kds, ticket, "kds-guest-line");
      await expect.poll(() => kitchenText(orderId), { timeout: 30_000 }).toContain("ALLERGY: SESAME");
    });
  } finally {
    await context.close();
    await register("PATCH", `/v1/printers/${printer.id}`, { archived: true });
    for (const id of orders) await settleOrder(id).catch(() => undefined);
  }
});
