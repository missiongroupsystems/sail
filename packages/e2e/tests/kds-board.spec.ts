import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, keyIn, register, settleOrder, test, WEB } from "./fixtures";

/**
 * The kitchen display as a cook sees it, in Chromium and in WebKit (the iPad's engine): a board of more than one
 * screen of tickets starts at its left edge and pages back to it; a short register outage does not cost the screen its
 * pairing; the bar's Recall never offers a ticket recall would refuse; and the bar grows with the cards on a wall
 * screen. User test T9.
 */

const { outletId, brandId } = devLocal();

async function displayStation(): Promise<{ id: string; name: string }> {
  const stations = await register<{ data: { id: string; kind: string; name: string; outlet_id: string; archived?: boolean }[] }>("GET", `/v1/outlets/${outletId}/stations`);
  const display = stations.data.find((s) => s.kind === "display" && !s.archived);
  if (!display) throw new Error("The demo outlet has no kitchen display station");
  return display;
}

/** Pair `page` as the outlet's kitchen display, on its keys. */
async function pair(page: Page): Promise<{ id: string; name: string }> {
  const display = await displayStation();
  const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display.id}/pairing-code`, {});
  await page.goto(`${WEB}/kds`);
  await expect(page.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
  await keyIn(page, "PIN keys", data.code);
  await page.getByRole("button", { name: "Pair this screen", exact: true }).click();
  await expect(page.getByRole("region", { name: "Tickets" })).toBeVisible();
  return display;
}

/** Takeaway orders of this test's own, each sent to the kitchen with two lines: one ticket each. */
async function sendTickets(n: number): Promise<{ orderId: string; orderNo: string; lineIds: string[] }[]> {
  const products = new Map((await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=500")).data.map((p) => [p.name, p.id]));
  const dishes = ["Mee Goreng", "Char Kway Teow"].map((name) => products.get(name)!);
  const sent: { orderId: string; orderNo: string; lineIds: string[] }[] = [];
  for (let i = 0; i < n; i++) {
    const order = await register<{ data: { id: string; order_no: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
    const lineIds = dishes.map(() => crypto.randomUUID());
    await register("POST", `/v1/orders/${order.data.id}/lines`, { lines: dishes.map((product_id, k) => ({ line_id: lineIds[k], product_id, quantity: 1 })) });
    await register("POST", `/v1/orders/${order.data.id}/fire`, {});
    sent.push({ orderId: order.data.id, orderNo: order.data.order_no, lineIds });
  }
  return sent;
}

const scroller = (page: Page) => page.getByRole("region", { name: "Tickets" }).locator(".overflow-x-auto");
const scrollLeft = (board: Locator) => board.evaluate((el) => Math.round(el.scrollLeft));
/** Where the board settles once smooth scrolling and any snapping are over. */
async function settled(board: Locator): Promise<number> {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const now = await scrollLeft(board);
    if (now === last) return now;
    last = now;
    await board.page().waitForTimeout(150);
  }
  return last;
}
const before = (page: Page) => page.locator("header").getByRole("button", { name: /^\d+ older$/ });
const more = (page: Page) => page.locator("header").getByRole("button", { name: /^\d+ newer$/ });

for (const viewport of [{ width: 1180, height: 820 }, { width: 1920, height: 1080 }]) {
  test.describe(`a board of more than one screen at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("starts at its left edge with nothing before it, and paging or a swipe back returns there (T9-1)", async ({ page }) => {
      test.setTimeout(600_000);
      // Enough for two screens of tickets on a wall screen too.
      const sent = await sendTickets(viewport.width > 1600 ? 30 : 16);
      try {
        await pair(page);
        const tickets = page.getByRole("region", { name: "Tickets" });
        await expect(tickets.getByRole("button", { name: new RegExp(`^Bump ${sent.at(-1)!.orderNo},`) })).toBeAttached();
        const board = scroller(page);
        await expect(more(page)).toBeVisible();

        await test.step("the board sits at 0, the oldest column whole, and says nothing is before it", async () => {
          expect(await settled(board), "scrollLeft once the board overflows").toBe(0);
          const edge = (await board.boundingBox())!.x;
          const first = (await tickets.locator("[data-ticket]").first().boundingBox())!.x;
          expect(first, "the first card's left edge is inside the board").toBeGreaterThanOrEqual(edge - 0.5);
          await expect(before(page)).toHaveCount(0);
        });

        await test.step("a page across and a page back end at 0 again, and the count clears", async () => {
          await more(page).click();
          await expect(before(page)).toBeVisible();
          expect(await settled(board)).toBeGreaterThan(0);
          await before(page).click();
          await expect(before(page)).toHaveCount(0);
          await expect.poll(() => scrollLeft(board)).toBe(0);
        });

        await test.step("a swipe across and back does the same", async () => {
          const box = (await board.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(600, 0);
          await expect(before(page)).toBeVisible();
          await page.mouse.wheel(-2000, 0);
          await expect(before(page)).toHaveCount(0);
          // When the swipe back interrupts the swipe across, WebKit rests briefly
          // a few px short before its final snap to 0, so wait for 0 itself.
          await expect.poll(() => scrollLeft(board)).toBe(0);
        });

        if (viewport.width > 1600) {
          await test.step("on a wall screen the bar's type grows with the cards' (T9 look 8)", async () => {
            const size = (l: Locator) => l.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
            const bar = page.locator("header");
            expect(await size(bar.getByRole("heading", { level: 1 }))).toBeGreaterThanOrEqual(22);
            expect(await size(bar.getByRole("button", { name: "Bumped", exact: true }))).toBeGreaterThanOrEqual(18);
            expect(await size(bar.getByRole("button", { name: /^Recall/ }))).toBeGreaterThanOrEqual(18);
          });
        }
      } finally {
        for (const s of sent) await settleOrder(s.orderId);
      }
    });
  });
}

test.describe("the display at 1180×820", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("a short register outage keeps the pairing, retries by itself and offers Try again; a refusal offers Try again, and pairing again quietly with a second tap to confirm (T9-2)", async ({ page, watch }) => {
    test.setTimeout(300_000);
    const display = await pair(page);
    const merchant = /\/v1\/merchant(\?|$)/;
    watch.allow({ status: 503, url: merchant, why: "the register is down on purpose" });
    watch.allow({ status: 403, url: merchant, why: "the register refuses the screen on purpose" });
    watch.allow({ status: 401, url: merchant, why: "the pairing is gone on purpose" });
    let reads = 0;
    const down = async (status: number, body: Record<string, string>) => {
      reads = 0;
      await page.route(merchant, (route) => {
        if (route.request().method() !== "GET") return route.continue();
        reads++;
        return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      });
    };
    const up = () => page.unroute(merchant);
    const tickets = page.getByRole("region", { name: "Tickets" });
    const repair = page.getByRole("button", { name: "Pair again" });

    await test.step("the register is down as the screen starts: it says so quietly, names its station, and keeps trying", async () => {
      await down(503, { code: "unavailable", message: "The register is restarting", remedy: "Try again in a moment." });
      await page.reload();
      await expect(page.getByRole("heading", { name: "No connection" })).toBeVisible();
      await expect(page.getByText(display.name, { exact: true })).toBeVisible();
      await expect(page.getByText("Tickets come back by themselves.", { exact: true })).toBeVisible();
      // The register's own words are never shown to the cook.
      await expect(page.getByText("The register is restarting")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(repair).toHaveCount(0);
      // Two more reads by itself within a few seconds (1 s, then 2 s).
      await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
    });

    await test.step("the register answers again: the board comes back with no one at the screen", async () => {
      await up();
      await expect(tickets).toBeVisible({ timeout: 20_000 });
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sail.kds.station") ?? "{}").state?.token)).toBeTruthy();
    });

    await test.step("Try again reads at once, without waiting for the next try", async () => {
      await down(503, { code: "unavailable", message: "The register is restarting" });
      await page.reload();
      await expect(page.getByRole("heading", { name: "No connection" })).toBeVisible();
      // After the third failed read the next one is 4 s away.
      await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      await up();
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(tickets).toBeVisible({ timeout: 2_500 });
    });

    await test.step("Try again looks busy only after a press, not during the screen's own reads", async () => {
      let waiting = 0;
      await page.route(merchant, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        waiting++;
        await new Promise((r) => setTimeout(r, 1500));
        waiting--;
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable", message: "The register is restarting" }) });
      });
      await page.reload();
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      // A read the screen made by itself is on the wire: the screen stays as it is, and so does the button.
      await expect.poll(() => waiting, { timeout: 10_000 }).toBe(1);
      expect(await page.getByRole("heading", { name: "No connection" }).isVisible(), "the outage stays on screen").toBe(true);
      expect(await retry.isVisible() && (await retry.getAttribute("data-pending")) === null, "Try again is not busy").toBe(true);
      expect(waiting, "still during the screen's own read").toBe(1);
      await expect.poll(() => waiting, { timeout: 10_000 }).toBe(0);
      await retry.click();
      await expect(retry).toHaveAttribute("data-pending");
      await expect(retry).not.toHaveAttribute("data-pending", { timeout: 5_000 });
      await up();
    });

    await test.step("a refusal that says nothing of the pairing: a neutral heading, Try again the one button, Pair again quiet and apart, never the register's words", async () => {
      await down(403, { code: "forbidden", message: "This station may not read the merchant", remedy: "Ask an Admin to check the station." });
      await page.reload();
      await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "This screen needs pairing again" })).toHaveCount(0);
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      await expect(repair).toBeVisible();
      // Try again comes first, in reading order.
      expect(await page.getByRole("region", { name: "Something went wrong" }).getByRole("button").allInnerTexts()).toEqual(["Try again", "Pair again"]);
      // Try again is the primary button; Pair again is a quiet text action below it, well clear of it.
      const [retryBox, repairBox] = [await retry.boundingBox(), await repair.boundingBox()];
      expect(repairBox!.y - (retryBox!.y + retryBox!.height), "Pair again sits well below Try again").toBeGreaterThanOrEqual(40);
      expect(await retry.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await repair.evaluate((el) => getComputedStyle(el).backgroundColor));
      await expect(page.getByText("This station may not read the merchant")).toHaveCount(0);
      await page.waitForTimeout(3000);
      expect(reads, "a refusal is not retried by itself").toBe(1);
      // One tap on Pair again only asks: the screen stays paired until the second tap, and Cancel takes the question back.
      await repair.click();
      const ask = page.getByRole("group", { name: "Pair this screen again" });
      await expect(ask).toBeVisible();
      expect(await retry.boundingBox(), "asking moves nothing").toEqual(retryBox);
      await expect(ask.getByText(`This screen stops showing ${display.name} until it is paired again`)).toBeVisible();
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sail.kds.station") ?? "{}").state?.token)).toBeTruthy();
      await ask.getByRole("button", { name: "Cancel" }).click();
      await expect(ask).toHaveCount(0);
      await expect(repair).toBeVisible();
      await up();
      await retry.click();
      await expect(tickets).toBeVisible();
    });

    await test.step("Pair again, then Unpair this screen: the second tap unpairs it and the pairing screen shows", async () => {
      await down(403, { code: "forbidden", message: "This station may not read the merchant" });
      await page.reload();
      await repair.click();
      await page.getByRole("group", { name: "Pair this screen again" }).getByRole("button", { name: "Unpair this screen" }).click();
      await expect(page.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible();
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sail.kds.station") ?? "{}").state?.token ?? null)).toBeNull();
      await up();
      await pair(page);
    });

    await test.step("a 401 means the pairing is gone: the screen goes back to pairing by itself", async () => {
      await down(401, { code: "unauthenticated", message: "The station token is no longer valid" });
      await page.reload();
      await expect(page.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible();
      await up();
    });
  });

  test("the Bumped list runs latest first, so its page buttons say newer to the left and older to the right", async ({ page }) => {
    test.setTimeout(600_000);
    const sent = await sendTickets(16);
    try {
      // Bumped in the order sent: the last one sent is the latest bumped, first in the list.
      for (const s of sent) {
        const { data } = await register<{ data: { id: string }[] }>("GET", `/v1/outlets/${outletId}/kitchen-tickets?order_id=${s.orderId}`);
        for (const t of data) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
      }
      await pair(page);
      await page.locator("header").getByRole("button", { name: "Bumped", exact: true }).click();
      const tickets = page.getByRole("region", { name: "Tickets" });
      const latest = tickets.getByRole("button", { name: new RegExp(`^Recall ${sent.at(-1)!.orderNo},`) });
      await expect(latest).toBeVisible();
      const board = scroller(page);
      // The latest bump is the first card, at the left edge; what lies past the right edge is older.
      expect((await latest.boundingBox())!.x).toBeLessThan((await tickets.locator("[data-ticket]").nth(1).boundingBox())!.x + 1);
      const older = page.locator("header").getByRole("button", { name: /^\d+ older$/ });
      const newer = page.locator("header").getByRole("button", { name: /^\d+ newer$/ });
      await expect(older).toBeVisible();
      await expect(newer).toHaveCount(0);
      // Page across to the older bumps: what is now past the left edge is newer, the latest among it.
      await older.click();
      await expect(newer).toBeVisible();
      expect(await settled(board)).toBeGreaterThan(0);
      await expect.poll(async () => (await latest.boundingBox())!.x < (await board.boundingBox())!.x).toBe(true);
      await newer.click();
      await expect(newer).toHaveCount(0);
      await expect.poll(() => scrollLeft(board)).toBe(0);
    } finally {
      for (const s of sent) await settleOrder(s.orderId);
    }
  });

  test("the bar's Recall passes over a bumped ticket with nothing left to make (T9-3)", async ({ page }) => {
    test.setTimeout(300_000);
    const [first, second] = await sendTickets(2);
    try {
      await pair(page);
      const tickets = page.getByRole("region", { name: "Tickets" });
      const card = (n: number) => tickets.getByRole("button", { name: new RegExp(`^Bump ${[first, second][n - 1]!.orderNo},`) });
      await card(1).click();
      await expect(card(1)).toHaveCount(0);
      await card(2).click();
      await expect(card(2)).toHaveCount(0);
      const recall = page.locator("header").getByRole("button", { name: /^Recall/ });
      await expect(recall).toHaveAccessibleName(`Recall ${second!.orderNo}`);
      // Every line of the later ticket voided on the POS: nothing left on it to make.
      for (const l of second!.lineIds) await register("POST", `/v1/orders/${second!.orderId}/lines/${l}/void`, { reason_text: "Kitchen error" });
      await expect(recall).toHaveAccessibleName(`Recall ${first!.orderNo}`);
      await expect(recall).toBeEnabled();
      await recall.click();
      await expect(card(1)).toBeVisible();
      await expect(card(1)).toContainText("Recalled");
      await expect(tickets.getByRole("alert")).toHaveCount(0);
      await card(1).click();
      await expect(card(1)).toHaveCount(0);
    } finally {
      for (const s of [first!, second!]) await settleOrder(s.orderId);
    }
  });

  test("a wrong pairing code is said in the product's inline error (T9 look 14)", async ({ page, watch }) => {
    watch.allow({ status: 401, url: /\/v1\/stations\/pair$/, why: "a wrong code on purpose" });
    await page.goto(`${WEB}/kds`);
    await expect(page.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
    const live = (await register<{ data: { code: string } }>("POST", `/v1/stations/${(await displayStation()).id}/pairing-code`, {})).data.code;
    await keyIn(page, "PIN keys", ["135790", "246801"].find((c) => c !== live)!);
    await page.getByRole("button", { name: "Pair this screen", exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: "Wrong code." });
    await expect(alert).toBeVisible();
    // The tinted box with its warning sign, not bare red text.
    await expect(alert.locator("svg")).toHaveCount(1);
    expect(await alert.locator("> div").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  });
});

/** Every answer the pairing call can give a device, as the screen words it: the register's, and the client's own. */
const pairingErrors: { name: string; says: string; answer: (route: import("@playwright/test").Route) => Promise<void> }[] = [
  ...[
    { code: "unauthenticated", message: "Wrong code", remedy: "Check the 6 digits shown in the back office." },
    { code: "unauthenticated", message: "This code has expired or was replaced", remedy: "Get a new one in the back office: Settings › Stations." },
    { code: "validation", message: "This code is for a kitchen display station", remedy: "Open /kds on the screen and enter the code there." },
    { code: "validation", message: "This code is for a POS station", remedy: "Use a code from a kitchen display station, or open /pos on the iPad." },
  ].map((body) => ({ name: body.message, says: `${body.message}. ${body.remedy}`, answer: (route: import("@playwright/test").Route) => route.fulfill({ status: body.code === "validation" ? 400 : 401, contentType: "application/json", body: JSON.stringify(body) }) })),
  { name: "a 5xx with no body", says: "Something went wrong (status 503). Try again.", answer: (route) => route.fulfill({ status: 503, body: "" }) },
  { name: "no reply (the client's network error)", says: "Can't connect. Check the network.", answer: (route) => route.abort("connectionrefused") },
];

test.describe("the pairing error at the narrowest supported sizes", () => {
  for (const at of [
    { device: "screen", path: "/kds", width: 1180, height: 820 },
    { device: "iPad", path: "/pos", width: 1024, height: 768 },
  ]) {
    test(`on the ${at.device === "screen" ? "kitchen display" : "POS"} at ${at.width}×${at.height}: a live region is there before any error, and no message moves the field (T9 look 14)`, async ({ page, watch }) => {
      await page.setViewportSize({ width: at.width, height: at.height });
      const pairUrl = /\/v1\/stations\/pair$/;
      watch.allow({ status: 401, url: pairUrl, why: "pairing errors on purpose" });
      watch.allow({ status: 400, url: pairUrl, why: "pairing errors on purpose" });
      watch.allow({ status: 503, url: pairUrl, why: "pairing errors on purpose" });
      watch.allowConsole(/ERR_CONNECTION_REFUSED/);
      await page.goto(`${WEB}${at.path}`);
      const heading = page.getByRole("heading", { name: `Pair this ${at.device} to a station` });
      await expect(heading).toBeVisible({ timeout: 180_000 });
      const button = page.getByRole("button", { name: `Pair this ${at.device}`, exact: true });
      const name = page.getByRole("textbox", { name: `Name for this ${at.device}` });
      const live = page.locator("main").getByRole("alert");
      // The live region is in the page, empty, before anything goes wrong.
      await expect(live).toHaveCount(1);
      await expect(live).toHaveText("");
      if (at.device === "screen") await keyIn(page, "PIN keys", "135790");
      else await page.getByRole("textbox", { name: "Pairing code" }).fill("135790");
      const where = async () => ({ heading: await heading.boundingBox(), name: await name.boundingBox(), button: await button.boundingBox() });
      const before = await where();
      for (const e of pairingErrors) {
        await page.unroute(pairUrl);
        await page.route(pairUrl, (route) => e.answer(route));
        await button.click();
        await expect(live, e.name).toHaveText(e.says);
        // The tinted box with its warning sign, inside the region that was already there.
        await expect(live.locator("svg")).toHaveCount(1);
        expect(await live.locator("> div").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        const box = await live.locator("> div").boundingBox();
        const region = await live.boundingBox();
        expect(box!.y + box!.height, `${e.name}: its box fits in the room kept for it`).toBeLessThanOrEqual(region!.y + region!.height + 0.5);
        // Room to spare in its two lines, as fonts render a little wider on another machine: the column narrowed by 16 px
        // still holds it in two.
        const spare = await live.locator("p").evaluate((el) => {
          const lh = parseFloat(getComputedStyle(el).lineHeight);
          el.style.width = `${el.getBoundingClientRect().width - 16}px`;
          const lines = Math.round(el.getBoundingClientRect().height / lh);
          el.style.width = "";
          return lines;
        });
        expect(spare, `${e.name}: two lines with 16 px to spare`).toBeLessThanOrEqual(2);
        expect(await where(), `${e.name}: the heading, the name field and the button stay where they were`).toEqual(before);
      }
      await page.unroute(pairUrl);
    });
  }
});

