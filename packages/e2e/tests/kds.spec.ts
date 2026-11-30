import type { Browser } from "@playwright/test";
import { devLocal, enterPairingCode, expect, keyIn, pairAndSignIn, register, test, WEB } from "./fixtures";

const MANAGER_PIN = "222222"; // Mia Manager (dev seed): sends, and voids a sent line without asking anyone

test.use({ viewport: { width: 1180, height: 820 } });

test("kitchen display: pair a screen, see a sent order, bump it to ready on the POS, see a void struck", async ({ browser, page, watch }) => {
  test.setTimeout(600_000);
  const { outletId } = devLocal();
  const stations = await register<{ data: { id: string; kind: string; name: string }[] }>("GET", `/v1/outlets/${outletId}/stations`);
  const display = stations.data.find((s) => s.kind === "display");
  if (!display) throw new Error("The demo outlet has no kitchen display station");

  // The display is its own browser: a wall screen with no one signed in.
  const kdsContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const kds = await kdsContext.newPage();
  watch.attach(kds);
  const tickets = kds.getByRole("region", { name: "Tickets" });

  await test.step("pair the screen to the kitchen display station with a one-time code the POS refused", async () => {
    const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display.id}/pairing-code`, {});
    // The POS refuses a display's code before using it, so the same code still pairs the screen.
    watch.allow({ status: 400, url: /\/v1\/stations\/pair$/, why: "the POS is given the display's code on purpose" });
    await page.goto(`${WEB}/pos`);
    await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 180_000 });
    await enterPairingCode(page, data.code);
    await expect(page.getByText("This code is for a kitchen display station")).toBeVisible();
    await kds.goto(`${WEB}/kds`);
    await expect(kds.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
    await keyIn(kds, "PIN keys", data.code);
    await kds.getByRole("button", { name: "Pair this screen" }).click();
    await expect(tickets).toBeVisible();
    await expect(kds.getByText(display.name)).toBeVisible();
  });

  let table = "";
  await test.step("the POS seats a table and sends Mee Goreng and Char Kway Teow", async () => {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.getByRole("button", { name: "Floor", exact: true }).click();
    const free = page.getByRole("button", { name: /^Table \d+, Free/ }).first();
    table = /^Table (\d+)/.exec((await free.getAttribute("aria-label")) ?? "")![1]!;
    await free.click();
    await page.getByRole("button", { name: "2 guests", exact: true }).click();
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await expect(page.getByRole("button", { name: "Send 1 to kitchen" })).toBeVisible();
    await page.getByRole("button", { name: /^Char Kway Teow,/ }).click();
    await page.getByRole("button", { name: "Send 2 to kitchen" }).click();
    await expect(page.getByRole("region", { name: "Order" }).getByText(/^Sent /)).toBeVisible();
  });

  const card = () => tickets.getByRole("button", { name: new RegExp(`^(Bump|Clear) Table ${table},`) });

  await test.step("the ticket arrives on the display over the live stream, with the all-day count", async () => {
    await expect(card()).toBeVisible();
    await expect(card()).toContainText("Mee Goreng");
    await expect(card()).toContainText("Char Kway Teow");
    await expect(kds.getByRole("complementary", { name: "All day" })).toContainText("Char Kway Teow");
    // A merchant with no courses sees the ticket as before: no course heading and no held line.
    await expect(card().locator("[data-course]")).toHaveCount(0);
    await expect(card()).not.toContainText("Held:");
  });

  await test.step("a sent line voided on the POS is struck through on the ticket, which is marked changed", async () => {
    const order = page.getByRole("region", { name: "Order" });
    await order.getByRole("button", { name: /^1 Mee Goreng, / }).click();
    const sheet = page.getByRole("dialog", { name: "Mee Goreng" });
    await sheet.getByRole("button", { name: "Void" }).click();
    await sheet.getByRole("group", { name: "Reason" }).getByRole("button", { name: "Kitchen error" }).click();
    await expect(sheet).toBeHidden();
    await expect(card()).toHaveAccessibleName(/, changed$/);
    await expect(card().getByText("Voided", { exact: true })).toBeVisible();
    await expect(card().getByText("Mee Goreng")).toHaveCSS("text-decoration-line", "line-through");
    await expect(card().getByText("Char Kway Teow")).not.toHaveCSS("text-decoration-line", "line-through");
  });

  await test.step("a tap bumps the ticket off the display, and the POS shows the line ready", async () => {
    await card().click();
    await expect(card()).toHaveCount(0);
    await expect(kds.getByRole("button", { name: `Recall Table ${table}` })).toBeEnabled();
    await expect(page.getByRole("region", { name: "Order" }).getByRole("button", { name: /^1 Char Kway Teow, ready$/ })).toBeVisible();
  });

  await test.step("recall puts the ticket back on the display", async () => {
    await kds.getByRole("button", { name: `Recall Table ${table}` }).click();
    await expect(card()).toBeVisible();
    await expect(card()).toContainText("Recalled");
    await expect(page.getByRole("region", { name: "Order" }).getByRole("button", { name: /^1 Char Kway Teow, ready$/ })).toHaveCount(0);
    // Off again, so the demo register is left without open tickets for this table.
    await card().click();
    await expect(card()).toHaveCount(0);
  });

  await test.step("Done lists the bumped tickets, latest first, and recalls any of them, not only the last", async () => {
    // A second table's ticket, bumped after the first: the bar's Recall now names it.
    await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
    const free = page.getByRole("button", { name: /^Table \d+, Free/ }).first();
    const other = /^Table (\d+)/.exec((await free.getAttribute("aria-label")) ?? "")![1]!;
    await free.click();
    await page.getByRole("button", { name: "2 guests", exact: true }).click();
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
    const second = tickets.getByRole("button", { name: new RegExp(`^Bump Table ${other},`) });
    await second.click();
    await expect(second).toHaveCount(0);
    await expect(kds.getByRole("button", { name: `Recall Table ${other}` })).toBeEnabled();

    await kds.getByRole("button", { name: "Done", exact: true }).click();
    // Focus moves to Back, in the place of the Done just pressed.
    await expect(kds.getByRole("button", { name: "Back to the board" })).toBeFocused();
    const recallCards = tickets.getByRole("button", { name: /^Recall Table / });
    await expect(recallCards.first()).toHaveAccessibleName(new RegExp(`^Recall Table ${other},.*, bumped \\d`));
    // The time a done ticket shows is when it was bumped, said so, not a timer.
    await expect(recallCards.first().getByText(/^Bumped \d/)).toBeVisible();
    await expect(recallCards.first()).not.toContainText("Changed");
    await expect(tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) })).toBeVisible();
    await expect(kds.getByText(/^\d+ done$/)).toBeVisible();
    // The earlier table, though another was bumped after it.
    await tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) }).click();
    await expect(kds.getByRole("status").filter({ hasText: `Table ${table} recalled` })).toBeVisible();
    await expect(tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) })).toHaveCount(0);
    await kds.getByRole("button", { name: "Back to the board" }).click();
    await expect(kds.getByRole("button", { name: "Done", exact: true })).toBeFocused();
    await expect(card()).toBeVisible();
    await expect(card()).toContainText("Recalled");
    await card().click();
    await expect(card()).toHaveCount(0);
  });

  await kdsContext.close();
});

/** A display screen of its own, paired to the demo outlet's kitchen display station. */
async function pairedDisplay(browser: Browser) {
  const { outletId } = devLocal();
  const stations = await register<{ data: { id: string; kind: string }[] }>("GET", `/v1/outlets/${outletId}/stations`);
  const display = stations.data.find((s) => s.kind === "display");
  if (!display) throw new Error("The demo outlet has no kitchen display station");
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const kds = await context.newPage();
  const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display.id}/pairing-code`, {});
  await kds.goto(`${WEB}/kds`);
  await expect(kds.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
  await keyIn(kds, "PIN keys", data.code);
  await kds.getByRole("button", { name: "Pair this screen" }).click();
  await expect(kds.getByRole("region", { name: "Tickets" })).toBeVisible();
  return { context, kds };
}

test.describe("kitchen display with courses", () => {
  type Floor = { data: { tables: { id: string; name: string; area_id: string; order: unknown }[] } };
  const courseNames = async () => (await register<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant")).data.settings.course_names;
  // The order and table this test uses, so the cleanup can settle them whatever step failed.
  let orderId: string | null = null;
  let tableId: string | null = null;

  /**
   * Every later spec shares this merchant and its floor, so the test's order is sent whole, paid and completed (its
   * table free) and its tickets bumped, courses are turned off, and both are checked. Each step runs whatever happened
   * to the one before, and a cleanup that fails names every step that failed.
   */
  test.afterAll(async () => {
    const failed: string[] = [];
    const attempt = async (step: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (e) {
        failed.push(`${step}: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    const id = orderId;
    if (id) {
      await attempt("send what is left of the test's order", async () => {
        const o = await register<{ data: { status: string; lines: { status: string; held?: boolean }[] } }>("GET", `/v1/orders/${id}`);
        if (o.data.status === "completed" || o.data.status === "cancelled") return;
        await register("POST", `/v1/orders/${id}/fire`, { include_held: true }).catch((e: unknown) => {
          if (!/Nothing to send/.test(String(e))) throw e;
        });
      });
      await attempt("pay and complete the test's order", async () => {
        const o = await register<{ data: { status: string; checks: { id: string; balance: number }[] } }>("GET", `/v1/orders/${id}`);
        if (o.data.status === "completed" || o.data.status === "cancelled") return;
        const tenders = await register<{ data: { id: string; is_cash: boolean; provider?: string | null }[] }>("GET", "/v1/tender-types");
        const byHand = tenders.data.find((t) => !t.is_cash && !t.provider)!;
        for (const c of o.data.checks.filter((x) => x.balance > 0)) await register("POST", `/v1/checks/${c.id}/payments`, { payment_id: crypto.randomUUID(), tender_type_id: byHand.id, amount: c.balance });
        const now = await register<{ data: { status: string } }>("GET", `/v1/orders/${id}`);
        if (now.data.status !== "completed") await register("POST", `/v1/orders/${id}/complete`, {});
      });
      await attempt("bump the test's tickets off the display", async () => {
        const tickets = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${devLocal().outletId}/kitchen-tickets`);
        for (const t of tickets.data.filter((x) => x.order_id === id)) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
      });
    }
    orderId = null;
    await attempt("turn courses off", () => register("PATCH", "/v1/merchant/settings", { course_names: [] }));
    await attempt("check courses are off", async () => {
      const left = await courseNames();
      if (left.length) throw new Error(`Courses are still on after the kitchen display courses test (${left.join(", ")})`);
    });
    const table = tableId;
    if (table) {
      await attempt("check the test's table is free", async () => {
        const floor = await register<Floor>("GET", `/v1/outlets/${devLocal().outletId}/floor`);
        if (floor.data.tables.find((t) => t.id === table)?.order) throw new Error("The kitchen display courses test left its table occupied");
      });
    }
    tableId = null;
    if (failed.length) throw new Error(`The kitchen display courses test's cleanup failed:\n${failed.join("\n")}`);
  });

  test("starters sent with mains and desserts held: sections and the held line follow each send live", async ({ browser, watch }) => {
    test.setTimeout(600_000);
    const { outletId, brandId } = devLocal();
    expect(await courseNames(), "the demo merchant starts with courses off").toEqual([]);
    const { context, kds } = await pairedDisplay(browser);
    watch.attach(kds);
    const tickets = kds.getByRole("region", { name: "Tickets" });

    await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", "Mains", "Desserts"] });
    const products = new Map((await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=500")).data.map((p) => [p.name, p.id]));
    const floor = await register<Floor>("GET", `/v1/outlets/${outletId}/floor`);
    const table = floor.data.tables.find((t) => !t.order);
    if (!table) throw new Error("No free table");
    tableId = table.id;
    const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
    orderId = order.data.id;
    const add = (name: string, quantity: number, course_no: number | null) => ({ line_id: crypto.randomUUID(), product_id: products.get(name)!, quantity, course_no });
    await register("POST", `/v1/orders/${orderId}/lines`, { lines: [add("Teh Tarik", 2, null), add("Popiah", 1, 1), add("Otah", 1, 1), add("Mee Goreng", 2, 2), add("Kopi", 1, 3)] });

    const cards = tickets.getByRole("button", { name: new RegExp(`^Bump Table ${table.name},`) });
    const starters = cards.filter({ hasText: "Popiah" });
    const mains = cards.filter({ hasText: "Mee Goreng" });

    await test.step("send the starters and hold the rest: a Starters section under the drinks, and the held courses", async () => {
      await register("POST", `/v1/orders/${orderId}/fire`, { course_no: 1, hold_later: true });
      await expect(starters).toBeVisible();
      const headings = starters.locator("[data-course]");
      await expect(headings).toHaveText(["Starters"]);
      // The lines with no course come first, under no heading.
      const text = (await starters.innerText()).replace(/\s+/g, " ").toLowerCase();
      expect(text.indexOf("teh tarik")).toBeGreaterThan(-1);
      expect(text.indexOf("teh tarik")).toBeLessThan(text.indexOf("starters"));
      expect(text.indexOf("starters")).toBeLessThan(text.indexOf("popiah"));
      await expect(starters.getByText("Held: Mains 2 · Desserts 1", { exact: true })).toBeVisible();
      await expect(starters).toHaveAccessibleName(/, held Mains 2 · Desserts 1$/);
    });

    await test.step("bumped, the starters' ticket shows its sections as sent in the Done list, with no held line", async () => {
      await starters.click();
      await expect(starters).toHaveCount(0);
      await kds.getByRole("button", { name: "Done", exact: true }).click();
      // The latest first: this ticket, not an earlier one of the same table.
      const done = tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table.name},`) }).filter({ hasText: "Popiah" }).first();
      await expect(done.locator("[data-course]")).toHaveText(["Starters"]);
      await expect(done).not.toContainText("Held:");
      await kds.getByRole("button", { name: "Back to the board" }).click();
    });

    await test.step("recalled, the ticket is back with its sections and, the order's only ticket here, the held line", async () => {
      await kds.getByRole("button", { name: `Recall Table ${table.name}` }).click();
      await expect(starters).toContainText("Recalled");
      await expect(starters.locator("[data-course]")).toHaveText(["Starters"]);
      // Nothing else of the order is open here, so the recalled ticket says what is still held rather than no ticket.
      await expect(starters.getByText("Held: Mains 2 · Desserts 1", { exact: true })).toBeVisible();
      await expect(starters).toHaveAccessibleName(/, held Mains 2 · Desserts 1$/);
      await starters.click();
      await expect(starters).toHaveCount(0);
    });

    await test.step("send the mains: a new ticket under Mains shows the held line, now only Desserts, with no reload", async () => {
      await register("POST", `/v1/orders/${orderId}/fire`, { course_no: 2 });
      await expect(mains).toBeVisible();
      await expect(mains.locator("[data-course]")).toHaveText(["Mains"]);
      await expect(mains.getByText("Held: Desserts 1", { exact: true })).toBeVisible();
    });

    await test.step("release the desserts: the held line goes with no ticket event, and a plain send brings them", async () => {
      await register("POST", `/v1/orders/${orderId}/courses/3/release`, {});
      await expect(mains).not.toContainText("Held:");
      await register("POST", `/v1/orders/${orderId}/fire`, {});
      const desserts = cards.filter({ hasText: "Kopi" });
      await expect(desserts).toBeVisible();
      await expect(desserts.locator("[data-course]")).toHaveText(["Desserts"]);
      await expect(tickets).not.toContainText("Held:");
    });

    await context.close();
  });
});
