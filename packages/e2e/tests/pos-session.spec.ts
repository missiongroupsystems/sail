import type { Page } from "@playwright/test";
import { API, devLocal, expect, keyIn, pairAndSignIn, register, settleOrder, shot, test } from "./fixtures";

/**
 * PIN sessions: the register keeps one alive only while a person acts on it, and every lock ends it there too, so a
 * token left behind opens nothing. A session that ends on the register shows the PIN pad, never an error.
 */

const CASHIER_PIN = "333333";

test.use({ viewport: { width: 1180, height: 820 } });

/** The signed-in PIN session token, as the station keeps it (sessionStorage). */
async function pinToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => (JSON.parse(sessionStorage.getItem("sail.pos.session") ?? "{}") as { state?: { token?: string } }).state?.token ?? null);
  expect(token, "a PIN session token").toBeTruthy();
  return token!;
}

/** What the register says to a read with this token: 200 while the session lives, 401 once it has ended. */
const meStatus = async (token: string) => (await fetch(`${API}/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status;

test("Lock shows the PIN pad and ends the session on the register", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN);
  const token = await pinToken(page);
  expect(await meStatus(token)).toBe(200);
  await page.getByRole("banner").getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
  await expect.poll(() => meStatus(token), { message: "the old token opens nothing" }).toBe(401);
});

test("Lock while a read is still on the wire: nothing reaches the register with the ended session", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN);
  const token = await pinToken(page);
  // Hold the reads the Orders tab sends with the PIN session until the register has ended that session: without
  // the lock cancelling them first, they arrive afterwards and are refused with a 401 (the watch fixture fails on it).
  let release!: () => void;
  const ended = new Promise<void>((r) => (release = r));
  let holding = false;
  const ofSession = (r: { method(): string; headers(): Record<string, string> }) => holding && r.method() === "GET" && r.headers().authorization === `Bearer ${token}`;
  await page.route(`${API}/v1/**`, async (route) => {
    if (!ofSession(route.request())) return route.continue();
    await ended;
    await route.continue().catch(() => undefined);
  });
  page.on("response", (r) => {
    if (r.url().endsWith("/v1/stations/sessions/end")) release();
  });
  const lock = page.getByRole("banner").getByRole("button", { name: "Lock", exact: true });
  await expect(lock).toBeVisible();
  holding = true;
  const held = page.waitForRequest(ofSession);
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Orders", exact: true }).click();
  await held;
  await lock.click();
  await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
  await expect.poll(() => meStatus(token), { message: "the session ended on the register" }).toBe(401);
  await page.waitForLoadState("networkidle");
});

test("a session ended on the register shows the PIN pad, not an error, and nothing carries over to the next sign-in", async ({ page, watch }) => {
  test.setTimeout(300_000);
  watch.allow({ status: 401, url: /\/v1\//, why: "the session was ended on the register on purpose; the station answers by locking" });
  await pairAndSignIn(page, CASHIER_PIN);
  const token = await pinToken(page);
  const ended = await fetch(`${API}/v1/stations/sessions/end`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": crypto.randomUUID() }, body: "{}" });
  expect(ended.ok, "ending the session from outside the station").toBe(true);
  // Any request now meets a 401 and locks the station: a background read may get there before the tap does.
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
  await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
  await expect(page.getByText("Your session ended. Sign in again.")).toBeVisible();
  // No error notice: the register's "session has ended" is answered by the PIN pad alone.
  await expect(page.getByText(/PIN session has ended/)).toHaveCount(0);
  const pad = page.getByRole("group", { name: "PIN keys" });
  for (const d of CASHIER_PIN) await pad.getByRole("button", { name: d, exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
  await expect(page.getByText(/PIN session has ended/)).toHaveCount(0);
});

test("the inactivity lock ends the session on the register too", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN);
  const token = await pinToken(page);
  // A short timeout for the test: the station's timer follows the person's own input, not the register's clock.
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem("sail.pos.session") ?? "{}") as { state: { expiresInSeconds: number } };
    saved.state.expiresInSeconds = 12;
    sessionStorage.setItem("sail.pos.session", JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText("Locked after inactivity. Sign in to continue.")).toBeVisible();
  await expect.poll(() => meStatus(token), { message: "the idle session is ended, not left to expire" }).toBe(401);
});

/** A POS station of its own at the demo outlet with its own auto-lock, so the timer it sets stays there. */
async function stationLockingAfter(seconds: number): Promise<string> {
  const { outletId, brandId } = devLocal();
  const st = await register<{ data: { id: string } }>("POST", "/v1/stations", { name: `Auto-lock ${crypto.randomUUID().slice(0, 4)}`, kind: "pos", outlet_id: outletId, brand_id: brandId, home: "floor", auto_lock_seconds: seconds });
  return st.data.id;
}

test("a station's own short timer locks before the register's limit, without the dim warning", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN, "sg", await stationLockingAfter(15));
  const token = await pinToken(page);
  // Past the point where a 10-second warning would have dimmed the screen, it has not.
  await page.waitForTimeout(8_000);
  await expect(page.getByRole("button", { name: "Stay signed in" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Locked after inactivity. Sign in to continue.")).toBeVisible();
  await expect.poll(() => meStatus(token), { message: "the idle session is ended" }).toBe(401);
});

test("After each order locks the station once the order is sent, not while it is unsent", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN, "sg", await stationLockingAfter(0));
  const token = await pinToken(page);
  const opened = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/v1/orders");
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
  const orderId = ((await (await opened).json()) as { data: { id: string } }).data.id;
  try {
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await expect(page.getByRole("button", { name: "Send 1 to kitchen" })).toBeVisible();
    // An unsent order keeps the station open.
    await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
    expect(await meStatus(token)).toBe(200);
    await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
    await expect.poll(() => meStatus(token), { message: "the session ended with the lock" }).toBe(401);
    const order = await register<{ data: { lines: { status: string }[] } }>("GET", `/v1/orders/${orderId}`);
    expect(order.data.lines.map((l) => l.status)).toEqual(["fired"]);
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

/** A new takeaway order from the floor; its id, from the register's answer. */
async function newTakeaway(page: Page): Promise<string> {
  const opened = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/v1/orders");
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
  return ((await (await opened).json()) as { data: { id: string } }).data.id;
}

test("After each order locks on leaving an order by a top tab, but not with a line unsent", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN, "sg", await stationLockingAfter(0));
  const token = await pinToken(page);
  const orders: string[] = [];
  const tab = (name: string) => page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name, exact: true });
  try {
    orders.push(await newTakeaway(page));
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await expect(page.getByRole("button", { name: "Send 1 to kitchen" })).toBeVisible();
    // Left for the floor with a line unsent: the station stays open.
    await tab("Floor").click();
    await expect(page.getByRole("button", { name: "Takeaway order", exact: true })).toBeVisible();
    expect(await meStatus(token)).toBe(200);
    // A new order with nothing unsent, left for Orders: the station locks.
    orders.push(await newTakeaway(page));
    await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
    await tab("Orders").click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
    await expect.poll(() => meStatus(token), { message: "the session ended with the lock" }).toBe(401);
  } finally {
    for (const id of orders) await settleOrder(id).catch(() => undefined);
  }
});

test("After each order locks on leaving the paid screen for an order that stays open", async ({ page }) => {
  test.setTimeout(300_000);
  await pairAndSignIn(page, CASHIER_PIN, "sg", await stationLockingAfter(0));
  const orderId = await newTakeaway(page);
  try {
    // One dish held for later and one sent: the Send locks the station; the held dish keeps the order open once paid.
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await page.getByRole("toolbar", { name: "Order actions" }).getByRole("button", { name: "Hold", exact: true }).click();
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
    await keyIn(page, "PIN keys", CASHIER_PIN);
    // The next sign-in starts on the floor, not on the order just sent.
    await expect(page.getByRole("region", { name: "Floor plan" })).toBeVisible();
    const token = await pinToken(page);
    const { data } = await register<{ data: { order_no: string } }>("GET", `/v1/orders/${orderId}`);
    await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Orders", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(`^Takeaway ${data.order_no}\\b`) }).click();
    await page.getByRole("button", { name: /^Pay \$/ }).click();
    const methods = page.getByRole("group", { name: "Payment method" });
    await methods.getByRole("button", { name: /^More payment methods/ }).click();
    await methods.getByRole("button", { name: "Card (terminal)", exact: true }).click();
    await page.getByRole("button", { name: /^Send \$[\d.]+ to the terminal/ }).click();
    await expect(page.getByText(/^Paid · /)).toBeVisible({ timeout: 30_000 });
    expect(await meStatus(token)).toBe(200);
    await page.getByRole("button", { name: "Back to the order" }).click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
    await expect.poll(() => meStatus(token), { message: "the session ended with the lock" }).toBe(401);
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("a short timer waits while a card payment is on the terminal, and runs again once it is cancelled", async ({ page }) => {
  test.setTimeout(300_000);
  const { payment_simulator } = devLocal();
  await pairAndSignIn(page, CASHIER_PIN, "sg", await stationLockingAfter(15));
  const token = await pinToken(page);
  const orderId = await newTakeaway(page);
  try {
    await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
    await page.getByRole("button", { name: /^Pay \$/ }).click();
    const methods = page.getByRole("group", { name: "Payment method" });
    await methods.getByRole("button", { name: /^More payment methods/ }).click();
    await methods.getByRole("button", { name: "Card (terminal)", exact: true }).click();
    // The guest takes their time: the terminal does not answer until the payment is cancelled.
    const next = await fetch(`${payment_simulator}/terminals/sim-1/next`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ outcome: "timeout" }) });
    expect(next.ok).toBe(true);
    await page.getByRole("button", { name: /^Send \$[\d.]+ to the terminal/ }).click();
    await expect(page.getByText("Waiting for the terminal.")).toBeVisible();
    // Well past the station's 15 seconds with no touch, the cashier is still signed in.
    await page.waitForTimeout(25_000);
    await expect(page.getByText("Waiting for the terminal.")).toBeVisible();
    expect(await meStatus(token)).toBe(200);
    await page.getByRole("button", { name: "Cancel on terminal" }).click();
    await expect(page.getByText(/^Cancelled\. Nothing was charged\./)).toBeVisible({ timeout: 30_000 });
    // Settled, the timer runs again from there.
    await expect(page.getByText("Locked after inactivity. Sign in to continue.")).toBeVisible({ timeout: 25_000 });
    await expect.poll(() => meStatus(token), { message: "the idle session is ended" }).toBe(401);
  } finally {
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("a Lock after changed in Settings reaches a station already signed in", async ({ page }) => {
  test.setTimeout(300_000);
  const stationId = await stationLockingAfter(900);
  await pairAndSignIn(page, CASHIER_PIN, "sg", stationId);
  const token = await pinToken(page);
  await register("PATCH", `/v1/stations/${stationId}`, { auto_lock_seconds: 15 });
  // No new sign-in: the station's own list, refreshed by the outlet's stream, brings the 15 seconds.
  await expect(page.getByText("Locked after inactivity. Sign in to continue.")).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => meStatus(token), { message: "the idle session is ended" }).toBe(401);
});

test("Switch user promises the order stays open only when an order is open", async ({ page }) => {
  test.setTimeout(300_000);
  const note = page.getByText("Switch user: the order stays open for you.");
  const switchUser = async () => {
    await page.getByRole("button", { name: /Open user menu$/ }).click();
    await page.getByRole("menuitem", { name: "Switch user" }).click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
  };
  await pairAndSignIn(page, CASHIER_PIN);
  // On the floor, with no order open: the lock screen says nothing about an order (live check: it said it stayed open).
  await switchUser();
  await expect(note).toHaveCount(0);
  await shot(page, test.info().outputPath("switch-user-no-order.png"));
  await keyIn(page, "PIN keys", CASHIER_PIN);
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: "Takeaway order", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
  // With the order on screen it is kept for the next person.
  await switchUser();
  await expect(note).toBeVisible();
  await keyIn(page, "PIN keys", CASHIER_PIN);
  await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
});
