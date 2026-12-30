import type { Browser, BrowserContext, Page } from "@playwright/test";
import { devLocal, expect, keyIn, pairAndSignIn, register, SG_ADMIN, signInBackOffice, test, WEB } from "./fixtures";

const MANAGER_PIN = "222222"; // Mia Manager (dev seed): takes the order, the payment and the refund
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const OTHER_PNG = PNG.replace("mNk", "mNg");

test.use({ viewport: { width: 1180, height: 820 } });

/**
 * What a customer must never be left reading: the order before theirs. A POS and a customer display side by side, through
 * what goes wrong at a counter: a connection that drops or dies, a refund, a second tab, a display moved between counters.
 */
type Counter = { pos: Page; screen: Page; screenContext: BrowserContext; till: string; display: string; key: string; close: () => Promise<void> };

const newStation = async (body: Record<string, unknown>) => (await register<{ data: { id: string } }>("POST", "/v1/stations", { outlet_id: devLocal().outletId, ...body })).data.id;

async function counter(browser: Browser, pos: Page, watch: { attach: (page: Page) => void }, settings: Record<string, unknown> = {}): Promise<Counter> {
  const key = Math.random().toString(36).slice(2, 6);
  const till = await newStation({ name: `Counter ${key}`, home: "takeaway" });
  const display = await newStation({ name: `Screen ${key}`, kind: "customer", shows_station_id: till, ...settings });
  const screenContext = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const screen = await screenContext.newPage();
  watch.attach(screen);
  const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display}/pairing-code`, {});
  await screen.goto(`${WEB}/customer`);
  await expect(screen.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
  await keyIn(screen, "PIN keys", data.code);
  await screen.getByRole("button", { name: "Pair this screen" }).click();
  await expect(welcome(screen)).toBeVisible();
  await pairAndSignIn(pos, MANAGER_PIN, "sg", till);
  return {
    pos, screen, screenContext, till, display, key,
    close: async () => {
      await screenContext.close();
      for (const id of [display, till]) await register("PATCH", `/v1/stations/${id}`, { archived: true });
    },
  };
}

const welcome = (screen: Page) => screen.getByRole("heading", { name: "Good to see you" });
const checkWithCashier = (screen: Page) => screen.getByRole("heading", { name: "Please check your order with the cashier" });
const thankYou = (screen: Page) => screen.getByRole("heading", { name: "Thank you" });
const goTo = (pos: Page, name: "Floor" | "Orders") => pos.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name, exact: true }).click();

async function keyInOne({ pos, screen }: Counter) {
  await pos.getByRole("button", { name: /^Mee Goreng,/ }).click();
  await expect(screen.getByText("1 item", { exact: true })).toBeVisible();
  await expect(screen.getByText("Mee Goreng")).toBeVisible();
}
/** The order sent to the kitchen, so that the POS keeps it when the cashier moves on. */
async function send({ pos }: Counter) {
  await pos.getByRole("button", { name: "Send 1 to kitchen" }).click();
  await expect(pos.getByRole("region", { name: "Order" }).getByText(/^Sent /)).toBeVisible();
}
async function payByCard(c: Counter) {
  await c.pos.getByRole("button", { name: /^Pay \$/ }).click();
  await c.pos.getByRole("group", { name: "Payment method" }).getByRole("button", { name: "Card", exact: true }).click();
  await c.pos.getByRole("button", { name: /^Charge \$[\d.]+ by Card/ }).click();
  await expect(thankYou(c.screen)).toBeVisible();
}
const leavePaid = (pos: Page) => pos.getByRole("button", { name: /^Back to (orders|floor)$/ }).click();

/** Everything the screen shows from now on, each change of it, however short. */
async function record(screen: Page) {
  await screen.evaluate(() => {
    const seen: string[] = [document.body.innerText];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(() => {
      const now = document.body.innerText;
      if (now !== seen.at(-1)) seen.push(now);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return () => screen.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

for (const before of ["open", "paid"] as const)
  test(`customer display: an order ${before} when the connection dropped is not shown again once it is back`, async ({ browser, page, watch }) => {
    test.setTimeout(300_000);
    watch.allowConsole(/ERR_INTERNET_DISCONNECTED|Failed to load resource|access control checks|network connection|Could not connect/i);
    const c = await counter(browser, page, watch);
    try {
      await keyInOne(c);
      await send(c);
      if (before === "paid") await payByCard(c);
      const old = before === "paid" ? /Thank you/ : /Mee Goreng/;
      await expect(c.screen.locator("body")).toContainText(old);
      await c.screenContext.setOffline(true);
      await expect(checkWithCashier(c.screen)).toBeVisible({ timeout: 20_000 });
      await expect(c.screen.locator("body")).not.toContainText(old);
      // The cashier is done with that customer meanwhile (the POS says so 3 s after a payment), and the register is slow to say so.
      const left = c.pos.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/v1/customer-screen") && r.request().postDataJSON().order_id === null);
      if (before === "paid") await leavePaid(c.pos);
      await goTo(c.pos, "Floor");
      expect((await left).ok()).toBe(true);
      await c.screen.route(/\/v1\/customer-screen$/, async (route) => {
        await new Promise((r) => setTimeout(r, 1_500));
        await route.continue();
      });
      const seen = await record(c.screen);
      await c.screenContext.setOffline(false);
      await expect(welcome(c.screen)).toBeVisible({ timeout: 60_000 });
      expect((await seen()).filter((text) => old.test(text))).toEqual([]);
    } finally {
      await c.close();
    }
  });

test("customer display: a connection that dies in silence takes the amount off the screen within half a minute", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  watch.allowConsole(/Failed to load resource|access control checks|aborted/i);
  const c = await counter(browser, page, watch);
  try {
    await keyInOne(c);
    // The live connection stays open; nothing the screen asks is answered.
    await c.screen.route(/\/v1\/customer-screen$/, () => {});
    await expect(checkWithCashier(c.screen)).toBeVisible({ timeout: 31_000 });
    await expect(c.screen.locator("body")).not.toContainText(/Mee Goreng|\$\d/);
    await c.screen.unroute(/\/v1\/customer-screen$/);
    await expect(c.screen.getByText("Mee Goreng")).toBeVisible({ timeout: 45_000 });
  } finally {
    await c.close();
  }
});

test("customer display: an order refunded on the POS leaves the screen, and does not read as paid", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const c = await counter(browser, page, watch);
  try {
    await keyInOne(c);
    await send(c);
    await payByCard(c);
    const orderNo = (await c.screen.getByRole("main").innerText()).match(/[A-Z]-\d+/)![0];
    await leavePaid(c.pos);
    await goTo(c.pos, "Orders");
    await c.pos.getByRole("group", { name: "Which orders" }).getByRole("button", { name: "Closed today" }).click();
    await c.pos.getByRole("button", { name: new RegExp(`^Takeaway .*${orderNo}.*, Completed$`) }).click();
    await c.pos.getByRole("listitem").filter({ hasText: /^Bill 1/ }).getByRole("button", { name: "Refund" }).click();
    const sheet = c.pos.getByRole("dialog", { name: "Refund" });
    await sheet.getByRole("group", { name: "What to refund" }).getByRole("button", { name: "Whole bill" }).click();
    await sheet.getByRole("button", { name: "Next: why" }).click();
    await sheet.getByRole("group", { name: "Reason" }).getByRole("button").first().click();
    await sheet.getByRole("button", { name: "Next: back to" }).click();
    await sheet.getByRole("button", { name: "Review" }).click();
    await sheet.getByRole("button", { name: /^Refund \$/ }).click();
    const done = c.pos.getByRole("dialog", { name: "Refunded", exact: true });
    await expect(done).toBeVisible();
    await done.getByRole("button", { name: "Done" }).click();
    // The paid screen is kept 20 s for the customer to read their number; then nothing of the order is left, though the POS is still on it.
    await expect(welcome(c.screen)).toBeVisible({ timeout: 30_000 });
    const seen = await record(c.screen);
    await c.screen.waitForTimeout(12_000); // past the next read of the screen
    expect((await seen()).filter((text) => /Paid|Thank you|Mee Goreng/.test(text))).toEqual([]);
  } finally {
    await c.close();
  }
});

test("customer display: a second POS tab on its lock screen leaves the order in front of the customer", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const c = await counter(browser, page, watch);
  try {
    await keyInOne(c);
    const seen = await record(c.screen);
    const second = await c.pos.context().newPage();
    watch.attach(second);
    await second.goto(`${WEB}/pos`);
    await expect(second.getByRole("group", { name: "PIN keys" })).toBeVisible();
    await c.screen.waitForTimeout(12_000); // past the next read of the screen
    expect((await seen()).filter((text) => !/Mee Goreng/.test(text))).toEqual([]);
    await second.close();
  } finally {
    await c.close();
  }
});

test("customer display: an order closed while the display showed another counter is not there when it comes back", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const c = await counter(browser, page, watch);
  const other = await newStation({ name: `Other ${c.key}`, home: "takeaway" });
  try {
    await keyInOne(c);
    await send(c);
    await register("PATCH", `/v1/stations/${c.display}`, { shows_station_id: other });
    await expect(welcome(c.screen)).toBeVisible();
    await c.pos.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(c.pos.getByRole("group", { name: "PIN keys" })).toBeVisible();
    const seen = await record(c.screen);
    await register("PATCH", `/v1/stations/${c.display}`, { shows_station_id: c.till });
    await c.screen.waitForTimeout(12_000); // past the next read of the screen
    expect((await seen()).filter((text) => /Mee Goreng/.test(text))).toEqual([]);
    await expect(welcome(c.screen)).toBeVisible();
  } finally {
    await c.close();
    await register("PATCH", `/v1/stations/${other}`, { archived: true });
  }
});

test("customer display: a quantity of two digits stands clear of the name beside it", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const c = await counter(browser, page, watch);
  try {
    await keyInOne(c);
    for (let i = 1; i < 12; i++) await c.pos.getByRole("button", { name: /^Mee Goreng,/ }).click();
    await expect(c.screen.getByText("12 items", { exact: true })).toBeVisible();
    for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
      await c.screen.setViewportSize(size);
      const edges = async (text: string) =>
        c.screen.getByText(text, { exact: true }).evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const { left, right, height } = range.getBoundingClientRect();
          return { left, right, height };
        });
      const [quantity, name] = [await edges("12"), await edges("Mee Goreng")];
      expect(name.left - quantity.right, `gap at ${size.width} wide`).toBeGreaterThan(quantity.height / 6);
    }
  } finally {
    await c.close();
  }
});

test("customer display: prices changed in bulk are on the menu between customers at once", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const links = await register<{ data: { id: string; channel: string; outlet_id?: string }[] }>("GET", `/v1/channel-links?outlet_id=${devLocal().outletId}`);
  const menu = links.data.find((l) => l.channel === "pos")!.id;
  const products = await register<{ data: { id: string; name: string; price: number }[] }>("GET", "/v1/products?q=Mee%20Goreng");
  const product = products.data.find((p) => p.name === "Mee Goreng")!;
  const setPrice = (price: number) => register("POST", "/v1/products/bulk-price", { changes: [{ product_id: product.id, price }] });
  const c = await counter(browser, page, watch, { waiting_channel_link_id: menu });
  try {
    await expect(c.screen.getByText("Mee Goreng")).toBeVisible();
    await c.screen.waitForTimeout(3_000); // past what the screen reads as it connects, which would show the price by itself
    await setPrice(4321);
    await expect(c.screen.getByText("$43.21")).toBeVisible({ timeout: 8_000 });
  } finally {
    await setPrice(product.price);
    await c.close();
  }
});

test("a payment code swapped for another on a customer display can be told apart in Activity", async ({ browser, watch }) => {
  test.setTimeout(300_000);
  const key = Math.random().toString(36).slice(2, 6);
  const tender = (await register<{ data: { id: string } }>("POST", "/v1/tender-types", { name: `Code ${key}` })).data.id;
  const display = await newStation({ name: `Swap ${key}`, kind: "customer", payment_tender_type_id: tender, payment_image_url: PNG });
  await register("PATCH", `/v1/stations/${display}`, { payment_image_url: PNG });
  await register("PATCH", `/v1/stations/${display}`, { payment_image_url: OTHER_PNG });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const office = await context.newPage();
    watch.attach(office);
    await signInBackOffice(office, SG_ADMIN, devLocal().admin_password, "/audit");
    const entries = office.getByRole("row").filter({ hasText: `Swap ${key}` }).filter({ hasText: "Payment image set" });
    await expect(entries).toHaveCount(3);
    const marks = (await entries.allInnerTexts()).map((text) => text.match(/fingerprint ([0-9a-f]{16})/)?.[1]);
    expect(marks[2]).toBeTruthy(); // newest first: created, saved again, swapped
    expect(marks[1]).toBe(marks[2]);
    expect(marks[0]).not.toBe(marks[1]);
  } finally {
    await context.close();
    await register("PATCH", `/v1/stations/${display}`, { archived: true });
    await register("PATCH", `/v1/tender-types/${tender}`, { archived: true });
  }
});
