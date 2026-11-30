import { devLocal, enterPairingCode, expect, keyIn, pairAndSignIn, register, settleTable, test, WEB } from "./fixtures";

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
      await expect(kds.getByRole("complementary", { name: "All day" })).toContainText("Char Kway Teow");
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
      const other = own[1]!.name;
      await seat(other);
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
  } finally {
    for (const t of own) {
      await settleTable(t.name);
      await register("PATCH", `/v1/tables/${t.id}`, { archived: true });
    }
  }
});
