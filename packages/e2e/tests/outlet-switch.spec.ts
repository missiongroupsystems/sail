import type { Page, TestInfo } from "@playwright/test";
import { API, devLocal, expect, register, signInBackOffice, test, TWIN_ADMIN, WEB } from "./fixtures";

/**
 * Switching outlet with the outlet tabs (the "Outlets" row under a page's heading). The tab shows as chosen at once, the
 * page shows its quiet loading state for the new outlet at once, and the new outlet's data is asked for at once, beside
 * saving the choice rather than after it and after a server render of the whole page. Every request the browser makes
 * here gets 150 ms more (a register a region away), so a chain of steps shows in the timings. The checks are on the
 * order of events, not on wall-clock limits, so a slow runner does not fail them; the timings are printed and attached.
 *
 * It runs on a brand of its own on the Twin Group merchant, with three outlets of different sizes (six tables, two and
 * one), so the Service panel's "0 of N seated" says whose figures are showing. The brand is archived afterwards.
 */
const twin = <T>(method: string, path: string, body?: unknown) => register<T>(method, path, body, TWIN_ADMIN);
const LATENCY_MS = 150;
const NAMES = ["North", "South", "East"] as const;
type Name = (typeof NAMES)[number];
const TABLES: Record<Name, number> = { North: 6, South: 2, East: 1 };

type Group = { brandId: string; brandName: string; outlets: Record<Name, string> };
async function makeGroup(): Promise<Group> {
  const tag = String(Date.now()).slice(-6);
  const brandName = `Switch ${tag}`;
  const brandId = (await twin<{ data: { id: string } }>("POST", "/v1/brands", { name: brandName })).data.id;
  const outlets = {} as Record<Name, string>;
  for (const name of NAMES) {
    const id = (await twin<{ data: { id: string } }>("POST", "/v1/outlets", { name: `Switch ${tag} · ${name}`, brand_id: brandId })).data.id;
    const area = await twin<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: id, name: "Room" });
    for (let i = 0; i < TABLES[name]; i++) await twin("POST", "/v1/tables", { outlet_id: id, area_id: area.data.id, name: `${name[0]}${i + 1}`, x: i * 3, y: 0, w: 2, h: 2 });
    outlets[name] = id;
  }
  return { brandId, brandName, outlets };
}

/** Every request the page makes waits `LATENCY_MS` first; an outlet's requests can be held longer still. */
async function addLatency(page: Page, extra: (url: string) => number = () => 0) {
  const delayed = (url: URL) => url.href.startsWith(API) || (url.href.startsWith(WEB) && !url.pathname.startsWith("/_next/static"));
  await page.route(delayed, async (route) => {
    await new Promise((r) => setTimeout(r, LATENCY_MS + extra(route.request().url())));
    await route.continue().catch(() => undefined);
  });
}

/**
 * Starts watching the page before a click: when the tab named `target` shows as chosen (from the press, on the page's
 * own clock), whether the content area ever showed another outlet's "of N seated" while that tab was chosen, and
 * every request from then on (resource timing: start and end, on the same clock).
 */
async function watchSwitch(page: Page, target: string, staleSeated: number[]) {
  await page.evaluate(
    ({ target, staleSeated }) => {
      performance.setResourceTimingBufferSize(5000);
      performance.clearResourceTimings();
      const w = { pressedAt: null as number | null, selectedAt: null as number | null, stale: [] as string[], leftAfter: false };
      (window as unknown as { __switch: typeof w }).__switch = w;
      document.addEventListener("pointerdown", () => (w.pressedAt ??= performance.now()), { capture: true, once: true });
      const tab = () => Array.from(document.querySelectorAll('nav[aria-label="Outlets"] button')).find((b) => b.textContent?.trim() === target);
      const check = () => {
        const chosen = tab()?.getAttribute("aria-current") === "true";
        if (chosen && w.selectedAt === null) w.selectedAt = performance.now();
        if (!chosen && w.selectedAt !== null) w.leftAfter = true;
        if (chosen) {
          const text = document.querySelector("main")?.textContent ?? "";
          for (const n of staleSeated) if (text.includes(`of ${n} seated`)) w.stale.push(`of ${n} seated`);
        }
      };
      new MutationObserver(check).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    },
    { target, staleSeated },
  );
}

/**
 * Counts the page's requests in flight from now; `quiet()` waits until none has been for a moment. (The page's
 * `networkidle` is a load state, reached once, so it says nothing about requests a click sets off later.)
 */
function inFlight(page: Page) {
  let open = 0;
  let last = Date.now();
  page.on("request", () => {
    open++;
    last = Date.now();
  });
  const done = () => {
    open--;
    last = Date.now();
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return { quiet: () => expect.poll(() => open <= 0 && Date.now() - last > 500, { timeout: 30_000, intervals: [100] }).toBe(true) };
}

/**
 * The router's server renders from now: its RSC requests, less the prefetches of links on the page. A link's prefetch is
 * not a render of the page shown, and whether one falls in a switch depends on where the link sits as the new outlet's
 * answers land (Today's "Printing" link under Relays rises into view while the panels above it load, and is prefetched
 * then if it was not on the first load).
 */
function serverRenders(page: Page) {
  const urls: string[] = [];
  page.on("request", (r) => {
    if (r.headers()["rsc"] === "1" && r.headers()["next-router-prefetch"] !== "1") urls.push(r.url());
  });
  return urls;
}

type Entry = { url: string; start: number; end: number };
type Timings = { selected: number; firstData: number; lastResponse: number; prefsEnd: number | null; requests: Entry[] };
async function readSwitch(page: Page): Promise<Timings & { stale: string[]; leftAfter: boolean }> {
  return page.evaluate(() => {
    const w = (window as unknown as { __switch: { pressedAt: number; selectedAt: number; stale: string[]; leftAfter: boolean } }).__switch;
    const t0 = w.pressedAt;
    const requests = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter((e) => e.startTime >= t0 && (e.initiatorType === "fetch" || e.initiatorType === "xmlhttprequest" || e.initiatorType === "other"))
      .map((e) => ({ url: e.name, start: Math.round(e.startTime - t0), end: Math.round(e.responseEnd - t0) }))
      .sort((a, b) => a.start - b.start);
    const data = requests.filter((r) => r.url.includes("/v1/"));
    const prefs = requests.filter((r) => r.url.includes("/api/prefs"));
    return {
      selected: Math.round(w.selectedAt - t0),
      firstData: data.length ? Math.min(...data.map((r) => r.start)) : Infinity,
      lastResponse: Math.max(0, ...requests.map((r) => r.end)),
      prefsEnd: prefs.length ? Math.max(...prefs.map((r) => r.end)) : null,
      requests,
      stale: w.stale,
      leftAfter: w.leftAfter,
    };
  });
}

function report(info: TestInfo, title: string, t: Timings) {
  const path = (u: string) => {
    const url = new URL(u);
    return `${url.pathname}${url.search}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id");
  };
  const slowest = Math.max(0, ...t.requests.map((r) => r.end - r.start));
  const lines = [
    `${title} (+${LATENCY_MS} ms per request)`,
    `tab selected ${t.selected} ms · first data request ${t.firstData} ms · last response ${t.lastResponse} ms · slowest single request ${slowest} ms`,
    ...t.requests.map((r) => `  ${String(r.start).padStart(5)} ms  +${String(r.end - r.start).padStart(4)} ms  ${path(r.url)}`),
  ];
  console.log(lines.join("\n"));
  void info.attach(`${title}.txt`, { body: lines.join("\n"), contentType: "text/plain" });
}

const tab = (page: Page, name: Name) => page.getByRole("navigation", { name: "Outlets" }).getByRole("button", { name, exact: true });
const seated = (page: Page, name: Name) => page.getByText(`0 of ${TABLES[name]} seated`);
const lastScope = async () => (await twin<{ data: { last_scope: { brand_id: string | null; outlet_id: string | null } | null } }>("GET", "/v1/me")).data.last_scope;

test.describe("outlet switch", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  let g: Group;
  let before: Awaited<ReturnType<typeof lastScope>>;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    g = await makeGroup();
    before = await lastScope();
  });
  test.afterAll(async () => {
    for (const id of Object.values(g?.outlets ?? {})) await twin("PATCH", `/v1/outlets/${id}`, { archived: true }).catch(() => null);
    if (g) await twin("PATCH", `/v1/brands/${g.brandId}`, { archived: true }).catch(() => null);
    await twin("PUT", "/v1/me/scope", before ?? { brand_id: null, outlet_id: null }).catch(() => null);
  });
  // A failed test prints what the page showed, in the run's own log: the address, the scope as the browser holds it and
  // as the cookie and the register remember it, the outlet row's tabs (or none), and the page's headings.
  test.afterEach(async ({ page }, info) => {
    if (info.status === info.expectedStatus || page.isClosed()) return;
    const outletRow = page.getByRole("navigation", { name: "Outlets" });
    const shown = {
      url: page.url(),
      group: g && { brandId: g.brandId, outlets: g.outlets },
      picker: await page.getByRole("button", { name: /^Brand and outlet: / }).first().getAttribute("aria-label", { timeout: 1000 }).catch(() => null),
      scopeCookie: decodeURIComponent((await page.context().cookies(WEB)).find((c) => c.name === "sail_scope")?.value ?? ""),
      registerScope: await lastScope().catch((e) => String(e)),
      outletRows: await outletRow.count(),
      outletTabs: await outletRow.getByRole("button").evaluateAll((bs) => bs.map((b) => `${b.textContent?.trim()}${b.getAttribute("aria-current") === "true" ? " (current)" : ""}`)),
      headings: await page.getByRole("heading").allTextContents(),
    };
    console.log(`What the page showed when "${info.title}" failed:\n${JSON.stringify(shown, null, 1)}`);
    await info.attach("page-when-failed.json", { body: JSON.stringify(shown, null, 1), contentType: "application/json" });
  });

  /** Signed in on Today with North in scope, its figures shown and its requests done. */
  async function openOnNorth(page: Page, path = "/today") {
    await twin("PUT", "/v1/me/scope", { brand_id: g.brandId, outlet_id: g.outlets.North });
    await signInBackOffice(page, TWIN_ADMIN, devLocal().admin_password, path);
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true", { timeout: 60_000 });
  }

  test("Today: the tab is chosen and the new outlet's data asked for at once, beside saving the choice, with no server render and no request twice", async ({ page }, info) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    await addLatency(page);

    const net = inFlight(page);
    const renders = serverRenders(page);
    await watchSwitch(page, "South", [TABLES.North]);
    await tab(page, "South").click();
    await expect(seated(page, "South")).toBeVisible();
    await net.quiet();
    const t = await readSwitch(page);
    report(info, "Today, North to South", t);

    const southData = t.requests.filter((r) => r.url.includes(g.outlets.South));
    expect(southData.length, "the new outlet's data is asked for").toBeGreaterThan(0);
    // Chosen within a frame of the press: before any answer to anything the press set off.
    expect(t.selected).toBeLessThan(Math.min(...t.requests.map((r) => r.end)));
    // The data does not wait for the choice to be saved.
    expect(t.prefsEnd, "the choice is saved").not.toBeNull();
    expect(Math.min(...southData.map((r) => r.start))).toBeLessThan(t.prefsEnd!);
    // No server render of the route to change outlet: the page already has what it needs.
    expect(renders).toEqual([]);
    // Each resource once.
    const urls = t.requests.filter((r) => r.url.includes("/v1/")).map((r) => r.url);
    expect(urls.filter((u, i) => urls.indexOf(u) !== i)).toEqual([]);
    // Never the previous outlet's figures under the new outlet's tab.
    expect(t.stale).toEqual([]);
    // One stage, not three: the last answer comes within a request or two of the press, not after a chain of them.
    const slowest = Math.max(...t.requests.map((r) => r.end - r.start));
    expect(t.lastResponse).toBeLessThan(slowest + 2 * LATENCY_MS);

    // The choice is remembered: the register has it, and a reload opens on it.
    await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.South);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
    await expect(seated(page, "South")).toBeVisible();
  });

  test("rapid switching ends on the last outlet chosen, with its data, and saves that one", async ({ page }) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    // South's answers, and the first save, come back last: after East's.
    let saves = 0;
    await addLatency(page, (url) => (url.includes(g.outlets.South) ? 900 : url.endsWith("/api/prefs") && saves++ === 0 ? 900 : 0));

    const net = inFlight(page);
    await watchSwitch(page, "East", [TABLES.North, TABLES.South]);
    await tab(page, "South").click();
    await tab(page, "East").click();
    await expect(tab(page, "East")).toHaveAttribute("aria-current", "true");
    await expect(seated(page, "East")).toBeVisible();
    // South's late answers and the save after the first have all come back.
    await net.quiet();
    const w = await readSwitch(page);
    expect(w.leftAfter, "East stays chosen once chosen").toBe(false);
    expect(w.stale, "no other outlet's figures under East").toEqual([]);
    await expect(tab(page, "East")).toHaveAttribute("aria-current", "true");
    await expect(seated(page, "East")).toBeVisible();
    await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.East);

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    await expect(tab(page, "East")).toHaveAttribute("aria-current", "true");
  });

  test("a choice that is not saved goes back, with the register's answer", async ({ page, watch }) => {
    test.setTimeout(240_000);
    watch.allow({ status: 503, url: /\/api\/prefs$/, why: "the save is refused on purpose" });
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    let refused = false;
    await page.route("**/api/prefs", async (route) => {
      if (refused) return route.continue();
      refused = true;
      await new Promise((r) => setTimeout(r, LATENCY_MS));
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in", remedy: "Try again." } });
    });
    await tab(page, "South").click();
    await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("Your brand and outlet choice was not saved for your next sign-in")).toBeVisible();
    await expect(seated(page, "North")).toBeVisible();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true");

    // A page that holds its outlet itself (Stations) puts it back too.
    await page.goto(`${WEB}/settings/stations`);
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true", { timeout: 60_000 });
    refused = false;
    await page.route("**/api/prefs", async (route) => {
      if (refused) return route.continue();
      refused = true;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in", remedy: "Try again." } });
    });
    await tab(page, "East").click();
    await expect(page.getByText("Your brand and outlet choice was not saved for your next sign-in")).toBeVisible();
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("button", { name: /^Brand and outlet: / })).toHaveAccessibleName(/· North$/);
  });

  test("the other pages with outlet tabs switch the same way", async ({ page }, info) => {
    test.setTimeout(300_000);
    await openOnNorth(page);
    for (const [path, from, to] of [["/floor", "North", "South"], ["/orders", "South", "East"], ["/printing/printers", "East", "North"], ["/reports/z-report", "North", "South"], ["/reports/sales", "South", "East"], ["/settings/stations", "East", "North"]] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.goto(`${WEB}${path}`);
      await expect(tab(page, from)).toHaveAttribute("aria-current", "true", { timeout: 60_000 });
      await page.waitForLoadState("networkidle");
      await addLatency(page);
      const net = inFlight(page);
      const renders = serverRenders(page);
      await watchSwitch(page, to, []);
      await tab(page, to).click();
      await expect(tab(page, to)).toHaveAttribute("aria-current", "true");
      await net.quiet();
      const t = await readSwitch(page);
      report(info, `${path}, ${from} to ${to}`, t);
      const data = t.requests.filter((r) => r.url.includes(g.outlets[to]));
      expect(data.length, `${path} asks for ${to}'s data`).toBeGreaterThan(0);
      expect(t.selected).toBeLessThan(Math.min(...t.requests.map((r) => r.end)));
      expect(Math.min(...data.map((r) => r.start))).toBeLessThan(t.prefsEnd ?? Infinity);
      expect(renders, `${path} is not rendered again on the server`).toEqual([]);
      const urls = t.requests.filter((r) => r.url.includes("/v1/")).map((r) => r.url);
      expect(urls.filter((u, i) => urls.indexOf(u) !== i), `${path} asks for nothing twice`).toEqual([]);
      await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets[to]);
    }
  });

  test("the scope picker switches outlet the same way", async ({ page }, info) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    await addLatency(page);
    await page.getByRole("button", { name: /^Brand and outlet: / }).click();
    await page.getByRole("dialog", { name: "Choose brand and outlet" }).getByRole("button", { name: /Outlet/ }).click();
    const net = inFlight(page);
    const renders = serverRenders(page);
    await watchSwitch(page, "South", [TABLES.North]);
    await page.getByRole("option", { name: `${g.brandName} · South`, exact: true }).click();
    await expect(seated(page, "South")).toBeVisible();
    await net.quiet();
    const t = await readSwitch(page);
    report(info, "Today, scope picker, North to South", t);
    const southData = t.requests.filter((r) => r.url.includes(g.outlets.South));
    expect(southData.length).toBeGreaterThan(0);
    expect(t.selected).toBeLessThan(Math.min(...t.requests.map((r) => r.end)));
    expect(Math.min(...southData.map((r) => r.start))).toBeLessThan(t.prefsEnd ?? Infinity);
    expect(renders).toEqual([]);
    expect(t.stale).toEqual([]);
    await expect(page.getByRole("button", { name: /^Brand and outlet: / })).toHaveAccessibleName(new RegExp(`${g.brandName} · South$`));
    await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.South);
  });

  test("a link to another brand's outlet still takes the page there", async ({ page }) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    const { twin: t } = devLocal();
    // Another brand's outlet: the page is rendered again on the server, for that brand's outlets.
    await page.goto(`${WEB}/orders?outlet=${t.outletId}`);
    await expect(page.getByRole("button", { name: /^Brand and outlet: / }).first()).toHaveAccessibleName(/Harbour Noodles/);
    await expect.poll(async () => (await lastScope())?.outlet_id).toBe(t.outletId);
  });

  /**
   * Every server render of a route (the router's RSC requests) is rendered at once, from the cookie as it is then, and
   * its answer is held `ms` before it reaches the page: a slow render that lands after whatever the page did meanwhile.
   */
  async function holdRenders(page: Page, ms: number) {
    await page.route(
      (url) => url.href.startsWith(WEB),
      async (route) => {
        if (route.request().headers()["rsc"] !== "1") return route.continue().catch(() => undefined);
        const answer = await route.fetch().catch(() => null);
        if (!answer) return route.abort().catch(() => undefined);
        await new Promise((r) => setTimeout(r, ms));
        await route.fulfill({ response: answer }).catch(() => undefined);
      },
    );
  }
  /** The choice's save (POST /api/prefs) is held `ms` longer, so whatever follows it starts before the cookie is set. */
  async function holdSaves(page: Page, ms: number) {
    await page.route("**/api/prefs", async (route) => {
      await new Promise((r) => setTimeout(r, ms));
      await route.continue().catch(() => undefined);
    });
  }
  const picker = (page: Page) => page.getByRole("button", { name: /^Brand and outlet: / }).first();
  const closePicker = async (page: Page) => {
    // A press outside the picker closes it, as a person would.
    await page.mouse.click(1200, 30);
    await expect(page.getByRole("dialog", { name: "Choose brand and outlet" })).toHaveCount(0);
  };
  /** Signed in already: North chosen again (the browser's memory and the register's) and Today opened afresh. */
  async function reopenOnNorth(page: Page) {
    expect((await page.request.post(`${WEB}/api/prefs`, { data: { scope: { brandId: g.brandId, outletId: g.outlets.North } } })).ok()).toBe(true);
    await page.goto(`${WEB}/today`);
    await expect(tab(page, "North")).toHaveAttribute("aria-current", "true", { timeout: 60_000 });
  }
  const rail = (page: Page, name: string) => page.getByRole("complementary").getByRole("link", { name, exact: true });
  /**
   * Settings by the rail, then its Stations tab. The rail's Settings goes to Outlets, the first section, so the tab is
   * pressed once that page is shown: until then the page on screen is the previous one, and Today's setup checklist has a
   * "Stations" link of its own.
   */
  async function railToStations(page: Page) {
    await rail(page, "Settings").click();
    await expect(page).toHaveURL(`${WEB}/settings/outlets`);
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Stations", exact: true }).click();
  }

  /** One person who works only at North and one only at South: the Team list says whose outlet it is showing. */
  async function northAndSouthStaff() {
    const tag = String(Date.now()).slice(-6);
    const make = async (name: Name) => (await twin<{ data: { id: string; name: string } }>("POST", "/v1/staff", { name: `Only ${name} ${tag}`, role: "server", outlet_ids: [g.outlets[name]] })).data;
    return { North: await make("North"), South: await make("South") };
  }
  const listsOnly = async (page: Page, staff: Awaited<ReturnType<typeof northAndSouthStaff>>, name: "North" | "South") => {
    const other = name === "North" ? "South" : "North";
    await expect(page.getByRole("main").getByText(staff[name].name)).toBeVisible();
    await expect(page.getByRole("main").getByText(staff[other].name)).toHaveCount(0);
  };

  test("Back to a page shown for the previous outlet shows it for the outlet now chosen", async ({ page }) => {
    test.setTimeout(300_000);
    const staff = await northAndSouthStaff();
    await openOnNorth(page);
    for (const [path, link] of [["/team", "Team"], ["/settings/stations", null], ["/floor", "Floor & QR"]] as const) {
      await reopenOnNorth(page);
      // Client navigation to the page (the router keeps it for Back), shown for North.
      if (link) await rail(page, link).click();
      else await railToStations(page);
      await expect(page).toHaveURL(`${WEB}${path}`);
      if (path === "/team") await listsOnly(page, staff, "North");
      else await expect(tab(page, "North")).toHaveAttribute("aria-current", "true");
      if (path === "/floor") await expect(page.getByRole("button", { name: /^N1, / })).toBeVisible();
      // To Today, choose South there, and Back.
      await rail(page, "Today").click();
      await expect(page).toHaveURL(`${WEB}/today`);
      await tab(page, "South").click();
      await expect(seated(page, "South")).toBeVisible();
      await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.South);
      await page.goBack();
      await expect(page).toHaveURL(`${WEB}${path}`);
      await expect(picker(page)).toHaveAccessibleName(/· South$/);
      if (path === "/team") await listsOnly(page, staff, "South");
      else await expect(tab(page, "South"), `${path} follows the outlet chosen`).toHaveAttribute("aria-current", "true");
      if (path === "/floor") {
        await expect(page.getByRole("button", { name: /^S1, / })).toBeVisible();
        await expect(page.getByRole("button", { name: /^N1, / })).toHaveCount(0);
      }
    }
  });

  test("a page opened before the choice is saved is shown for the outlet chosen", async ({ page }) => {
    test.setTimeout(300_000);
    const staff = await northAndSouthStaff();
    await openOnNorth(page);
    for (const [path, link] of [["/team", "Team"], ["/settings/stations", null], ["/floor", "Floor & QR"]] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await reopenOnNorth(page);
      await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
      // The save lands well after the next page is rendered on the server, from the cookie that still says North.
      await holdSaves(page, 2500);
      await tab(page, "South").click();
      if (link) await rail(page, link).click();
      else await railToStations(page);
      await expect(page).toHaveURL(`${WEB}${path}`);
      await expect(picker(page)).toHaveAccessibleName(/· South$/);
      if (path === "/team") await listsOnly(page, staff, "South");
      else await expect(tab(page, "South"), `${path} is shown for the outlet chosen`).toHaveAttribute("aria-current", "true");
      if (path === "/floor") {
        await expect(page.getByRole("button", { name: /^S1, / })).toBeVisible();
        await expect(page.getByRole("button", { name: /^N1, / })).toHaveCount(0);
      }
      await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.South);
      // And it stays so once the save has landed.
      await page.waitForTimeout(1000);
      if (path === "/team") await listsOnly(page, staff, "South");
      else await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
    }
  });

  test("a server render that lands after a newer choice does not put the older one back", async ({ page }) => {
    test.setTimeout(240_000);
    const { twin: t } = devLocal();
    await twin("PUT", "/v1/me/scope", { brand_id: t.brandId, outlet_id: t.outletId });
    await signInBackOffice(page, TWIN_ADMIN, devLocal().admin_password, "/today");
    await expect(picker(page)).toHaveAccessibleName(/Harbour Noodles/, { timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    // Another brand is rendered again on the server once saved; that render is slow.
    await holdRenders(page, 2500);
    const render = page.waitForResponse((r) => r.request().headers()["rsc"] === "1", { timeout: 60_000 });
    const rendering = page.waitForRequest((r) => r.headers()["rsc"] === "1", { timeout: 60_000 });
    await picker(page).click();
    const dialog = page.getByRole("dialog", { name: "Choose brand and outlet" });
    await dialog.getByRole("button", { name: /Brand/ }).click();
    await page.getByRole("option", { name: g.brandName, exact: true }).click();
    // The brand is saved and its render has started. Within that render, an outlet of the new brand: no render of its
    // own, saved at once, so nothing is being saved when the render lands.
    await rendering;
    await dialog.getByRole("button", { name: /Outlet/ }).click();
    await page.getByRole("option", { name: `${g.brandName} · South`, exact: true }).click();
    await closePicker(page);
    await expect(picker(page)).toHaveAccessibleName(new RegExp(`${g.brandName} · South$`));
    await expect.poll(async () => (await lastScope())?.outlet_id).toBe(g.outlets.South);
    await render;
    await page.waitForTimeout(1000);
    // The last click wins: on screen, in the cookie and on the register.
    await expect(picker(page)).toHaveAccessibleName(new RegExp(`${g.brandName} · South$`));
    await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
    await expect(seated(page, "South")).toBeVisible();
    expect((await lastScope())?.outlet_id).toBe(g.outlets.South);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
  });

  test("while another brand's outlets load, the previous brand's outlet tabs are not offered", async ({ page }) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    await holdRenders(page, 3000);
    const render = page.waitForResponse((r) => r.request().headers()["rsc"] === "1", { timeout: 60_000 });
    await picker(page).click();
    await page.getByRole("dialog", { name: "Choose brand and outlet" }).getByRole("button", { name: /Brand/ }).click();
    await page.getByRole("option", { name: "Harbour Noodles", exact: true }).click();
    await closePicker(page);
    await expect(picker(page)).toHaveAccessibleName(/Harbour Noodles/);
    // While the new brand's render is still on its way: North, South and East are the previous brand's, so they are not
    // offered (choosing one would pair it with the new brand), and their figures are not shown under the new brand.
    let landed = false;
    void render.then(() => (landed = true));
    await page.waitForTimeout(300);
    // (Under another brand a tab would carry its full name, brand and all.)
    const offered = page.getByRole("navigation", { name: "Outlets" }).getByRole("button");
    for (const name of NAMES) expect(await offered.filter({ hasText: new RegExp(`${name}$`) }).count(), `${name} is not offered`).toBe(0);
    expect(await seated(page, "North").count(), "North's figures are not shown").toBe(0);
    expect(landed, "the checks ran before the render landed").toBe(false);
    await render;
    await expect(picker(page)).toHaveAccessibleName(/Harbour Noodles/);
    await expect(page.getByText("Your brand and outlet choice was not saved")).toHaveCount(0);
    await expect.poll(async () => (await lastScope())?.brand_id).toBe(devLocal().twin.brandId);
  });

  test("Today's business day line shows the loading state while the new outlet's day loads, not the previous outlet's", async ({ page }) => {
    test.setTimeout(240_000);
    await openOnNorth(page);
    await expect(seated(page, "North")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/^Business day /)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await addLatency(page, (url) => (url.includes(`/outlets/${g.outlets.South}/floor`) ? 3000 : 0));
    await tab(page, "South").click();
    await expect(tab(page, "South")).toHaveAttribute("aria-current", "true");
    await page.waitForTimeout(300);
    expect(await page.getByText(/^Business day /).count(), "North's business day is not shown under South").toBe(0);
    expect(await seated(page, "South").count(), "South's floor is still loading").toBe(0);
    await expect(seated(page, "South")).toBeVisible();
    await expect(page.getByText(/^Business day /)).toBeVisible();
  });

  test("a write started right after a switch goes to the outlet now chosen", async ({ page }) => {
    test.setTimeout(240_000);
    await openOnNorth(page, "/floor");
    await page.waitForLoadState("networkidle");
    // The save of the choice is slow: the write does not wait for it, and still names the new outlet.
    await holdSaves(page, 2500);
    await tab(page, "East").click();
    await page.getByRole("button", { name: "Add area", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("Patio");
    const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/v1/areas"));
    await page.getByRole("dialog").getByRole("button", { name: "Add area", exact: true }).click();
    const body = (await posted).postDataJSON() as { outlet_id: string };
    expect(body.outlet_id).toBe(g.outlets.East);
    await expect.poll(async () => (await twin<{ data: { name: string }[] }>("GET", `/v1/areas?outlet_id=${g.outlets.East}`)).data.map((a) => a.name)).toContain("Patio");
    expect((await twin<{ data: { name: string }[] }>("GET", `/v1/areas?outlet_id=${g.outlets.North}`)).data.map((a) => a.name)).not.toContain("Patio");
  });
});
