import type { Page } from "@playwright/test";
import { API, devLocal, expect, freeTable, GUEST, register, settleOrder, shot, test } from "./fixtures";

/**
 * The guest app as a guest holds it: a phone at 390 × 844 in WebKit and one at 412 × 915 in Chromium
 * (user test T10). Our table after staff void an accepted round's only item, the section chips, the search field's
 * clear button, the item sheet's button on one line, the plain menu-error heading, the reason Send waits after a
 * send, and the inline notices for a refused request, a sold-out line and an unmet choice.
 */
test.use({
  viewport: async ({ browserName }, use) => use(browserName === "webkit" ? { width: 390, height: 844 } : { width: 412, height: 915 }),
  hasTouch: true,
});

const shots = (name: string) => test.info().outputPath(`${name}-${test.info().project.name}.png`);

/** A table with an order open and its QR code: the phone can order at once. */
async function seatedTable(): Promise<{ token: string; orderId: string }> {
  const { outletId, brandId } = devLocal();
  const table = await freeTable();
  const orderId = crypto.randomUUID();
  await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 1, outlet_id: outletId, brand_id: brandId });
  const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
  return { token: qr.data.url.split("/t/")[1]!, orderId };
}

/** A free table's QR code, nobody seated: the menu can be read, not ordered from. */
async function freeTableToken(): Promise<string> {
  const table = await freeTable();
  const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
  return qr.data.url.split("/t/")[1]!;
}

async function sendKopi(page: Page, items = 1) {
  await page.getByRole("button", { name: /^Kopi,/ }).click({ timeout: 120_000 });
  await page.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add (to order|·)/ }).click();
  await page.getByRole("button", { name: new RegExp(`^Review order, ${items} item`) }).click();
  await page.getByRole("button", { name: /^Send/ }).first().click();
}

/** The menu's sticky bar (search, Call staff, the section chips). */
const stickyBar = (page: Page) => page.getByRole("navigation", { name: "Menu sections" }).locator("xpath=..");

/** The colour a token resolves to in the page, to compare with a computed background. */
async function tokenColour(page: Page, token: string): Promise<string> {
  return page.evaluate((t) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${t})`;
    document.body.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, token);
}

/** Wait until the window stops scrolling (a smooth scroll runs for a few hundred milliseconds). */
async function scrollSettled(page: Page) {
  let last = -1;
  await expect
    .poll(async () => {
      const y = await page.evaluate(() => window.scrollY);
      const still = y === last;
      last = y;
      return still;
    }, { intervals: [250] })
    .toBe(true);
}

test("B1: Our table keeps a round whose only item staff removed after accepting it, as the status screen does", async ({ page }) => {
  const { outletId } = devLocal();
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await sendKopi(page);
    await expect(page.getByRole("heading", { name: "Order sent" })).toBeVisible();
    const rounds = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`);
    for (const r of rounds.data.filter((x) => x.order_id === orderId)) await register("POST", `/v1/rounds/${r.id}/accept`, {});
    const order = await register<{ data: { lines: { id: string; status: string }[] } }>("GET", `/v1/orders/${orderId}`);
    for (const l of order.data.lines.filter((x) => x.status !== "voided")) await register("POST", `/v1/orders/${orderId}/lines/${l.id}/void`, { reason_text: "Out of stock" });
    const latest = page.getByRole("region", { name: "Latest order" });
    await expect(latest.getByText("Staff removed this item.")).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: /^See table orders/ }).click();
    const round = page.getByRole("region", { name: /^Order sent / });
    await expect(round).toHaveCount(1);
    await expect(round.getByText("Your order")).toBeVisible();
    await expect(round.getByText("Removed", { exact: true })).toBeVisible();
    await expect(round.getByText("Staff removed this item.")).toBeVisible();
    await expect(page.getByText("Nothing has been ordered at this table yet.")).toHaveCount(0);
    // Every item removed and the order still open: the register's total is zero, so there is nothing to pay (the phone
    // shows this only when the register's totals say so).
    await expect(page.getByText("Nothing to pay.", { exact: true })).toBeVisible();
    await expect(page.getByText("Pay at the counter, or ask for the bill.")).toHaveCount(0);
    await shot(page, shots("our-table-removed"));
  } finally {
    // Off the guest page first: settling ends the table's session, and a read of the order the page queued on a change
    // it heard just before (staff's void) would be refused with a 401.
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

test("the pay line and its ask-for-the-bill link show once a round is accepted, and go once the bill is asked for", async ({ page }) => {
  const { outletId } = devLocal();
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await sendKopi(page);
    await expect(page.getByRole("heading", { name: "Order sent" })).toBeVisible();
    const rounds = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`);
    for (const r of rounds.data.filter((x) => x.order_id === orderId)) await register("POST", `/v1/rounds/${r.id}/accept`, {});
    const pay = page.getByText("Pay at the counter, or ask for the bill.");
    await expect(pay).toBeVisible({ timeout: 30_000 });
    await expect(pay.getByRole("button", { name: "ask for the bill" })).toBeVisible();

    await pay.getByRole("button", { name: "ask for the bill" }).click();
    const sheet = page.getByRole("dialog", { name: "Call staff" });
    await sheet.getByRole("button", { name: "Ask for the bill" }).click();
    await expect(sheet.getByRole("button", { name: "Ask for the bill" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(pay).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

test("B1 look: a round staff turned down says so once on Our table, without calling its items Removed", async ({ page }) => {
  const { outletId } = devLocal();
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await sendKopi(page);
    await expect(page.getByRole("heading", { name: "Order sent" })).toBeVisible();
    const rounds = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`);
    for (const r of rounds.data.filter((x) => x.order_id === orderId)) await register("POST", `/v1/rounds/${r.id}/reject`, { reason: "Kitchen closing" });
    await expect(page.getByRole("heading", { name: "Order not accepted" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /^See table orders/ }).click();
    const round = page.getByRole("region", { name: /^Order sent / });
    await expect(round.getByText("Not accepted", { exact: true })).toBeVisible();
    await expect(round.getByText("Kitchen closing")).toBeVisible();
    await expect(round.getByText(/^Not accepted:/)).toHaveCount(0);
    await expect(round.getByText("Removed", { exact: true })).toHaveCount(0);
    await shot(page, shots("our-table-rejected"));
  } finally {
    // Off the guest page first, as in B1: a read queued on staff's reject would be refused once the order is settled.
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

test("B2: a later section chip scrolls the menu to its section and stays selected", async ({ page }) => {
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  const chips = page.getByRole("navigation", { name: "Menu sections" });
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location", { timeout: 120_000 });
  await chips.getByRole("button", { name: "Sides" }).click();
  // The tap's hold on the chip ends once the page is still.
  await expect(stickyBar(page)).not.toHaveAttribute("data-holding");
  await scrollSettled(page);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(chips.getByRole("button", { name: "Sides" })).toHaveAttribute("aria-current", "location");
  // The section's heading sits just under the sticky bar, not behind it.
  const bar = await chips.evaluate((n) => n.parentElement!.getBoundingClientRect().bottom);
  const heading = await page.getByRole("heading", { name: "Sides", level: 2 }).boundingBox();
  expect(heading!.y).toBeGreaterThanOrEqual(bar - 1);
  expect(heading!.y).toBeLessThan(bar + 60);
  // The chip row shows the selected chip whole.
  const row = await chips.boundingBox();
  const chip = await chips.getByRole("button", { name: "Sides" }).boundingBox();
  expect(chip!.x).toBeGreaterThanOrEqual(row!.x - 1);
  expect(chip!.x + chip!.width).toBeLessThanOrEqual(row!.x + row!.width + 1);
  await shot(page, shots("menu-section"));
  // And back to the first.
  await chips.getByRole("button", { name: "Noodles" }).click();
  await scrollSettled(page);
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location");
});

test("B2: a guest who flicks away while a tapped chip's scroll runs ends on the section in view", async ({ page }) => {
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  const chips = page.getByRole("navigation", { name: "Menu sections" });
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location", { timeout: 120_000 });
  await chips.getByRole("button", { name: "Sides" }).click();
  // Still on the way to Sides: the guest flicks back up to the top.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  // The guest's finger pulls the page back to the top, frame after frame, until the page's own scroll has given up.
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const until = performance.now() + 1000;
        const pull = () => {
          window.scrollTo({ top: 0, behavior: "instant" });
          if (performance.now() < until) requestAnimationFrame(pull);
          else done();
        };
        pull();
      }),
  );
  await expect(stickyBar(page)).not.toHaveAttribute("data-holding");
  await scrollSettled(page);
  // Back at the top, Noodles fills the screen.
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(40);
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location");
  await expect(chips.getByRole("button", { name: "Sides" })).not.toHaveAttribute("aria-current", "location");
});

test("B2: the short last section keeps its chip after its own tap", async ({ page }) => {
  // Drinks with its hot drinks only: too short to reach the bar on any phone.
  await page.route("**/v1/channel-links/*/menu", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const sections = body.data.menu.sections as { id: string; name: string; parent_id: string | null; items: unknown[] }[];
    const drinks = sections.find((x) => x.name === "Drinks" && !x.parent_id)!;
    for (const x of sections) if (x.parent_id === drinks.id && x.name !== "Hot") x.items = [];
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  const chips = page.getByRole("navigation", { name: "Menu sections" });
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location", { timeout: 120_000 });
  await chips.getByRole("button", { name: "Drinks" }).click();
  await expect(stickyBar(page)).not.toHaveAttribute("data-holding");
  await scrollSettled(page);
  // The page went as far as it goes.
  expect(await page.evaluate(() => Math.abs(window.scrollY + window.innerHeight - document.documentElement.scrollHeight))).toBeLessThanOrEqual(2);
  // It never reached the bar; its chip stays.
  const barBottom = await chips.evaluate((n) => n.parentElement!.getBoundingClientRect().bottom);
  expect((await page.getByRole("heading", { name: "Drinks", level: 2 }).boundingBox())!.y).toBeGreaterThan(barBottom + 40);
  await expect(chips.getByRole("button", { name: "Drinks" })).toHaveAttribute("aria-current", "location");
});

test("B2: with reduced motion a chip moves the page at once, not smoothly", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    (window as unknown as { scrollCalls: unknown[] }).scrollCalls = calls;
    const scrollTo = window.scrollTo.bind(window);
    window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => {
      calls.push(args[0]);
      return (scrollTo as (...a: unknown[]) => void)(...args);
    }) as typeof window.scrollTo;
  });
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  const chips = page.getByRole("navigation", { name: "Menu sections" });
  await expect(chips.getByRole("button", { name: "Noodles" })).toHaveAttribute("aria-current", "location", { timeout: 120_000 });
  await chips.getByRole("button", { name: "Sides" }).click();
  const calls = await page.evaluate(() => (window as unknown as { scrollCalls: { behavior?: string }[] }).scrollCalls);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.at(-1)?.behavior).toBe("instant");
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("B3: the search field has a clear button that empties it and keeps the field open", async ({ page }) => {
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  await page.getByRole("button", { name: "Search the menu" }).click({ timeout: 120_000 });
  const field = page.getByRole("searchbox", { name: "Search the menu" });
  await field.fill("kopi");
  await expect(page.getByRole("region", { name: "Search results" })).toBeVisible();
  const clear = page.getByRole("button", { name: "Clear search" });
  await expect(clear).toBeVisible();
  const box = await clear.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await shot(page, shots("search-clear"));
  await clear.click();
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(clear).toBeHidden();
});

/** The item sheet's main button: its label on one line, nothing cut. */
async function buttonOnOneLine(page: Page, name: RegExp) {
  const sheet = page.getByRole("dialog");
  const button = sheet.getByRole("button", { name });
  await expect(button).toBeVisible();
  // Label in name: the accessible name starts with the label as shown.
  const shown = (await button.innerText()).replace(/\s+/g, " ").trim();
  expect((await button.getAttribute("aria-label"))?.startsWith(shown), `"${shown}" is not the start of the name`).toBe(true);
  const fit = await button.evaluate((b) => {
    const lineHeight = parseFloat(getComputedStyle(b).lineHeight) || parseFloat(getComputedStyle(b).fontSize) * 1.25;
    const parts = Array.from(b.querySelectorAll<HTMLElement>("span")).filter((s) => s.children.length === 0);
    return {
      fontSize: parseFloat(getComputedStyle(b).fontSize),
      // One line: the label's text is no taller than one line.
      lines: Math.max(...parts.map((s) => s.getBoundingClientRect().height)) / lineHeight,
      rows: new Set(parts.map((s) => Math.round(s.getBoundingClientRect().top))).size,
      cut: parts.some((s) => s.scrollWidth > s.clientWidth + 1),
      text: b.textContent,
    };
  });
  expect(fit.fontSize, fit.text ?? "").toBeGreaterThanOrEqual(15);
  expect(fit.rows, `${fit.text} is on more than one row`).toBe(1);
  expect(fit.lines, `${fit.text} wraps`).toBeLessThan(1.5);
  expect(fit.cut, `${fit.text} is cut`).toBe(false);
}

test("B4: at 390 wide the item sheet's button fits one line, an unmet choice and Add to order with its price", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // A required choice with no default and a long name, as a real menu has ("Choose an option: Choice of protein…" was cut).
  await page.route("**/v1/channel-links/*/menu", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const g of Object.values(body.data.modifier_groups) as { name: string; min_select: number; options: { is_default: boolean }[] }[]) {
      if (g.min_select > 0) {
        g.name = "Choice of protein for the broth";
        for (const o of g.options) o.is_default = false;
      }
    }
    await route.fulfill({ response: res, json: body });
  });
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await page.getByRole("button", { name: /^Laksa,/ }).click({ timeout: 120_000 });
    await buttonOnOneLine(page, /^Choose an option: Choice of protein for the broth$/);
    await shot(page, shots("item-unmet"));
    await page.getByRole("dialog").getByText("Chicken", { exact: true }).click();
    // The register's price for the line is on the button.
    // The accessible name starts with exactly what the button shows; the sentence is its description (label in name).
    const add = page.getByRole("dialog").getByRole("button", { name: /^Add · / });
    await expect(add).toBeVisible();
    await expect(add).toHaveAccessibleDescription("Add to order");
    await buttonOnOneLine(page, /^Add · /);
    await shot(page, shots("item-add-price"));
    await page.getByRole("dialog").getByRole("button", { name: "Increase quantity" }).click();
    const add2 = page.getByRole("dialog").getByRole("button", { name: /^Add 2 · / });
    await expect(add2).toBeVisible();
    await expect(add2).toHaveAccessibleDescription("Add 2 to order");
    await buttonOnOneLine(page, /^Add 2 · /);
  } finally {
    await settleOrder(orderId);
  }
});

test("menu error: a plain heading and what to do, never the register's words", async ({ page, watch }) => {
  watch.allow({ status: 503, url: /\/menu$/, why: "the menu read is answered 503 on purpose" });
  await page.route("**/v1/channel-links/*/menu", (route) => route.fulfill({ status: 503, json: { code: "internal", message: "The register replied with status 503", remedy: "Try again in a moment." } }));
  await page.goto(`${GUEST}/t/${await freeTableToken()}`);
  await expect(page.getByRole("heading", { level: 1, name: "The menu didn't load" })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("Try again, or order with a member of staff.", { exact: true })).toBeVisible();
  await expect(page.getByText(/The register replied/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await shot(page, shots("menu-error"));
});

test("Review: five items fit on a phone, every control 44px, and nothing runs past the side at 360", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${GUEST}/t/${token}`);
    for (const dish of ["Laksa", "Kopi", "Mee Goreng", "Char Kway Teow", "Laksa"]) {
      await page.getByRole("button", { name: new RegExp(`^${dish},`) }).first().click({ timeout: 120_000 });
      const sheet = page.getByRole("dialog", { name: dish, exact: true });
      const need = sheet.getByRole("button", { name: /^Choose an option/ });
      if (await need.isVisible()) await sheet.getByText("Chicken", { exact: true }).click();
      await sheet.getByRole("button", { name: /^Add (to order|·)/ }).click();
      await expect(sheet).toHaveCount(0);
    }
    await page.getByRole("button", { name: /^Review order, 5 items/ }).click();
    const lines = page.getByRole("list", { name: "Your items" }).locator(":scope > li");
    await expect(lines).toHaveCount(5);
    await expect(page.getByText("Subtotal", { exact: true })).toBeVisible();
    const send = page.getByRole("button", { name: "Send 5 items to the kitchen", exact: true });
    // The whole of the fifth line is above the bar that holds Send, with the page not scrolled.
    const bar = (await send.locator("xpath=ancestor::div[contains(@class,'fixed')]").boundingBox())!;
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const last = (await lines.nth(4).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
    for (const b of await page.getByRole("list", { name: "Your items" }).getByRole("button").all()) {
      const box = (await b.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await shot(page, shots("review-five"));
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await shot(page, shots("review-five-360"));
  } finally {
    await settleOrder(orderId);
  }
});

test("a send saved without a clear answer: the phone says it may not have gone through, shows it under the table's orders, and a changed repeat is not sent twice", async ({ page, watch }) => {
  const rounds = /\/v1\/guest\/rounds$/;
  watch.allow({ status: 503, url: rounds, why: "the order is saved, then answered 503 on purpose" });
  watch.allow({ status: 409, url: rounds, why: "its lines are already saved" });
  watch.allow({ status: 429, url: rounds, why: "the repeat may fall inside the phone's ten seconds" });
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await page.route(rounds, async (route) => {
      const res = await route.fetch();
      expect(res.status()).toBe(201);
      await route.fulfill({ status: 503, json: { code: "overloaded", message: "The register did not finish this in time" } });
    });
    await sendKopi(page);
    const unclear = page.getByRole("alert").filter({ hasText: "Your order may not have gone through" });
    await expect(unclear).toContainText("Check your table's orders, or ask a member of staff, before you order again.");
    await expect(page.getByText(/wasn't sent/)).toHaveCount(0);
    await shot(page, shots("send-unclear"));
    await page.unroute(rounds);
    await page.getByRole("button", { name: "Back to the menu" }).click();
    await page.getByRole("button", { name: /: see everything the table has ordered$/ }).click();
    await expect(page.getByRole("heading", { name: "Table orders" })).toBeVisible();
    await expect(page.getByText(/1 × Kopi/)).toBeVisible();
    // A name makes it a new send of lines the register already holds.
    await page.goBack();
    await page.getByRole("button", { name: /^Review order, 1 item/ }).click();
    await page.getByRole("textbox", { name: "Name for staff (optional)" }).fill("Ana");
    const send = page.getByRole("button", { name: "Send 1 item to the kitchen", exact: true });
    const already = page.getByText("Some of this order may already be sent", { exact: true });
    await expect(async () => {
      if (await send.isEnabled()) await send.click();
      await expect(already).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 40_000 });
    await shot(page, shots("send-repeated"));
  } finally {
    await settleOrder(orderId);
  }
});

test("a second round within the phone's ten seconds: Send waits and says for how long", async ({ page, watch }) => {
  watch.allow({ status: 429, url: /\/v1\/guest\/rounds$/, why: "the second round inside the phone's ten seconds is refused" });
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await sendKopi(page);
    await expect(page.getByRole("heading", { name: "Order sent" })).toBeVisible();
    await page.getByRole("button", { name: "Order more" }).click();
    // The page's clock stands still from here, so the countdown does not depend on the runner's speed.
    await page.clock.install();
    await page.getByRole("button", { name: /^Kopi,/ }).click();
    await page.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add (to order|·)/ }).click();
    await page.getByRole("button", { name: /^Review order, 1 item/ }).click();
    await page.clock.pauseAt(Date.now() + 60_000);
    const refused = page.waitForResponse((r) => r.url().endsWith("/v1/guest/rounds") && r.status() === 429);
    await page.getByRole("button", { name: /^Send/ }).first().click();
    const body = (await (await refused).json()) as { details?: { retry_after_seconds?: number } };
    const wait = Math.max(1, Math.ceil(body.details?.retry_after_seconds ?? 10));
    expect(wait).toBeGreaterThan(1);
    const says = (n: number) => `You can send again in ${n} ${n === 1 ? "second" : "seconds"}.`;
    // Announced once, politely: the live region keeps the register's number while the one on screen counts down.
    const why = page.getByRole("status").filter({ hasText: /^You can send again in \d+ seconds?\.$/ });
    await expect(why).toHaveText(says(wait));
    await expect(page.getByText(says(wait), { exact: true }).last()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Send/ })).toBeDisabled();
    await page.clock.runFor(1000);
    await expect(page.getByText(says(wait - 1), { exact: true })).toBeVisible();
    await expect(why).toHaveText(says(wait));
    await shot(page, shots("review-rate-limited"));
  } finally {
    await settleOrder(orderId);
  }
});

test("a refused staff request and a sold-out line show in the inline notice, not as bare red text", async ({ page, watch }) => {
  watch.allow({ status: 503, url: /\/v1\/guest\/requests$/, why: "the staff request is answered 503 on purpose" });
  const { token, orderId } = await seatedTable();
  const products = await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=50");
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await page.getByRole("button", { name: /^Kopi,/ }).click({ timeout: 120_000 });
    await page.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add (to order|·)/ }).click();

    await page.route("**/v1/guest/requests", (route) => route.fulfill({ status: 503, json: { code: "internal", message: "The register replied with status 503", remedy: "Try again in a moment." } }));
    await page.getByRole("button", { name: "Call staff" }).click();
    const sheet = page.getByRole("dialog", { name: "Call staff" });
    // The live region is in the sheet before anything goes wrong (one added with the error is announced less reliably).
    const bill = sheet.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Ask for the bill" }) });
    await expect(bill.getByRole("alert")).toHaveCount(1);
    await expect(bill.getByRole("alert")).toBeEmpty();
    await sheet.getByRole("button", { name: "Ask for the bill" }).click();
    const refused = bill.getByRole("alert");
    await expect(refused).toHaveText("Your request may not have gone throughTry again, or ask staff in person.");
    // One alert: the notice inside does not add a second.
    await expect(bill.getByRole("alert")).toHaveCount(1);
    expect(await refused.locator("> div").evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await tokenColour(page, "--status-alert-tint"));
    await shot(page, shots("call-staff-error"));
    await page.keyboard.press("Escape");

    const kopi = products.data.find((p) => p.name === "Kopi")!;
    await page.route("**/v1/channel-links/*/menu", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.data.products[kopi.id].sold_out = true;
      await route.fulfill({ response: res, json: body });
    });
    // Load the page again so the menu is read with Kopi sold out. A navigation the app starts at that moment can abort
    // this one, so it is retried.
    await expect(async () => {
      // The sold-out notice needs only the menu and the basket, so it can show while the page's own reads of the order
      // are still on their way: the one on load, then the one on the stream's hello. Settling the order (finally) before
      // they are answered gets them a 401, as the session ends with the order. After them the stream says `ended`.
      const caughtUp = page.waitForResponse((r) => r.url() === `${API}/v1/guest/stream`, { timeout: 20_000 }).then(() => page.waitForResponse((r) => r.url() === `${API}/v1/guest/order`, { timeout: 20_000 }));
      caughtUp.catch(() => undefined);
      await page.goto(`${GUEST}/t/${token}`);
      await page.getByRole("button", { name: /^Review order, 1 item/ }).click({ timeout: 20_000 });
      await caughtUp;
    }).toPass({ timeout: 90_000 });
    const gone = page.getByRole("alert").filter({ hasText: "No longer available." });
    await expect(gone).toContainText("Remove it to send the rest.");
    expect(await gone.evaluate((n) => getComputedStyle(n).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    await shot(page, shots("review-sold-out"));
  } finally {
    await settleOrder(orderId);
  }
});

test("an unmet choice the guest pressed Add on keeps its rule on a tint", async ({ page }) => {
  await page.route("**/v1/channel-links/*/menu", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const g of Object.values(body.data.modifier_groups) as { min_select: number; options: { is_default: boolean }[] }[]) if (g.min_select > 0) for (const o of g.options) o.is_default = false;
    await route.fulfill({ response: res, json: body });
  });
  const { token, orderId } = await seatedTable();
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await page.getByRole("button", { name: /^Laksa,/ }).click({ timeout: 120_000 });
    await page.getByRole("dialog").getByRole("button", { name: /^Choose an option/ }).click();
    const rule = page.getByRole("dialog").getByRole("alert");
    await expect(rule).toBeVisible();
    expect(await rule.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await tokenColour(page, "--status-alert-tint"));
    await shot(page, shots("item-unmet-pressed"));
  } finally {
    await settleOrder(orderId);
  }
});

/*
 * A second phone at a table that has ordered: the menu and the table's order are read at once, and the order's bar
 * ("See table orders") goes above the dishes. When the bar came after the dishes, it pushed every dish
 * down under the guest's tap; WebKit keeps no scroll anchor, so the tap opened another dish or none (the requests and
 * pairing check's second phone, whose Kopi sheet never opened). Here the order's first read is held until the menu's
 * has finished, and Kopi's place on the page is the same before the bar shows as after.
 */
test("a dish stays where it is when the table's order is read after the menu", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
  await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: kopiProduct!.id, quantity: 1 }] });
  try {
    // The order's first read is answered only after the menu's has finished: when Kopi's place has been read, or a
    // second after the menu (a menu that waits for the order shows nothing to read until then).
    let held = false;
    let measured = () => {};
    const kopiRead = new Promise<void>((r) => (measured = r));
    const menuDone = page.waitForResponse((r) => /\/v1\/channel-links\/[^/]+\/menu$/.test(r.url())).then((r) => r.finished());
    await page.route(`${API}/v1/guest/order`, async (route) => {
      if (!held) {
        held = true;
        await menuDone;
        await Promise.race([kopiRead, new Promise((r) => setTimeout(r, 1_000))]);
      }
      await route.continue().catch(() => undefined);
    });
    const kopi = page.getByRole("button", { name: /^Kopi,/ });
    const top = () => kopi.evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
    await page.goto(`${GUEST}/t/${token}`);
    await expect(kopi).toBeVisible();
    const before = await top();
    measured();
    await expect(page.getByRole("button", { name: "See table orders" })).toBeVisible();
    expect(held).toBe(true);
    expect(await top(), "Kopi's place on the page once the table's order is in").toBe(before);
  } finally {
    // Off the guest page first: the order it is still reading would answer 401 once settled.
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/*
 * The order's bar can also come after the guest has scrolled down the menu: staff add the table's first line, and later
 * void it. In browsers without scroll anchoring (Safari up to 18), each time the bar came or went, every dish moved by
 * its height under the guest's tap. A dish on screen stays where it is, to the pixel, and a tap there opens it. The
 * Chromium and WebKit builds here anchor by themselves, so the page is made a browser without anchoring first: the test
 * checks the app's own keeping of the place.
 */
test("a dish on screen stays where it is when the order's bar comes and goes while the guest is scrolled down", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
  const bar = page.getByRole("button", { name: "See table orders" });
  await withoutScrollAnchoring(page);
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
    await page.addStyleTag({ content: "html, body, * { overflow-anchor: none !important }" });
    await expect(bar).toHaveCount(0);
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
    await scrollSettled(page);
    // A dish in the middle of the screen, under the sticky bar.
    const dish = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("main section button[aria-label]"));
      const row = rows.find((r) => r.getBoundingClientRect().top > window.innerHeight / 3)!;
      row.dataset.probe = "";
      const r = row.getBoundingClientRect();
      return { name: row.getAttribute("aria-label")!.split(",")[0]!, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const top = () => page.locator("[data-probe]").evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    const tapOpens = async () => {
      await page.touchscreen.tap(dish.x, dish.y);
      const sheet = page.getByRole("dialog", { name: dish.name });
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    };

    const lineId = crypto.randomUUID();
    await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: lineId, product_id: kopiProduct!.id, quantity: 1 }] });
    await expect(bar).toHaveCount(1);
    expect(Math.abs((await top()) - before), `${dish.name}'s place on screen once the bar is in`).toBeLessThanOrEqual(1);
    await tapOpens();

    await register("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, { reason_text: "Wrong table" });
    await expect(bar).toHaveCount(0);
    expect(Math.abs((await top()) - before), `${dish.name}'s place on screen once the bar has gone`).toBeLessThanOrEqual(1);
    await tapOpens();
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/*
 * The bar can also come and go while the guest is scrolling mid-menu. WebKit fires the scroll event before the app's
 * check of the bar; taking it as anything but the guest's own scroll put the page back where the guest was a moment
 * before, so the dish under the finger jumped. The guest scrolls up and down by 10 px every 16 ms, as the bar comes and
 * goes; once they stop, the dish is where their own scrolling alone put it.
 */
test("a dish under the finger stays with it when the order's bar comes and goes while the guest scrolls mid-menu", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
  const bar = page.getByRole("button", { name: "See table orders" });
  await withoutScrollAnchoring(page);
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
    await page.addStyleTag({ content: "html, body, * { overflow-anchor: none !important }" });
    await expect(bar).toHaveCount(0);
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: "instant" }));
    await scrollSettled(page);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), "the guest's scrolling stays clear of the page's end").toBeGreaterThan(650);
    const before = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("main section button[aria-label]"));
      const row = rows.find((r) => r.getBoundingClientRect().top > window.innerHeight / 3)!;
      row.dataset.probe = "";
      return row.getBoundingClientRect().top;
    });
    // The guest's scrolling, in tasks of its own (as a finger's), between 300 and 500 px down; `moved` is how far.
    await page.evaluate(() => {
      const w = window as unknown as { moved: number; stopScrolling: () => void };
      w.moved = 0;
      let steps = 0;
      const timer = setInterval(() => {
        const by = Math.floor(steps++ / 20) % 2 ? -10 : 10;
        window.scrollBy({ top: by, behavior: "instant" });
        w.moved += by;
      }, 16);
      w.stopScrolling = () => clearInterval(timer);
    });

    const lineId = crypto.randomUUID();
    await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: lineId, product_id: kopiProduct!.id, quantity: 1 }] });
    await expect(bar).toHaveCount(1);
    await page.waitForTimeout(300);
    await register("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, { reason_text: "Wrong table" });
    await expect(bar).toHaveCount(0);
    await page.waitForTimeout(300);
    const { top, moved } = await page.evaluate(() => {
      const w = window as unknown as { moved: number; stopScrolling: () => void };
      w.stopScrolling();
      return { top: document.querySelector<HTMLElement>("[data-probe]")!.getBoundingClientRect().top, moved: w.moved };
    });
    expect(Math.abs(top - (before - moved)), "the dish's place on screen, against where the guest's own scrolling put it").toBeLessThanOrEqual(2);
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/*
 * A sheet goes Back when it closes (so the phone's Back closes it). Left to the browser, going Back put the page back
 * where it was when the sheet opened: when the bar came or went behind the sheet and the page moved with it, closing
 * the sheet moved every dish by the bar's height. A dish that was on screen under the sheet is where it was before the
 * sheet opened, closed by its close control or by Back. As above, the page is made a browser without anchoring, so the
 * app's own keeping of the place is what holds the dish: WebKit's native anchoring does not hold it when the page is
 * clamped at its end behind the sheet.
 */
test("a dish stays where it is when a sheet closes after the order's bar came or went behind it", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
  const bar = page.getByRole("button", { name: "See table orders" });
  await withoutScrollAnchoring(page);
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
    await page.addStyleTag({ content: "html, body, * { overflow-anchor: none !important }" });
    await expect(bar).toHaveCount(0);
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
    await scrollSettled(page);
    // Two dishes on screen: one in the middle, under the sheet once it is open, and one below it to open the sheet.
    const opener = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("main section button[aria-label]"));
      const i = rows.findIndex((r) => r.getBoundingClientRect().top > window.innerHeight / 3);
      rows[i]!.dataset.probe = "";
      return rows[i + 1]!.getAttribute("aria-label")!;
    });
    const top = () => page.locator("[data-probe]").evaluate((el) => el.getBoundingClientRect().top);
    const sheet = page.getByRole("dialog", { name: opener.split(",")[0] });
    /**
     * Opens the sheet, changes the order behind it, closes the sheet and waits for its history entry to be gone; how far
     * the dish moved on screen from where it was before the sheet opened.
     */
    const behindSheet = async (change: () => Promise<void>, close: () => Promise<void>) => {
      const before = await top();
      await page.getByRole("button", { name: opener, exact: true }).click();
      await expect(sheet).toBeVisible();
      await change();
      await close();
      await expect(sheet).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => (window.history.state as { sailSheet?: string } | null)?.sailSheet ?? null)).toBeNull();
      await scrollSettled(page);
      return Math.abs((await top()) - before);
    };

    const lineId = crypto.randomUUID();
    const came = await behindSheet(
      async () => {
        await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: lineId, product_id: kopiProduct!.id, quantity: 1 }] });
        await expect(bar).toHaveCount(1);
      },
      () => sheet.getByRole("button", { name: "Close" }).click(),
    );
    expect(came, "the dish's place once the bar came and the sheet was closed").toBeLessThanOrEqual(1);

    const went = await behindSheet(
      async () => {
        await register("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, { reason_text: "Wrong table" });
        await expect(bar).toHaveCount(0);
      },
      async () => {
        await page.goBack();
      },
    );
    expect(went, "the dish's place once the bar went and Back closed the sheet").toBeLessThanOrEqual(1);
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/*
 * Each history entry has its own scroll restoration. In WebKit, the menu reached again from another screen (in-app Back,
 * "Order more") is a new entry that puts the page back where it was by itself; a sheet opened there closed the same way
 * and moved every dish when the bar came behind it. Only WebKit made new entries so; the result is checked in both, and
 * that a sheet leaves the menu's own mode as it found it.
 */
for (const via of ["review", "Table orders"] as const) {
  test(`a dish stays where it is when a sheet closes on the menu reached again from ${via}`, async ({ page }) => {
    const { token, orderId } = await seatedTable();
    const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
    const bar = page.getByRole("button", { name: "See table orders" });
    const mode = () => page.evaluate(() => window.history.scrollRestoration);
    try {
      await page.goto(`${GUEST}/t/${token}`);
      await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
      if (via === "review") {
        await page.getByRole("button", { name: /^Kopi,/ }).click();
        await page.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add (to order|·)/ }).click();
        await page.getByRole("button", { name: /^Review order, 1 item/ }).click();
        await page.getByRole("button", { name: "Back to the menu" }).first().click();
      } else {
        await page.getByRole("button", { name: /: see everything the table has ordered$/ }).click();
        await page.getByRole("button", { name: "Order", exact: true }).click();
      }
      await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
      await expect(bar).toHaveCount(0);
      await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
      await scrollSettled(page);
      const opener = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>("main section button[aria-label]"));
        const i = rows.findIndex((r) => r.getBoundingClientRect().top > window.innerHeight / 3);
        rows[i]!.dataset.probe = "";
        return rows[i + 1]!.getAttribute("aria-label")!;
      });
      const top = () => page.locator("[data-probe]").evaluate((el) => el.getBoundingClientRect().top);
      const sheet = page.getByRole("dialog", { name: opener.split(",")[0] });
      const before = await top();
      expect(await mode(), "the menu's scroll restoration before a sheet opens").toBe("auto");
      await page.getByRole("button", { name: opener, exact: true }).click();
      await expect(sheet).toBeVisible();
      await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: kopiProduct!.id, quantity: 1 }] });
      await expect(bar).toHaveCount(1);
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => (window.history.state as { sailSheet?: string } | null)?.sailSheet ?? null)).toBeNull();
      await scrollSettled(page);
      expect(Math.abs((await top()) - before), "the dish's place once the bar came and the sheet was closed").toBeLessThanOrEqual(1);
      await expect.poll(mode, { message: "the menu's scroll restoration once the sheet has closed" }).toBe("auto");
    } finally {
      await page.goto("about:blank");
      await settleOrder(orderId);
    }
  });
}

/*
 * The phone's Back from another screen puts the menu back where the guest left it, as the browser does by itself: the
 * menu's entry keeps its own scroll restoration. Our table is made longer than the menu's place, so the browser can put
 * the page there before the menu is back.
 */
test("the phone's Back from a long screen returns to the guest's place on the menu", async ({ page }) => {
  const { token, orderId } = await seatedTable();
  const [kopiProduct] = (await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?q=Kopi")).data.filter((p) => p.name === "Kopi");
  await register("POST", `/v1/orders/${orderId}/lines`, { lines: Array.from({ length: 30 }, () => ({ line_id: crypto.randomUUID(), product_id: kopiProduct!.id, quantity: 1 })) });
  try {
    await page.goto(`${GUEST}/t/${token}`);
    await expect(page.getByRole("button", { name: /^Kopi,/ })).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 700, behavior: "instant" }));
    await scrollSettled(page);
    const place = await page.evaluate(() => window.scrollY);
    expect(place).toBeGreaterThan(500);
    // The Table button is above the fold now; a click that does not scroll the page to it first.
    await page.getByRole("button", { name: /: see everything the table has ordered$/ }).dispatchEvent("click");
    await expect(page.getByRole("heading", { name: "Table orders" })).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: "instant" }));
    await scrollSettled(page);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), "Table orders is longer than the menu's place").toBeGreaterThan(place);
    await page.goBack();
    await expect(page.getByRole("button", { name: /^Kopi,/ })).toHaveCount(1);
    await scrollSettled(page);
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - place), "the menu's place after Back").toBeLessThanOrEqual(3);
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/**
 * Makes the page a browser without scroll anchoring (Safari up to 18), before the app loads: it says it has none. The
 * anchoring itself is turned off with a style once the page is in.
 */
async function withoutScrollAnchoring(page: Page) {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
    CSS.supports = ((...args: string[]) => (args[0]!.includes("overflow-anchor") ? false : supports(...args))) as typeof CSS.supports;
  });
}

/** Notes in the page whether the loading skeleton is ever put back, from now on. */
async function watchSkeleton(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    const w = window as unknown as { skeletonSeen: boolean };
    w.skeletonSeen = false;
    new MutationObserver(() => {
      if (document.querySelector('[aria-label="Loading the menu"]')) w.skeletonSeen = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { skeletonSeen: boolean }).skeletonSeen);
}

/*
 * The menu waits for the table's order on first load only. Once shown, an order read that runs again (here after a first
 * read that failed: each refetch starts again from no failures) does not put the skeleton back over the menu.
 */
test("the menu stays up while the table's order is read again after a failed first read", async ({ page, watch }) => {
  watch.allow({ status: 500, url: /\/v1\/guest\/order$/, why: "the order's first reads are answered 500 on purpose" });
  const { token, orderId } = await seatedTable();
  try {
    // The first read and its two retries fail; the next read is held until released.
    let reads = 0;
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    let heldRead = () => {};
    const heldArrived = new Promise<void>((r) => (heldRead = r));
    await page.route(`${API}/v1/guest/order`, async (route) => {
      reads += 1;
      if (reads <= 3) return route.fulfill({ status: 500, json: { code: "internal", message: "The register replied with status 500" } });
      heldRead();
      await released;
      await route.continue().catch(() => undefined);
    });
    const kopi = page.getByRole("button", { name: /^Kopi,/ });
    await page.goto(`${GUEST}/t/${token}`);
    await expect(kopi).toBeVisible();
    const skeletonSeen = await watchSkeleton(page);
    // The next read: the 15 s re-check while the table shows no order.
    await heldArrived;
    await page.waitForTimeout(500);
    // Now, not after a wait: the held read ends in an error after its timeout, and the menu would be back by then.
    expect(await kopi.isVisible(), "Kopi's row while the order is read again").toBe(true);
    release();
    await expect(kopi).toBeVisible();
    expect(await skeletonSeen(), "the loading skeleton came back over the menu").toBe(false);
  } finally {
    await page.goto("about:blank");
    await settleOrder(orderId);
  }
});

/*
 * Staff seat a free table while the guest browses: the phone's re-check takes a new session, whose order is read anew.
 * The guest's screen stays as it is (here the Call staff sheet, open), never the skeleton. A dish sheet cannot be open
 * here: before the table is seated the dishes are not tappable.
 */
test("the guest's screen stays up when staff seat the table while the guest browses", async ({ page, watch }) => {
  watch.allow({ status: 409, url: /\/v1\/guest\/stream/, why: "the table has no open order until staff seat it (D-14)" });
  const { outletId, brandId } = devLocal();
  const table = await freeTable();
  const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
  const orderId = crypto.randomUUID();
  let seated = false;
  try {
    await page.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
    await expect(page.getByText(/Ordering isn.t open at this table yet/)).toBeVisible();
    await page.getByRole("button", { name: /Call staff/ }).first().click();
    const sheet = page.getByRole("dialog", { name: "Call staff" });
    await expect(sheet).toBeVisible();
    // From the seating on, the order's reads are held until released.
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    let heldRead = () => {};
    const heldArrived = new Promise<void>((r) => (heldRead = r));
    const newSession = page.waitForResponse((r) => r.url().endsWith("/v1/guest/sessions") && r.request().method() === "POST");
    await page.route(`${API}/v1/guest/order`, async (route) => {
      heldRead();
      await released;
      await route.continue().catch(() => undefined);
    });
    const skeletonSeen = await watchSkeleton(page);
    await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 1, outlet_id: outletId, brand_id: brandId });
    seated = true;
    // The phone back in view: its re-check runs at once.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(((await (await newSession).json()) as { data: { can_order: boolean } }).data.can_order).toBe(true);
    await heldArrived;
    await page.waitForTimeout(500);
    // Now, not after a wait: the held read ends in an error after its timeout, and the screen would be back by then.
    expect(await sheet.isVisible(), "the Call staff sheet while the new session's order is read").toBe(true);
    release();
    await expect(page.getByText(/Ordering isn.t open at this table yet/)).toHaveCount(0);
    await expect(sheet).toBeVisible();
    expect(await skeletonSeen(), "the loading skeleton came back over the guest's screen").toBe(false);
  } finally {
    await page.goto("about:blank");
    if (seated) await settleOrder(orderId);
  }
});
