import { devLocal, enterPairingCode, expect, freeTable, keyIn, pairAndSignIn, pairedDisplay, register, settleOrder, settleTable, test, WEB } from "./fixtures";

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

  // Two tables of this test's own, in an area of its own: the display names a ticket by its table, and the shared
  // tables have had other tests' tickets today. Settled and archived at the end.
  const key = Math.random().toString(36).slice(2, 5);
  const areaName = `Pass ${key}`;
  const area = await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name: areaName, sort: 70 });
  const own: { id: string; name: string }[] = [];
  for (const [i, name] of [`K${key}1`, `K${key}2`].entries()) own.push({ name, id: (await register<{ data: { id: string } }>("POST", "/v1/tables", { outlet_id: outletId, area_id: area.data.id, name, x: i * 3, y: 0, w: 2, h: 2 })).data.id });
  const seat = async (name: string) => {
    await page.getByRole("group", { name: "Areas" }).getByRole("button", { name: areaName }).click();
    await page.getByRole("button", { name: new RegExp(`^Table ${name}, Free`) }).click();
    await page.getByRole("button", { name: "2 guests", exact: true }).click();
  };
  try {
    let table = "";
    await test.step("the POS seats a table and sends Mee Goreng and Char Kway Teow", async () => {
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("button", { name: "Floor", exact: true }).click();
      table = own[0]!.name;
      await seat(table);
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
      await expect(kds.getByRole("complementary", { name: "To make" })).toContainText("Char Kway Teow");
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

    await test.step("Bumped lists the bumped tickets, latest first, and recalls any of them, not only the last", async () => {
      // A second table's ticket, bumped after the first: the bar's Recall now names it.
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      const other = own[1]!.name;
      await seat(other);
      await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
      await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
      const second = tickets.getByRole("button", { name: new RegExp(`^Bump Table ${other},`) });
      await second.click();
      await expect(second).toHaveCount(0);
      await expect(kds.getByRole("button", { name: `Recall Table ${other}` })).toBeEnabled();

      await kds.getByRole("button", { name: "Bumped", exact: true }).click();
      // Focus moves to Back, in the place of the Bumped just pressed.
      await expect(kds.getByRole("button", { name: "Back", exact: true })).toBeFocused();
      const recallCards = tickets.getByRole("button", { name: /^Recall Table / });
      await expect(recallCards.first()).toHaveAccessibleName(new RegExp(`^Recall Table ${other},.*, bumped \\d`));
      // The time a done ticket shows is when it was bumped, said so, not a timer.
      await expect(recallCards.first().getByText(/^Bumped \d/)).toBeVisible();
      await expect(recallCards.first()).not.toContainText("Changed");
      await expect(tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) })).toBeVisible();
      // The count, or past the display's cap of 50 the cap: the suite shares one register, and a day of runs bumps more.
      await expect(kds.getByText(/^(?:\d+|Latest 50) bumped$/)).toBeVisible();
      // The earlier table, though another was bumped after it.
      await tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) }).click();
      await expect(kds.getByRole("status").filter({ hasText: `Table ${table} recalled` })).toBeVisible();
      await expect(tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table},`) })).toHaveCount(0);
      await kds.getByRole("button", { name: "Back", exact: true }).click();
      await expect(kds.getByRole("button", { name: "Bumped", exact: true })).toBeFocused();
      await expect(card()).toBeVisible();
      await expect(card()).toContainText("Recalled");
      await card().click();
      await expect(card()).toHaveCount(0);
    });

    await kdsContext.close();
  } finally {
    for (const t of own) {
      await settleTable(t.name);
      await register("PATCH", `/v1/tables/${t.id}`, { archived: true });
    }
  }
});

test.describe("kitchen display with courses", () => {
  const courseNames = async () => (await register<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant")).data.settings.course_names;

  /** Every later spec shares this merchant: courses go off however the test ended (its order is settled in the test). */
  test.afterAll(async () => {
    await register("PATCH", "/v1/merchant/settings", { course_names: [] });
    const left = await courseNames();
    if (left.length) throw new Error(`Courses are still on after the kitchen display courses test (${left.join(", ")})`);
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
    const table = await freeTable();
    const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
    const orderId = order.data.id;
    try {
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

      await test.step("bumped, the starters' ticket shows its sections as sent in the Bumped list, with no held line", async () => {
        await starters.click();
        await expect(starters).toHaveCount(0);
        await kds.getByRole("button", { name: "Bumped", exact: true }).click();
        // The latest first: this ticket, not an earlier one of the same table.
        const done = tickets.getByRole("button", { name: new RegExp(`^Recall Table ${table.name},`) }).filter({ hasText: "Popiah" }).first();
        await expect(done.locator("[data-course]")).toHaveText(["Starters"]);
        await expect(done).not.toContainText("Held:");
        await kds.getByRole("button", { name: "Back", exact: true }).click();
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
    } finally {
      // Sent whole, paid and its tickets bumped: the table is free again for the specs after this one.
      await settleOrder(orderId);
      await context.close();
    }
  });
});
