import type { Browser, BrowserContext, Page } from "@playwright/test";
import { devLocal, enterPairingCode, expect, freeTable, keyIn, pairAndSignIn, register, settleOrder, SG_ADMIN, shot, signInBackOffice, test, WEB } from "./fixtures";

/**
 * Defects a downstream capture run reported on stock Sail, each rebuilt here on the demo seed with that run's sequence:
 * a table request's Done on the Now rail, an iPad whose station was paired on another iPad, and the back office's
 * category moves and menu saves. Runs in Chromium and WebKit.
 */
const SERVER_PIN = "444444";
const CASHIER_PIN = "333333";

test.use({ viewport: { width: 1180, height: 820 } });

type Link = { id: string; channel: string; outlet_id: string; hold_orders: boolean; service_requests: string[] };
const stoLink = async () => (await register<{ data: Link[] }>("GET", "/v1/channel-links")).data.find((l) => l.channel === "scan_to_order" && l.outlet_id === devLocal().outletId)!;
const pendingRounds = async () => (await register<{ data: { id: string }[] }>("GET", `/v1/outlets/${devLocal().outletId}/rounds?status=pending`)).data.length;

/** A device of its own: an iPad or a guest's phone. */
async function device(browser: Browser, viewport: { width: number; height: number }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  return { context, page: await context.newPage() };
}

async function guestPhone(browser: Browser, url: string) {
  const d = await device(browser, { width: 390, height: 844 });
  await d.page.goto(url);
  await expect(d.page.getByRole("heading", { level: 1 })).toBeVisible();
  return d;
}

async function guestSends(phone: Page) {
  await phone.getByRole("button", { name: /^Kopi,/ }).first().click();
  await phone.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add to order/ }).click();
  await phone.getByRole("button", { name: /^Review order/ }).click();
  const send = phone.getByRole("button", { name: /^Send \d+ items? to the kitchen$/ });
  await expect(send).toBeEnabled();
  await send.click();
  await expect(send).toBeHidden();
  await expect(phone.getByRole("button", { name: "Order more" })).toBeVisible();
}

/*
 * The capture run counted `getByText(/table request/)` on the rail after Done and read 1 as the card staying. With
 * nothing else waiting the rail's empty state says "QR orders, table requests and pickups appear here.", which that
 * pattern also matches. The card itself goes; this holds it, on the run's own sequence.
 */
test("a table request's Done takes its card off the Now rail, after QR rounds were accepted and rejected at that table", async ({ browser }) => {
  test.setTimeout(600_000);
  const { outletId, stationId } = devLocal();
  const sto = await stoLink();
  const before = { hold: sto.hold_orders, requests: sto.service_requests };
  await register("PATCH", `/v1/channel-links/${sto.id}`, { hold_orders: false, service_requests: ["Water"] });
  const table = await freeTable();
  const url = (await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {})).data.url;
  const ipad = await device(browser, { width: 1180, height: 820 });
  const page = ipad.page;
  const phones: BrowserContext[] = [];
  const now = page.getByRole("complementary", { name: "Now" });
  const nav = page.getByRole("navigation", { name: "Destinations" });
  const floor = () => nav.getByRole("button", { name: "Floor", exact: true }).click();
  // This table's cards only: an earlier spec can leave another table's QR order waiting on the same rail.
  const qr = now.getByRole("listitem").filter({ hasText: new RegExp(`^Table ${table.name} · QR order`) });
  let orderId: string | null = null;
  try {
    const { code } = (await register<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, {})).data;
    await page.goto(`${WEB}/pos`);
    await enterPairingCode(page, code);
    await keyIn(page, "PIN keys", SERVER_PIN);
    await expect(nav).toBeVisible();
    await floor();
    await page.getByRole("region", { name: "Floor plan" }).getByRole("button", { name: new RegExp(`^Table ${table.name}, Free`) }).click();
    await page.getByRole("dialog", { name: `Seat table ${table.name}` }).getByRole("button", { name: "2 guests", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();

    const phone1 = await guestPhone(browser, url);
    phones.push(phone1.context);
    await test.step("hold off: the first phone's round goes, the second phone's waits; accepted from the order", async () => {
      await guestSends(phone1.page);
      const phone2 = await guestPhone(browser, url);
      phones.push(phone2.context);
      await guestSends(phone2.page);
      await floor();
      await expect(qr.first()).toBeVisible();
      await qr.first().getByRole("button", { name: "View" }).click();
      await expect(page.getByRole("region", { name: "Order" }).getByText("QR order waiting")).toBeVisible();
      const dock = page.getByRole("toolbar", { name: "Order actions" });
      await dock.getByRole("button", { name: /^Pay |^Accept/ }).first().click();
      const wait = page.getByRole("dialog", { name: "A QR order is waiting" });
      const n = await pendingRounds();
      if (await wait.isVisible()) await wait.getByRole("button", { name: "Accept", exact: true }).click();
      await expect.poll(pendingRounds).toBe(n - 1);
      await expect(wait.or(page.getByRole("heading", { name: /^Take payment/ }))).toBeVisible();
      if (await wait.isVisible()) await wait.getByRole("button", { name: "Close", exact: true }).click();
    });

    await register("PATCH", `/v1/channel-links/${sto.id}`, { hold_orders: true });
    await test.step("hold on: a round rejected from the Now rail with a typed reason", async () => {
      const ph = await guestPhone(browser, url);
      phones.push(ph.context);
      await guestSends(ph.page);
      await floor();
      await expect(qr.first()).toBeVisible();
      await qr.first().getByRole("button", { name: "Reject" }).click();
      const rj = page.getByRole("dialog", { name: "Reject QR order" });
      await rj.getByRole("button", { name: "Other…" }).click();
      await rj.getByRole("textbox", { name: "Reason" }).fill("Kitchen closing");
      await rj.getByRole("button", { name: /^Use this reason/ }).click();
      await expect(rj).toBeHidden();
    });
    await test.step("a round rejected as sold out, another accepted from the Now rail", async () => {
      const ph = await guestPhone(browser, url);
      phones.push(ph.context);
      await guestSends(ph.page);
      await qr.first().getByRole("button", { name: "Reject" }).click();
      const rj = page.getByRole("dialog", { name: "Reject QR order" });
      await rj.getByRole("button", { name: "Sold out", exact: true }).click();
      await expect(rj).toBeHidden();
      await expect(qr).toHaveCount(0);
      const ph3 = await guestPhone(browser, url);
      phones.push(ph3.context);
      await guestSends(ph3.page);
      await expect(qr.first()).toBeVisible();
      await qr.first().getByRole("button", { name: "Accept" }).click();
      await expect(qr).toHaveCount(0);
    });
    await test.step("offline and back, then a round accepted", async () => {
      const ph = await guestPhone(browser, url);
      phones.push(ph.context);
      await guestSends(ph.page);
      await expect(qr.first().getByRole("button", { name: "Accept" })).toBeEnabled();
      await ipad.context.setOffline(true);
      await expect(qr.first().getByRole("button", { name: "Accept" })).toBeDisabled();
      await ipad.context.setOffline(false);
      await expect(qr.first().getByRole("button", { name: "Accept" })).toBeEnabled();
      await qr.first().getByRole("button", { name: "Accept" }).click();
      await expect(qr).toHaveCount(0);
    });
    await test.step("Call staff on the first phone; Done on the Now rail takes the card off", async () => {
      await phone1.page.goto(url);
      await phone1.page.getByRole("button", { name: "Call staff", exact: true }).click();
      await phone1.page.getByRole("dialog", { name: "Call staff" }).getByRole("list", { name: "Table requests" }).getByRole("button", { name: /Water/ }).click();
      const card = now.getByRole("listitem").filter({ hasText: new RegExp(`^Table ${table.name} · Water`) });
      await expect(card).toBeVisible();
      const acked = page.waitForResponse((r) => /\/v1\/service-requests\/[^/]+\/acknowledge$/.test(r.url()));
      await card.getByRole("button", { name: "Done" }).click();
      expect((await acked).status()).toBe(200);
      expect((await register<{ data: unknown[] }>("GET", `/v1/outlets/${outletId}/service-requests?status=open`)).data).toHaveLength(0);
      // Well inside the rail's 60 s poll: Done's own read and the stream take it off.
      await expect(card).toHaveCount(0, { timeout: 8_000 });
    });
  } finally {
    orderId = (await register<{ data: { tables: { id: string; order: { id: string } | null }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === table.id)?.order?.id ?? null;
    for (const c of phones) await c.close();
    await ipad.context.close();
    await register("PATCH", `/v1/channel-links/${sto.id}`, { hold_orders: before.hold, service_requests: before.requests });
    if (orderId) await settleOrder(orderId);
  }
});

test("a guest's call shows on the locked iPad within its 10 s poll, newest first, with nothing to press", async ({ browser, page }) => {
  test.setTimeout(300_000);
  const { outletId } = devLocal();
  const sto = await stoLink();
  const before = sto.service_requests;
  await register("PATCH", `/v1/channel-links/${sto.id}`, { service_requests: ["Water"] });
  const table = await freeTable();
  const url = (await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {})).data.url;
  let phone: BrowserContext | null = null;
  try {
    await pairAndSignIn(page, SERVER_PIN);
    await page.getByRole("banner").getByRole("button", { name: "Lock", exact: true }).click();
    await expect(page.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
    const list = page.getByRole("list", { name: "Table requests" });
    const row = list.getByRole("listitem").filter({ hasText: new RegExp(`^Table ${table.name} · Water · \\d{1,2}:\\d{2}`) });
    await expect(row).toHaveCount(0);
    const guest = await guestPhone(browser, url);
    phone = guest.context;
    await guest.page.getByRole("button", { name: "Call staff", exact: true }).click();
    await guest.page.getByRole("dialog", { name: "Call staff" }).getByRole("list", { name: "Table requests" }).getByRole("button", { name: /Water/ }).click();
    // No reload and no sign-in: the locked screen's own poll brings it.
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(list.getByRole("listitem").first()).toHaveText(new RegExp(`^Table ${table.name} · `));
    await expect(list.getByRole("button")).toHaveCount(0);
    await shot(page, test.info().outputPath("lock-screen-requests.png"));
  } finally {
    if (phone) await phone.close();
    const open = (await register<{ data: { id: string; table_id: string }[] }>("GET", `/v1/outlets/${outletId}/service-requests?status=open`)).data;
    for (const r of open.filter((q) => q.table_id === table.id)) await register("POST", `/v1/service-requests/${r.id}/acknowledge`, {});
    await register("PATCH", `/v1/channel-links/${sto.id}`, { service_requests: before });
  }
});

test("a 40-character station name with no spaces wraps in its own column on the lock screen, clear of the PIN card", async ({ page }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();
  const name = `Till${"W".repeat(32)}${crypto.randomUUID().slice(0, 4)}`;
  expect(name).toHaveLength(40);
  const st = await register<{ data: { id: string } }>("POST", "/v1/stations", { name, kind: "pos", outlet_id: outletId, brand_id: brandId });
  try {
    const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${st.data.id}/pairing-code`, {});
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto(`${WEB}/pos`);
    await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 180_000 });
    await enterPairingCode(page, data.code);
    const heading = page.getByRole("heading", { level: 1, name });
    await expect(heading).toBeVisible();
    for (const size of [{ width: 820, height: 1180 }, { width: 1180, height: 820 }]) {
      await page.setViewportSize(size);
      const box = await heading.boundingBox();
      const pad = await page.getByText("Enter your PIN", { exact: true }).locator("..").boundingBox();
      expect(box && pad, `${size.width}×${size.height}`).toBeTruthy();
      // The name wraps inside its column: it ends before the PIN card starts, and the card stays whole on the screen.
      expect(box!.x + box!.width, `${size.width}×${size.height}`).toBeLessThanOrEqual(pad!.x);
      expect(pad!.x + pad!.width, `${size.width}×${size.height}`).toBeLessThanOrEqual(size.width);
      expect(await heading.evaluate((h) => h.scrollWidth <= h.clientWidth)).toBe(true);
      await shot(page, test.info().outputPath(`lock-screen-long-name-${size.width}x${size.height}.png`));
    }
  } finally {
    await register("PATCH", `/v1/stations/${st.data.id}`, { archived: true });
  }
});

/*
 * The register told such an iPad "Your PIN session has ended" with no reason when the sign-in and the other iPad's
 * pairing fell in the same millisecond (the resolver compared the two times after reading them into JS, which keeps
 * milliseconds only), so the POS locked and kept the station. The capture run's servers ran their clock at 1/1000 of
 * real speed, which put the two in one millisecond about one run in five. This test cannot make that instant happen:
 * the guard for it is the server test station-unpaired.test.ts. This is the run's sequence on the POS, ending with a
 * Lock whose end of the old PIN session is the one request let through after the other iPad paired, so what the iPad
 * learns, and from which answer, is the same on every run.
 */
test("an iPad whose station was paired on another iPad goes to pairing, after an unpair tried offline and a pairing again", async ({ browser }) => {
  test.setTimeout(300_000);
  const { stationId } = devLocal();
  const code = async () => (await register<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, {})).data.code;
  const ipad = await device(browser, { width: 1180, height: 820 });
  const page = ipad.page;
  const nav = page.getByRole("navigation", { name: "Destinations" });
  const pad = page.getByRole("group", { name: "PIN keys" });
  const pair = async (p: Page, label: string) => {
    const c = await code();
    await p.goto(`${WEB}/pos`);
    await expect(p.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible();
    await p.getByRole("textbox", { name: "Name for this iPad" }).fill(label);
    await enterPairingCode(p, c);
    await expect(p.getByRole("button", { name: "Pair this iPad again" })).toBeVisible();
  };
  try {
    await pair(page, "First");
    // A wrong PIN first, as on the lock screen's own checks.
    const refused = page.waitForResponse((r) => r.url().includes("/v1/") && r.request().method() === "POST" && r.status() >= 400);
    await keyIn(page, "PIN keys", "000000");
    await refused;
    const group = page.getByRole("group", { name: "Pair this iPad again" });
    await page.getByRole("button", { name: "Pair this iPad again" }).click();
    await ipad.context.setOffline(true);
    await group.getByRole("button", { name: "Unpair this iPad" }).click();
    await expect(page.getByText("This iPad is offline, so it is still paired. Unpair it once it is back online.")).toBeVisible();
    await ipad.context.setOffline(false);
    await expect(pad).toBeVisible();
    await group.getByRole("button", { name: "Unpair this iPad" }).click();
    await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible();

    await pair(page, "First again");
    await keyIn(page, "PIN keys", CASHIER_PIN);
    await expect(nav).toBeVisible();
    // From here the iPad's reads are held, so none can be answered for the old pairing before the Lock below.
    await page.route(/\/v1\//, (route) => (route.request().method() === "GET" ? undefined : route.fallback()));
    const other = await device(browser, { width: 1180, height: 820 });
    await pair(other.page, "Second");
    await other.context.close();
    // Lock ends the PIN session with its own token: the register answers that the pairing ended (another iPad paired).
    const ended = page.waitForResponse((r) => r.url().endsWith("/v1/stations/sessions/end"));
    await page.getByRole("banner").getByRole("button", { name: "Lock", exact: true }).click();
    const answer = await ended;
    expect(answer.status()).toBe(401);
    expect(((await answer.json()) as { details?: { reason?: string } }).details?.reason).toBe("station_unpaired");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const gone = page.getByText("This iPad is no longer paired to its station. Enter a new code from the back office.");
    await expect(gone).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 5_000 });
    await expect(pad).toHaveCount(0);
  } finally {
    await ipad.context.close();
  }
});

type Category = { id: string; name: string; parent_id: string | null; sort: number; archived: boolean };
type Route = import("@playwright/test").Route;
const run = () => `${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 100)}`;

test("Categories: a move writes one category at a time, busy until the last lands, and a refusal leaves the list as the register has it", async ({ page, watch }) => {
  watch.allow({ status: 500, url: /\/api\/v1\/categories\//, why: "the route refuses the move's second write" });
  const id = run();
  const names = ["c", "a", "b"].map((n) => `zz Write ${id} ${n}`);
  const top = (await register<{ data: Category[] }>("GET", "/v1/categories")).data.filter((c) => !c.parent_id);
  const base = Math.max(0, ...top.map((c) => c.sort)) + 10;
  for (const [i, name] of names.entries()) {
    const made = (await register<{ data: Category }>("POST", "/v1/categories", { name, parent_id: null })).data;
    await register("PATCH", `/v1/categories/${made.id}`, { sort: base + i });
  }
  await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/menu/categories");
  const down = page.getByRole("button", { name: `Move ${names[0]} down` });
  await expect(down).toBeEnabled();
  // The first write is held on the wire until the test lets it go; the second is refused; any later one would go through.
  const held: Route[] = [];
  let sent = 0;
  await page.route(/\/api\/v1\/categories\/[0-9a-f-]{36}$/, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    sent += 1;
    if (sent === 1) return void held.push(route);
    if (sent === 2) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "internal", message: "The register could not save this" }) });
    return route.continue();
  });
  await down.click();
  await expect.poll(() => held.length).toBe(1);
  // One write on the wire, nothing beside it, and the Move buttons wait for it.
  expect(sent).toBe(1);
  await expect(down).toBeDisabled();
  await held[0]!.continue();
  await expect(page.getByText("The register could not save this")).toBeVisible();
  await expect(down).toBeEnabled();
  // The refusal stopped the rest: no write went after it.
  expect(sent).toBe(2);
  // The list shows what the register stored: the first write landed, the refused one did not.
  const stored = (await register<{ data: Category[] }>("GET", "/v1/categories")).data.filter((c) => names.includes(c.name)).sort((x, y) => x.sort - y.sort || x.name.localeCompare(y.name)).map((c) => c.name);
  await expect(page.getByRole("button", { name: new RegExp(`^zz Write ${id} [abc]$`) })).toHaveText(stored);
  await page.unroute(/\/api\/v1\/categories\/[0-9a-f-]{36}$/);
});

test("Menus: a change made while the save is on the wire stays, still to save", async ({ page }) => {
  const id = run();
  const product = async (name: string, sku: string) => (await register<{ data: { id: string; name: string } }>("POST", "/v1/products", { name, price: 300, sku })).data;
  const p1 = await product(`zz Wire ${id} one`, `WI-${id}-1`);
  const p2 = await product(`zz Wire ${id} two`, `WI-${id}-2`);
  const name = `zz Wire ${id}`;
  const menu = (await register<{ data: { id: string } }>("POST", "/v1/menus", { brand_id: devLocal().brandId, name, sections: [{ id: crypto.randomUUID(), name: "Section A", items: [{ product_id: p1.id }, { product_id: p2.id }] }] })).data;
  await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/menu/menus");
  await page.getByRole("button", { name: /Menu$/ }).click();
  await page.getByRole("option", { name: new RegExp(`^${name}\\b`) }).click();
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  await page.getByRole("button", { name: `Remove ${p2.name} from Section A` }).click();
  // The save is held on the wire while the next change is made.
  let release: () => void = () => undefined;
  const letGo = new Promise<void>((r) => (release = r));
  await page.route(`**/api/v1/menus/${menu.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await letGo;
    await route.continue();
  });
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/v1/menus/${menu.id}`) && r.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: `Remove ${p1.name} from Section A` }).click();
  release();
  await saved;
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: `Remove ${p1.name} from Section A` })).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const items = (await register<{ data: { sections: { items: unknown[] }[] } }>("GET", `/v1/menus/${menu.id}`)).data.sections[0]!.items;
  expect(items).toHaveLength(0);
});
