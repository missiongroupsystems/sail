import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test as base, type Browser, type Locator, type Page, type Response } from "@playwright/test";

export const API = process.env.E2E_API_URL ?? "http://localhost:8080";
export const WEB = process.env.E2E_WEB_URL ?? "http://localhost:3000";
export const GUEST = process.env.E2E_GUEST_URL ?? "http://localhost:3001";
/** The first-run stack: an API on an empty database and its own back office (playwright.config.ts). */
export const SETUP_API = process.env.E2E_SETUP_API_URL ?? "http://localhost:8091";
export const SETUP_WEB = process.env.E2E_SETUP_WEB_URL ?? "http://localhost:3002";
/** The apps are production builds served by next start (E2E_SERVERS=production, as in CI), not development servers. */
export const PRODUCTION = process.env.E2E_SERVERS === "production";

type DemoMerchant = { merchantId: string; brandId: string; outletId: string; stationId: string };

/**
 * What `dev:local` bootstrapped (written by packages/server/scripts/dev-local.ts): the Singapore demo merchant at the
 * top level and the EU VAT café (EUR, de-DE) under `eu`, and the card-terminal simulator's address.
 */
export function devLocal(): DemoMerchant & { admin_password: string; payment_simulator: string; eu: DemoMerchant; /** A group with two brands (brand-scope.spec.ts makes the second brand and its outlets). */ twin: DemoMerchant } {
  return JSON.parse(readFileSync(resolve(import.meta.dirname, "../../server/.dev-local.json"), "utf8"));
}

export const SG_ADMIN = "admin@sail.local";
export const EU_ADMIN = "admin.eu@sail.local";
export const TWIN_ADMIN = "admin.twin@sail.local";

/** A register call as a back-office Admin would make it (signed in with email and password), by default the Singapore demo merchant's. */
export async function register<T>(method: string, path: string, body?: unknown, adminEmail = SG_ADMIN): Promise<T> {
  const token = await adminToken(adminEmail);
  const res = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json()) as T;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const adminTokens = new Map<string, string>();
async function adminToken(email: string): Promise<string> {
  const cached = adminTokens.get(email);
  if (cached) return cached;
  const token = await signInToken(API, email, devLocal().admin_password);
  adminTokens.set(email, token);
  return token;
}

/** A back-office session token from the register's own sign-in, the path the web app uses. */
export async function signInToken(api: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${api}/v1/auth/sign-in`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  const body = (await res.json()) as { data: { token: string } };
  if (!res.ok) throw new Error(`sign-in ${email} → ${res.status} ${JSON.stringify(body)}`);
  return body.data.token;
}

type Allowed = { status: number; url: RegExp; why: string };

/* ------------------------------------------------------------------ tables */

/** A table on the demo outlet's floor, with the open order holding it, if any. */
export type FloorTable = { id: string; name: string; area_id: string; order: { id: string; order_no: string } | null };

/** The test that opened each order still holding a table, as the tables fixture saw it. */
const openedBy = new Map<string, string>();

export async function floorTables(outletId = devLocal().outletId): Promise<FloorTable[]> {
  return (await register<{ data: { tables: FloorTable[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables;
}

function holders(tables: FloorTable[]): string {
  return tables
    .filter((t) => t.order)
    .map((t) => `Table ${t.name} (${t.order!.order_no}, opened by ${openedBy.get(t.order!.id) ?? "a test before this run's tracking, or the POS"})`)
    .join("; ");
}

/** How often freeTable has handed out each table in this run. */
const handedOut = new Map<string, number>();

/**
 * A free table on the demo outlet, of `areaId` (by default the first area, the one the POS floor opens on) when one is
 * free there, and only there with `inArea`. Of those, the one handed out least so far: a floor is used table by table,
 * and the register limits guest sign-ins per table per hour. The specs share one floor, so when none is free this says
 * which tests left the tables occupied rather than handing back nothing.
 */
export async function freeTable(areaId?: string, opts: { inArea?: boolean } = {}): Promise<FloorTable> {
  const all = await floorTables();
  const area = areaId ?? all[0]?.area_id;
  const tables = opts.inArea ? all.filter((t) => t.area_id === area) : all;
  const free = tables.filter((t) => !t.order);
  const preferred = free.filter((t) => t.area_id === area);
  const table = (preferred.length ? preferred : free).reduce<FloorTable | undefined>((best, t) => (!best || (handedOut.get(t.id) ?? 0) < (handedOut.get(best.id) ?? 0) ? t : best), undefined);
  if (!table) throw new Error(`no free table${opts.inArea ? " in the area" : ""}: ${tables.length} tables, ${tables.filter((t) => t.order).length} open orders, opened by ${holders(tables)}`);
  handedOut.set(table.id, (handedOut.get(table.id) ?? 0) + 1);
  return table;
}

type OpenOrder = { id: string; status: string; totals: { total: number }; checks: { id: string; balance: number }[]; lines: { status: string }[] };

/**
 * Leave a table free again: the guests' waiting rounds rejected, unsent lines sent (held ones too), then the order paid by hand (or
 * cancelled when there is nothing to pay), and its kitchen tickets bumped. Throws when the order is still open after.
 */
export async function settleOrder(orderId: string, adminEmail = SG_ADMIN): Promise<void> {
  const call = <T>(method: string, path: string, body?: unknown) => register<T>(method, path, body, adminEmail);
  const get = async () => (await call<{ data: OpenOrder & { outlet_id: string } }>("GET", `/v1/orders/${orderId}`)).data;
  let o = await get();
  if (o.status !== "completed" && o.status !== "cancelled") {
    const rounds = await call<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${o.outlet_id}/rounds?status=pending`);
    for (const r of rounds.data.filter((x) => x.order_id === orderId)) await call("POST", `/v1/rounds/${r.id}/reject`, { reason: "Test over" });
    o = await get();
    // Held lines too (a held course, a line held by hand): a plain send leaves them, and the order would stay open.
    if (o.lines.some((l) => l.status === "pending" || l.status === "held")) await call("POST", `/v1/orders/${orderId}/fire`, { include_held: true });
    o = await get();
    if (o.totals.total === 0) await call("POST", `/v1/orders/${orderId}/cancel`, { reason: "Test over" });
    else {
      const tenders = await call<{ data: { id: string; is_cash: boolean; provider?: string | null }[] }>("GET", "/v1/tender-types");
      const byHand = tenders.data.find((t) => !t.is_cash && !t.provider)!.id;
      for (const c of o.checks.filter((x) => x.balance > 0)) await call("POST", `/v1/checks/${c.id}/payments`, { payment_id: crypto.randomUUID(), tender_type_id: byHand, amount: c.balance });
    }
    o = await get();
    if (o.status !== "completed" && o.status !== "cancelled") throw new Error(`order ${orderId} is still ${o.status} after settling: its table stays occupied`);
  }
  const tickets = await call<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${o.outlet_id}/kitchen-tickets`);
  for (const t of tickets.data.filter((x) => x.order_id === orderId)) await call("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
}

/** Settle whatever order holds the demo outlet's table of this name (one the POS seated, say). */
export async function settleTable(name: string): Promise<void> {
  const order = (await floorTables()).find((t) => t.name === name)?.order;
  if (order) await settleOrder(order.id);
}

/* ------------------------------------------------------------------ fixtures */

/**
 * What the watch fixture records on the pages it is attached to: console errors, uncaught errors (React's hydration
 * errors in a production build arrive here, through window.reportError, as "Minified React error #418"), and responses
 * of 400 or more from the register or the apps, less those declared expected. watch.spec.ts tests it.
 */
export function watchPages() {
  const problems: string[] = [];
  const allowed: Allowed[] = [];
  const allowedConsole: RegExp[] = [];
  const attach = (p: Page) => {
    p.on("console", (m) => {
      if (m.type() !== "error") return;
      // The browser logs every 4xx/5xx response as a console error too; the response handler judges those.
      if (/Failed to load resource: the server responded with a status of \d+/.test(m.text())) return;
      if (allowedConsole.some((r) => r.test(m.text()))) return;
      problems.push(`console error on ${p.url()}: ${m.text().slice(0, 4000)}`);
    });
    p.on("pageerror", (e) => {
      if (!allowedConsole.some((r) => r.test(e.message))) problems.push(`uncaught on ${p.url()}: ${e.message}`);
    });
    p.on("response", (r: Response) => {
      if (r.status() < 400) return;
      const url = r.url();
      if (![API, WEB, GUEST, SETUP_API, SETUP_WEB].some((origin) => url.startsWith(origin))) return;
      if (allowed.some((a) => a.status === r.status() && a.url.test(url))) return;
      problems.push(`HTTP ${r.status()} ${r.request().method()} ${url}`);
    });
  };
  return { problems, allow: (a: Allowed) => void allowed.push(a), allowConsole: (r: RegExp) => void allowedConsole.push(r), attach };
}

/**
 * Every test watches its pages: a console error, or a response of 400 or more from the register or the apps, fails
 * the test unless the test declared it expected (a wrong PIN on purpose, say). This is what catches a refused
 * permission or a duplicate payment call that the screen itself shrugs off.
 */
export const test = base.extend<{ watch: { allow: (a: Allowed) => void; /** A console error or uncaught error the test expects, by its text. */ allowConsole: (text: RegExp) => void; attach: (page: Page) => void }; tables: void }>({
  /**
   * The specs share the demo outlet's floor, so a test that seats a table frees it before it ends (settleOrder in a
   * finally). A passing test that leaves one occupied fails here, by name; the tables a failing test leaves are noted
   * so that freeTable can say who holds them.
   */
  tables: [
    async ({}, use, testInfo) => {
      const before = new Set((await floorTables()).flatMap((t) => (t.order ? [t.order.id] : [])));
      await use();
      const left = (await floorTables()).filter((t) => t.order && !before.has(t.order.id));
      const who = `${testInfo.project.name} ${testInfo.file.split("/").pop()}:${testInfo.line} "${testInfo.title}"`;
      for (const t of left) openedBy.set(t.order!.id, who);
      if (left.length && testInfo.status === testInfo.expectedStatus) throw new Error(`this test left ${left.length} table(s) occupied: ${left.map((t) => `Table ${t.name} (${t.order!.order_no})`).join(", ")}; settle each order it opens in a finally (settleOrder)`);
    },
    { auto: true },
  ],
  watch: [
    async ({ page }, use, testInfo) => {
      const { problems, allow, allowConsole, attach } = watchPages();
      attach(page);
      await use({ allow, allowConsole, attach });
      if (testInfo.status === testInfo.expectedStatus) expect(problems, "console errors and failed requests").toEqual([]);
      else if (problems.length) await testInfo.attach("console errors and failed requests", { body: problems.join("\n"), contentType: "text/plain" });
    },
    { auto: true },
  ],
});

export { expect };

/**
 * A screenshot for the record that leaves the page alone. Playwright hides the text caret by writing
 * `caret-color: transparent !important` into every input's inline style for the shot, then restores it; on a page the
 * development server has not hydrated yet, React then finds a style the server never rendered and reports a hydration
 * mismatch (live-round5 M6 on /settings/merchant, 5 of 6 sandbox runs). `caret: "initial"` touches no element.
 */
export async function shot(target: Page | Locator, path: string): Promise<void> {
  await target.screenshot({ path, caret: "initial" });
}

/**
 * WCAG 2 contrast ratio of an element's text colour against the first opaque background behind it.
 * The element is looked up and read in one evaluation: a table replaces its body once after hydration, and an element
 * handle resolved a moment earlier can by then be detached, with empty computed colours.
 */
export async function textContrast(page: Page, selector: string): Promise<{ ratio: number; color: string; background: string }> {
  await page.locator(selector).first().waitFor({ state: "attached" });
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`No element matches ${sel}`);
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) throw new Error(`Unexpected colour ${c}`);
      const [r, g, b, a = 1] = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: r!, g: g!, b: b!, a };
    };
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const color = getComputedStyle(el).color;
    let node: Element | null = el;
    let background = "rgb(255, 255, 255)";
    while (node) {
      const bg = getComputedStyle(node).backgroundColor;
      if (parse(bg).a > 0.5) {
        background = bg;
        break;
      }
      node = node.parentElement;
    }
    const [l1, l2] = [lum(parse(color)), lum(parse(background))].sort((a, b) => b - a);
    return { ratio: (l1! + 0.05) / (l2! + 0.05), color, background };
  }, selector);
}

/**
 * Whether the web app's cookies stay in this page's browser. A production build (next start) sets the session, scope
 * and preference cookies Secure, and WebKit drops a Secure cookie on plain-http localhost (Chromium treats localhost as
 * secure and keeps it); a development server sets them without Secure. So in WebKit on production builds, signing in
 * through the form, or anything that sets a preference (POST /api/prefs), leaves no cookie behind.
 */
export function keepsAppCookies(page: Page): boolean {
  return !PRODUCTION || page.context().browser()?.browserType().name() !== "webkit";
}

/**
 * Sign in to the back office and open `path` (Today by default): through the sign-in form, so that Chromium always and
 * WebKit on the development servers sign in as a person does, the form sending them on to `path` as a link to a page
 * behind sign-in would. Where the browser drops the session cookie the form's answer sets (keepsAppCookies is false:
 * WebKit on production builds), it is given the register's token for the same person as a cookie without Secure
 * instead, and no remembered scope: the pages then start on the merchant's first brand and outlets. Either way the page
 * opened is `path` itself, so a test for another page does not pass through Today and leave it loading (WebKit reports
 * the rail's prefetches that a navigation cuts short as console errors).
 */
export async function signInBackOffice(page: Page, email: string, password: string, path = "/today"): Promise<void> {
  if (!keepsAppCookies(page)) {
    const token = await signInToken(API, email, password);
    await page.context().addCookies([{ name: "sail_session", value: token, url: WEB, httpOnly: true, sameSite: "Lax" }]);
    await page.goto(`${WEB}${path}`);
    await expect(page).toHaveURL(`${WEB}${path}`);
    return;
  }
  await page.goto(path === "/today" ? `${WEB}/login` : `${WEB}/login?next=${encodeURIComponent(path)}`);
  const signIn = async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}${path}`, { timeout: 30_000 });
  };
  // A development server can cut the first sign-in short while it compiles Today, so there it is tried until it
  // lands. A production build compiles nothing: one try, so a sign-in that cannot work fails at once, not after minutes.
  if (PRODUCTION) await signIn();
  else await expect(signIn).toPass({ timeout: 300_000 });
}

/**
 * After a back-office sign-in: wait until Today has rendered with its figures and its requests are done, then leave
 * it for a blank page. On a dev server, a page left open reloads itself when the next route compiles (Fast Refresh
 * "had to perform a full reload"), and in WebKit that reload of Today cut the next goto short or left its hot-update
 * fetch to fail in the console. The app itself navigates once: a production build never bounced back to Today (0 of
 * 40 sign-ins in WebKit).
 */
export async function leaveToday(page: Page) {
  await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("Open now")).toBeVisible({ timeout: 120_000 });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.goto("about:blank");
}

/**
 * On the close-shift checklist, leave every open item for the next shift once the register has answered each of its
 * reads (until then an item reads "Checking …" and Next: count the cash stays disabled). Each Leave for next shift is found afresh, and each click
 * waits for its button to go: a left item loses its button, so a list of the buttons taken up front points past the end.
 * The checklist has four items, so four clicks at most.
 */
export async function leaveChecklistOpen(page: Page) {
  await expect(page.getByRole("button", { name: "Next: count the cash" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Before closing" }).getByText(/^Checking /)).toHaveCount(0, { timeout: 30_000 });
  const leave = page.getByRole("list", { name: "Before closing" }).getByRole("button", { name: "Leave for next shift", exact: true });
  for (let i = 0; i < 4; i++) {
    const open = await leave.count();
    if (open === 0) break;
    await leave.first().click();
    await expect(leave).toHaveCount(open - 1);
  }
  await expect(leave).toHaveCount(0);
}

/** Tap digits on a keypad (the PIN pad or an amount pad). */
export async function keyIn(page: Page, group: string, digits: string) {
  const pad = page.getByRole("group", { name: group }).last();
  for (const d of digits) await pad.getByRole("button", { name: d, exact: true }).click();
}

/**
 * Enter a pairing code on the POS pairing screen and pair. The code has a text field of its own (not the PIN pad the
 * next screen uses); it pairs on the button, so the iPad can be named first (polish-pilot A6).
 */
export async function enterPairingCode(page: Page, code: string) {
  await page.getByRole("textbox", { name: "Pairing code" }).fill(code);
  await page.getByRole("button", { name: "Pair this iPad", exact: true }).click();
}

/** Pair the POS on this page to a demo merchant's station with a fresh code, then sign in with a PIN. */
export async function pairAndSignIn(page: Page, pin: string, merchant: "sg" | "eu" = "sg", station?: string) {
  const stationId = station ?? (merchant === "eu" ? devLocal().eu : devLocal()).stationId;
  const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, {}, merchant === "eu" ? EU_ADMIN : SG_ADMIN);
  await page.goto(`${WEB}/pos`);
  // The first visit compiles the POS bundle in the dev server.
  await expect(page.getByRole("heading", { name: "Pair this iPad to a station" })).toBeVisible({ timeout: 180_000 });
  await expect(page.getByText("select “Pair a device”")).toBeVisible();
  await enterPairingCode(page, data.code);
  await expect(page.getByRole("button", { name: "Unpair this iPad…" })).toBeVisible();
  await keyIn(page, "PIN keys", pin);
  await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
}

/**
 * A register call as the person signed in on this POS page, with its PIN session: for what the register records as
 * theirs, such as a shift they open and may then close themselves.
 */
export async function registerAsPage<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const token = await page.evaluate(() => (JSON.parse(sessionStorage.getItem("sail.pos.session") ?? "{}") as { state?: { token?: string } }).state?.token ?? null);
  if (!token) throw new Error("no PIN session on the page");
  const res = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json()) as T;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

/** A display screen of its own, paired to the demo outlet's kitchen display station. */
export async function pairedDisplay(browser: Browser) {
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
