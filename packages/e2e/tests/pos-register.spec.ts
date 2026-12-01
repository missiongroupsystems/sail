import type { Page } from "@playwright/test";
import { API, devLocal, enterPairingCode, expect, floorTables, freeTable, GUEST, keyIn, leaveChecklistOpen, pairAndSignIn, register, settleOrder, shot, test, WEB } from "./fixtures";

/**
 * The POS register as a Cashier, a Server and a Manager drove it on an iPad (1180 × 820): what staff see after the
 * fixes of `fix/pos-register`. Each test names the tester's finding it holds. Runs in Chromium and WebKit.
 */
const MANAGER_PIN = "222222";
// Before shots: on main the checks are soft, so each test goes on to its screenshots.
const softly = process.env.POS_REGISTER_SOFT ? expect.configure({ soft: true, timeout: 4_000 }) : expect;
const CASHIER_PIN = "333333";
const SERVER_PIN = "444444";
const out = (name: string) => (process.env.POS_REGISTER_SHOTS ? `${process.env.POS_REGISTER_SHOTS}/${name}` : test.info().outputPath(name));

test.use({ viewport: { width: 1180, height: 820 } });

/** Day and Service shots of what is on screen. */
async function bothThemes(page: Page, name: string) {
  for (const theme of ["day", "service"] as const) {
    await page.evaluate((t) => (t === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
    await page.waitForTimeout(150);
    await shot(page, out(`${name}-${theme}-${test.info().project.name}.png`));
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

const destinations = (page: Page) => page.getByRole("navigation", { name: "Destinations" });

/** A dine-in order on a free table and a guest phone's session on it, made through the API. */
async function guestAtTable() {
  const { outletId, brandId } = devLocal();
  const table = await freeTable((await floorTables())[0]!.area_id);
  const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
  const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
  const token = qr.data.url.split("/t/")[1]!;
  const s = await fetch(`${API}/v1/guest/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, device_id: `pos-register-${crypto.randomUUID()}` }) });
  expect(s.status, await s.clone().text()).toBe(201);
  const guest = ((await s.json()) as { data: { guest_token: string } }).data.guest_token;
  return { table, orderId: order.data.id, guest };
}

async function callStaff(guest: string, type: string) {
  const r = await fetch(`${API}/v1/guest/requests`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${guest}`, "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ type }) });
  expect(r.status, await r.clone().text()).toBe(201);
}

for (const when of ["before", "after"] as const) {
  test(`T7 B1: a table request's Done takes its card off the Now rail at once, the request made ${when} the POS was offline and back`, async ({ page }) => {
    test.setTimeout(240_000);
    const { table, orderId, guest } = await guestAtTable();
    try {
      await pairAndSignIn(page, SERVER_PIN);
      await destinations(page).getByRole("button", { name: "Floor", exact: true }).click();
      const now = page.getByRole("complementary", { name: "Now" });
      await softly(now).toBeVisible();
      const card = now.getByRole("listitem").filter({ hasText: `Table ${table.name} · Water` });
      if (when === "before") {
        await callStaff(guest, "Water");
        await softly(card.first()).toBeVisible({ timeout: 20_000 });
      }
      // The network drops and comes back, as on the tester's run.
      await page.context().setOffline(true);
      await softly(page.getByText(/^Connection lost/)).toBeVisible({ timeout: 30_000 });
      await page.context().setOffline(false);
      await softly(page.getByText("Connected · caught up with the register")).toBeVisible({ timeout: 45_000 });
      if (when === "after") {
        await callStaff(guest, "Water");
        await softly(card.first()).toBeVisible({ timeout: 20_000 });
      }
      if (when === "before") await bothThemes(page, "B1-now-request");
      await card.first().getByRole("button", { name: "Done" }).click();
      // Well inside the rail's 60 s poll: the card goes because Done refreshed the list.
      await softly(card).toHaveCount(0, { timeout: 8_000 });
      if (when === "before") await bothThemes(page, "B1-now-request-done");
    } finally {
      await settleOrder(orderId).catch(() => undefined);
    }
  });
}

type Product = { id: string; name: string };
async function productIds(): Promise<Record<string, string>> {
  const p = await register<{ data: Product[] }>("GET", "/v1/products?limit=500");
  return Object.fromEntries(p.data.map((x) => [x.name, x.id]));
}

/** A dine-in order on a free table with lines sent to the kitchen, made through the API. */
async function sentTable(lines: { product_id: string; quantity: number }[], pax = 2) {
  const { outletId, brandId } = devLocal();
  const table = await freeTable((await floorTables())[0]!.area_id);
  const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax, outlet_id: outletId, brand_id: brandId });
  if (lines.length) {
    await register("POST", `/v1/orders/${order.data.id}/lines`, { lines: lines.map((l) => ({ line_id: crypto.randomUUID(), ...l })) });
    await register("POST", `/v1/orders/${order.data.id}/fire`, {});
  }
  return { table, orderId: order.data.id };
}

async function openTable(page: Page, name: string) {
  await destinations(page).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^Table ${name},`) }).first().click();
  await softly(page.getByRole("region", { name: "Order" })).toBeVisible();
}

/** A POS station of its own at the demo outlet, so what the test does to it (a PIN lockout, a shift) stays there. */
async function ownStation(name: string): Promise<string> {
  const { outletId, brandId } = devLocal();
  const st = await register<{ data: { id: string } }>("POST", "/v1/stations", { name: `${name} ${crypto.randomUUID().slice(0, 4)}`, kind: "pos", outlet_id: outletId, brand_id: brandId, home: "floor", pay_before_firing: false, seats_enabled: true });
  return st.data.id;
}

/** Pair this page to a station and stop at its lock screen. */
async function pairOnly(page: Page, stationId: string) {
  const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, {});
  await page.goto(`${WEB}/pos`);
  await softly(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 180_000 });
  await enterPairingCode(page, data.code);
  await softly(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
}

test("T8 1: a discount whose rule allows no override says who must be signed in, with no approval badge and no PIN sheet", async ({ page }) => {
  test.setTimeout(240_000);
  const ids = await productIds();
  const tag = crypto.randomUUID().slice(0, 6);
  const ruleKey = `manager-only-${tag}`;
  const ruleName = `Manager only ${tag}`;
  await register("POST", "/v1/pricing-rules", { rule_key: ruleKey, body: { id: ruleKey, kind: "discount", name: ruleName, calc: "percent", level: "order", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, priority: 70, application: "manual", min_role: "manager", override_allowed: false, reason_required: false, report_class: "promo" } });
  const { table, orderId } = await sentTable([{ product_id: ids["Otah"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, SERVER_PIN);
    await openTable(page, table.name);
    await page.getByRole("toolbar", { name: "Order actions" }).getByRole("button", { name: /^Discount/ }).click();
    const sheet = page.getByRole("dialog", { name: "Discount" });
    const row = sheet.getByRole("button", { name: new RegExp(ruleName) });
    await softly(row).toContainText("Needs a Manager or above signed in");
    await softly(row).not.toContainText("approval");
    await softly(row).toBeDisabled();
    // A rule that does allow an override still offers the approval.
    await softly(sheet.getByRole("button", { name: /% off bill/ })).toContainText("Manager approval");
    await bothThemes(page, "T8-1-discount-sheet");
    await softly(page.getByRole("dialog", { name: "Manager approval" })).toHaveCount(0);
  } finally {
    await settleOrder(orderId).catch(() => undefined);
    await register("POST", `/v1/pricing-rules/${ruleKey}/archive`, {});
  }
});

test("T8 2: a Cashier cannot start closing a shift someone else opened, and is told why; T6 1: the count says small differences need no reason", async ({ page }) => {
  test.setTimeout(240_000);
  const stationId = await ownStation("Register shift");
  // The Admin opens the station's shift (through the register, as the back office would).
  const shift = await register<{ data: { id: string } }>("POST", "/v1/shifts", { outlet_id: devLocal().outletId, station_id: stationId, float_cents: 10_000 });
  try {
    await pairAndSignIn(page, CASHIER_PIN, "sg", stationId);
    await destinations(page).getByRole("button", { name: "Shift", exact: true }).click();
    await softly(page.getByRole("heading", { name: "Shift open" })).toBeVisible();
    await softly(page.getByRole("button", { name: "Close shift", exact: true })).toBeDisabled();
    await softly(page.getByText(/opened this shift\. Closing someone else's shift needs a Manager or above\./)).toBeVisible();
    await bothThemes(page, "T8-2-shift-cashier");
  } finally {
    await register("POST", `/v1/shifts/${shift.data.id}/close`, { counted_cash_cents: 10_000 }).catch(() => undefined);
  }
  // Their own shift: the close goes on to the count, which says a small difference needs no reason.
  await page.getByRole("button", { name: "Open shift", exact: false }).first().waitFor();
  const float = page.getByRole("textbox", { name: "Opening float" });
  await float.fill("100.00");
  await page.getByRole("button", { name: "Open shift with $100.00" }).click();
  await page.getByRole("button", { name: "Close shift", exact: true }).click();
  await leaveChecklistOpen(page);
  await page.getByRole("button", { name: /^Next: count the cash/ }).click();
  await softly(page.getByText("A difference of up to $5.00 needs no reason.", { exact: false })).toBeVisible();
  await bothThemes(page, "T6-1-shift-count");
  await page.getByRole("textbox", { name: "Cash counted in the drawer" }).fill("100.00");
  await page.getByRole("button", { name: /^Close shift · counted/ }).click();
  await softly(page.getByRole("heading", { name: "Shift closed" })).toBeVisible();
});

test("T6 4: Add a seat shows the new seat and chooses it", async ({ page }) => {
  test.setTimeout(240_000);
  const ids = await productIds();
  const { table, orderId } = await sentTable([{ product_id: ids["Otah"]!, quantity: 1 }], 2);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await openTable(page, table.name);
    const seats = page.getByRole("group", { name: "Seat for new lines" });
    await softly(seats.getByRole("button", { name: "2", exact: true })).toBeVisible();
    await seats.getByRole("button", { name: "Add a seat" }).click();
    await softly(seats.getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
    await bothThemes(page, "T6-4-add-seat");
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("T6 5, 7: the lock screen drops an old PIN error once the next PIN starts, and a lockout says why beside its countdown", async ({ page, watch }) => {
  test.setTimeout(240_000);
  watch.allow({ status: 401, url: /\/v1\/stations\/sessions$/, why: "wrong PINs on purpose" });
  watch.allow({ status: 429, url: /\/v1\/stations\/sessions$/, why: "the lockout the wrong PINs cause" });
  const stationId = await ownStation("Register lock");
  await pairOnly(page, stationId);
  const pad = page.getByRole("group", { name: "PIN keys" });
  const said = page.locator("main").getByText("PIN not recognised");
  await keyIn(page, "PIN keys", "909090");
  await softly(said).toBeVisible();
  await bothThemes(page, "T6-5-lock-wrong-pin");
  await pad.getByRole("button", { name: "1", exact: true }).click();
  await softly(said).toHaveCount(0);
  await bothThemes(page, "T6-5-lock-next-pin");
  await pad.getByRole("button", { name: "Clear" }).click();
  // Wrong PINs until the register locks the station.
  for (let i = 0; i < 6; i++) {
    if (await page.getByText(/Try again in \d+ s/).isVisible()) break;
    await keyIn(page, "PIN keys", "909090");
    await softly(page.getByText(/PIN not recognised|Try again in \d+ s/)).toBeVisible();
  }
  await softly(page.getByText(/^Too many wrong PINs\. Try again in \d+ s$/)).toBeVisible();
  await bothThemes(page, "T6-7-lockout");
});

test("T7 B2: Pre-bill marks the bill as asked with no receipt printer, and says no printer is set up", async ({ page }) => {
  test.setTimeout(240_000);
  const ids = await productIds();
  const { table, orderId } = await sentTable([{ product_id: ids["Otah"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, SERVER_PIN);
    await openTable(page, table.name);
    await page.getByRole("button", { name: "Bill", exact: true }).click();
    await page.getByRole("region", { name: "Bill 1" }).getByRole("button", { name: "Pre-bill" }).click();
    await softly(page.getByText("Pre-bill requested")).toBeVisible();
    await softly(page.getByText("No receipt printer is set up for this station.")).toBeVisible();
    await bothThemes(page, "T7-B2-prebill");
    const o = await register<{ data: { bill_requested_at: string | null } }>("GET", `/v1/orders/${orderId}`);
    softly(o.data.bill_requested_at).not.toBeNull();
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("T7 B3: a Server's Pay with its approval chip stays inside a narrow bill card", async ({ page }) => {
  test.setTimeout(240_000);
  const ids = await productIds();
  const { table, orderId } = await sentTable([{ product_id: ids["Otah"]!, quantity: 1 }, { product_id: ids["Kopi"]!, quantity: 1 }, { product_id: ids["Mee Goreng"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, SERVER_PIN);
    await openTable(page, table.name);
    await page.getByRole("button", { name: "Bill", exact: true }).click();
    const mode = (name: string) => page.getByRole("group", { name: "Split mode" }).getByRole("button", { name, exact: true });
    await mode("Even").click();
    await page.getByRole("group", { name: "Number of bills" }).getByRole("button", { name: "3 bills" }).click();
    await softly(page.getByRole("region", { name: "Bill 3" })).toBeVisible();
    await mode("By item").click();
    await softly(page.getByRole("region", { name: "Bill 2" })).toContainText("Nothing on this bill yet.");
    const lines = page.getByRole("region", { name: "Lines" });
    await lines.getByRole("button", { name: /Kopi/ }).click();
    await page.getByRole("button", { name: "Bill 2, move the selected line here" }).click();
    await softly(page.getByRole("region", { name: "Bill 2" })).toContainText("Kopi");
    for (const name of ["Bill 1", "Bill 2"]) {
      const card = (await page.getByRole("region", { name }).boundingBox())!;
      const pay = (await page.getByRole("region", { name }).getByRole("button", { name: /^Pay / }).boundingBox())!;
      softly(pay.x, `${name}'s Pay starts inside its card`).toBeGreaterThanOrEqual(card.x);
      softly(pay.x + pay.width, `${name}'s Pay ends inside its card`).toBeLessThanOrEqual(card.x + card.width + 0.5);
    }
    await bothThemes(page, "T7-B3-bill-by-item");
  } finally {
    await settleOrder(orderId);
  }
});

test("item 12: an item with no price of its own, priced by a required choice, shows 'from' its lowest price on the POS tile and the guest menu", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const tag = crypto.randomUUID().slice(0, 6);
  const name = `House wine ${tag}`;
  const glass = await register<{ data: { id: string } }>("POST", "/v1/products", { name: `Glass ${tag}`, price: 0 });
  const bottle = await register<{ data: { id: string } }>("POST", "/v1/products", { name: `Bottle ${tag}`, price: 0 });
  const group = await register<{ data: { id: string } }>("POST", "/v1/modifier-groups", { name: `Serving ${tag}`, min_select: 1, max_select: 1, options: [{ product_id: glass.data.id, price_override: 900 }, { product_id: bottle.data.id, price_override: 4200 }] });
  const wine = await register<{ data: { id: string } }>("POST", "/v1/products", { name, price: 0, modifier_group_ids: [group.data.id] });
  const menuId = (await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/menus")).data.find((m) => m.brand_id === devLocal().brandId)!.id;
  type Section = { id: string; name: string; parent_id: string | null; sort: number; items: { product_id: string; sort: number }[]; default_course_no?: number | null };
  const sections = (await register<{ data: { sections: Section[] } }>("GET", `/v1/menus/${menuId}`)).data.sections;
  const first = sections[0]!;
  const put = (items: Section["items"]) => register("PATCH", `/v1/menus/${menuId}`, { sections: sections.map((s) => (s.id === first.id ? { ...s, items } : s)) });
  await put([...first.items, { product_id: wine.data.id, sort: 9999 }]);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await destinations(page).getByRole("button", { name: "Floor", exact: true }).click();
    await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
    await page.getByPlaceholder("Search the menu").fill(name);
    const tile = page.getByRole("button", { name: new RegExp(`^${name}, from \\$9\\.00`) });
    await softly(tile).toBeVisible();
    await softly(tile).toContainText("from $9.00");
    await bothThemes(page, "item12-pos-tile");
    await page.getByRole("button", { name: "Order", exact: true }).click();
    await page.getByRole("menuitem", { name: "Cancel order" }).click();
    await page.getByRole("dialog", { name: "Cancel order" }).getByRole("button").first().click();

    const table = await freeTable();
    const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
      await phone.getByRole("button", { name: "Search the menu" }).click({ timeout: 120_000 });
      await phone.getByRole("searchbox", { name: "Search the menu" }).fill(name);
      const row = phone.getByRole("region", { name: "Search results" });
      await softly(row).toContainText(name);
      await softly(row).toContainText("from $9.00");
      await shot(phone, out(`item12-guest-row-${test.info().project.name}.png`));
    } finally {
      await phone.close();
    }
  } finally {
    await put(first.items).catch(() => undefined);
  }
});

test("look: an approver refused on the approval sheet sees the product's inline error, not bare red text", async ({ page, watch }) => {
  test.setTimeout(240_000);
  watch.allow({ status: 403, url: /\/v1\/overrides$/, why: "a Cashier's PIN for a Manager's approval, on purpose" });
  const ids = await productIds();
  const { table, orderId } = await sentTable([{ product_id: ids["Otah"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, SERVER_PIN);
    await openTable(page, table.name);
    await page.getByRole("toolbar", { name: "Order actions" }).getByRole("button", { name: /^Discount/ }).click();
    const sheet = page.getByRole("dialog", { name: "Discount" });
    await sheet.getByRole("button", { name: /Manager comp/ }).click();
    const rule = page.getByRole("dialog", { name: "Manager comp" });
    await rule.getByRole("button", { name: "Guest complaint" }).click();
    await rule.getByRole("button", { name: /^Apply Manager comp/ }).click();
    const approval = page.getByRole("dialog", { name: "Manager approval" });
    await softly(approval).toBeVisible();
    await keyIn(page, "PIN keys", CASHIER_PIN);
    const refusal = approval.getByRole("alert");
    await softly(refusal).toContainText("Cashier");
    await bothThemes(page, "look-override-refused");
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("look: More than 8 guests labels its stepper and goes back to 1–8", async ({ page }) => {
  test.setTimeout(240_000);
  const table = await freeTable((await floorTables())[0]!.area_id);
  await pairAndSignIn(page, MANAGER_PIN);
  await destinations(page).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).first().click();
  const sheet = page.getByRole("dialog", { name: new RegExp(`Seat table ${table.name}`) });
  await sheet.getByRole("button", { name: "More than 8…" }).click();
  await softly(sheet.getByText("Guests", { exact: true })).toBeVisible();
  await bothThemes(page, "look-seat-sheet-more");
  await sheet.getByRole("button", { name: "Back to 1–8" }).click();
  await softly(sheet.getByRole("button", { name: "4 guests" })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
});

test("T8 5, 6: the refund sheet shows no amount the register did not quote: a late quote for a choice since changed, or a failed quote", async ({ page, watch }) => {
  test.setTimeout(240_000);
  watch.allow({ status: 503, url: /\/refunds\/quote$/, why: "the quote fails on purpose" });
  watch.allowConsole(/503/);
  const ids = await productIds();
  const { outletId, brandId } = devLocal();
  const created = await register<{ data: { id: string; order_no: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
  const orderId = created.data.id;
  await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: ids["Otah"]!, quantity: 1 }] });
  await register("POST", `/v1/orders/${orderId}/fire`, {});
  await settleOrder(orderId);
  await pairAndSignIn(page, MANAGER_PIN);
  await destinations(page).getByRole("button", { name: "Orders", exact: true }).click();
  await page.getByRole("group", { name: "Which orders" }).getByRole("button", { name: "Today's closed" }).click();
  await page.getByRole("button", { name: new RegExp(`^Takeaway ${created.data.order_no}\\b`) }).click();

  // The whole bill's quote is held on the wire; Some items is chosen before it answers.
  const held: (() => void)[] = [];
  await page.route(/\/refunds\/quote$/, async (route) => {
    await new Promise<void>((resolve) => held.push(resolve));
    await route.continue();
  });
  await page.getByRole("listitem").filter({ hasText: /^Bill 1/ }).getByRole("button", { name: "Refund" }).click();
  const sheet = page.getByRole("dialog", { name: "Refund" });
  await sheet.getByRole("group", { name: "What to refund" }).getByRole("button", { name: "Whole bill" }).click();
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await sheet.getByRole("group", { name: "What to refund" }).getByRole("button", { name: "Some items" }).click();
  for (const release of held.splice(0)) release();
  const summary = sheet.getByRole("complementary", { name: "Refund summary" });
  await page.waitForTimeout(1_000);
  await softly(summary.locator("div").filter({ hasText: /^Back to/ }).last()).toContainText("—");
  await softly(summary).not.toContainText("$");
  await page.unroute(/\/refunds\/quote$/);

  // A quote that fails: no tender amount and no refund total.
  await page.route(/\/refunds\/quote$/, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable", message: "The register did not reply", remedy: "Try again." }) }));
  await sheet.getByRole("group", { name: "What to refund" }).getByRole("button", { name: "Whole bill" }).click();
  await sheet.getByRole("button", { name: "Next: why" }).click();
  await sheet.getByRole("button", { name: "Customer changed mind" }).click();
  await sheet.getByRole("button", { name: "Next: back to" }).click();
  await softly(sheet.getByText(/The register did not reply/).first()).toBeVisible();
  await softly(summary.locator("div").filter({ hasText: /^Refund/ }).last()).toContainText("—");
  await softly(sheet.getByRole("button", { name: /^Refund — to / })).toBeVisible();
  await bothThemes(page, "T8-5-refund-quote-error");
  await page.unroute(/\/refunds\/quote$/);
});

test("T6 3b: an iPad whose station was paired on another iPad goes to the pairing screen, not the lock screen", async ({ page, browser, watch }) => {
  test.setTimeout(240_000);
  watch.allow({ status: 401, url: /\/v1\//, why: "the station was paired on another iPad, on purpose" });
  const stationId = await ownStation("Register pair");
  await pairAndSignIn(page, MANAGER_PIN, "sg", stationId);
  const other = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  try {
    await pairOnly(other, stationId);
  } finally {
    await other.close();
  }
  // The iPad may have gone to pairing already, on its own next read; otherwise a tap on Orders makes one.
  await destinations(page).getByRole("button", { name: "Orders", exact: true }).click({ timeout: 2_000 }).catch(() => undefined);
  await softly(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 20_000 });
  await softly(page.getByText("This iPad is no longer paired to its station. Enter a new code from the back office.")).toBeVisible();
});
