import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, floorTables, freeTable, pairAndSignIn, register, settleOrder, shot, test } from "./fixtures";

/**
 * The seat strip at the top of the order panel on a big table: Shared keeps its word on one line, every seat chip and
 * + stays round, and the row scrolls inside the panel (never the page) so the last seat is reachable, at the iPad's
 * landscape and portrait widths. Choosing a seat brings it into view.
 */
const MANAGER_PIN = "222222";
const out = (name: string) => (process.env.POS_SEAT_SHOTS ? `${process.env.POS_SEAT_SHOTS}/${name}` : test.info().outputPath(name));

const SIZES = [
  { width: 1180, height: 820 },
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
  { width: 768, height: 1024 },
];

async function tableWithSeats(pax: number) {
  const { outletId, brandId } = devLocal();
  const table = await freeTable((await floorTables())[0]!.area_id);
  const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax, outlet_id: outletId, brand_id: brandId });
  return { table, orderId: order.data.id };
}

async function openTable(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^Table ${name},`) }).first().click();
  await expect(page.getByRole("region", { name: "Order" })).toBeVisible();
}

/** Shared is at least as wide as its word and padding, each number chip and + is square, and nothing leaves the page. */
async function holdsItsShape(page: Page, strip: Locator, label: string) {
  const shared = strip.getByRole("button", { name: "Shared", exact: true });
  const fit = await shared.evaluate((b) => {
    const range = document.createRange();
    range.selectNode(document.createTreeWalker(b, NodeFilter.SHOW_TEXT).nextNode()!);
    const s = getComputedStyle(b);
    return { width: b.getBoundingClientRect().width, text: range.getBoundingClientRect().width, padding: parseFloat(s.paddingLeft) + parseFloat(s.paddingRight), lines: range.getClientRects().length };
  });
  expect(fit.width, `${label}: Shared fits its word and padding`).toBeGreaterThanOrEqual(fit.text + fit.padding - 0.5);
  expect(fit.lines, `${label}: Shared on one line`).toBe(1);
  const chips = await strip.getByRole("button").evaluateAll((bs) => bs.filter((b) => b.textContent !== "Shared").map((b) => ({ name: b.getAttribute("aria-label") ?? b.textContent, ...b.getBoundingClientRect().toJSON() as DOMRect })));
  for (const c of chips) {
    expect(Math.abs(c.width - c.height), `${label}: ${c.name} is round (${c.width}×${c.height})`).toBeLessThanOrEqual(0.5);
    expect(c.width, `${label}: ${c.name} keeps its 44px`).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label}: the page never scrolls sideways`).toBe(true);
}

/** Whether the target sits wholly inside the strip, and the strip inside the order panel. */
async function inside(page: Page, strip: Locator, target: Locator) {
  const panel = (await page.getByRole("region", { name: "Order" }).boundingBox())!;
  const row = (await strip.boundingBox())!;
  const box = (await target.boundingBox())!;
  return box.x >= row.x - 0.5 && box.x + box.width <= row.x + row.width + 0.5 && row.x + row.width <= panel.x + panel.width + 0.5;
}

for (const pax of [8, 12]) {
  test(`a table of ${pax}: the seat strip keeps Shared whole and the chips round, and scrolls to the last seat`, async ({ page }) => {
    test.setTimeout(240_000);
    const { table, orderId } = await tableWithSeats(pax);
    try {
      await pairAndSignIn(page, MANAGER_PIN);
      await openTable(page, table.name);
      const strip = page.getByRole("group", { name: "Seat for new lines" });
      const last = strip.getByRole("button", { name: String(pax), exact: true });
      for (const size of SIZES) {
        const label = `${pax} seats at ${size.width}×${size.height}`;
        await page.setViewportSize(size);
        await strip.evaluate((el) => (el.scrollLeft = 0));
        await page.waitForTimeout(150);
        await shot(page, out(`seat-strip-${pax}-${size.width}x${size.height}-${test.info().project.name}.png`));
        await holdsItsShape(page, strip, label);
        // A swipe (here a sideways wheel, as a trackpad sends) brings the last seat and the + into the panel.
        await strip.hover();
        await page.mouse.wheel(2000, 0);
        await expect.poll(() => inside(page, strip, strip.getByRole("button", { name: "Add a seat" })), `${label}: + reachable`).toBe(true);
        expect(await inside(page, strip, last), `${label}: seat ${pax} reachable`).toBe(true);
        await strip.evaluate((el) => (el.scrollLeft = 0));
      }
      // Choosing the last seat (by keyboard, as a screen reader or a keyboard does) scrolls it into view; Shared too.
      await page.setViewportSize({ width: 820, height: 1180 });
      await strip.getByRole("button", { name: "Shared", exact: true }).focus();
      for (let i = 0; i < pax; i++) await page.keyboard.press("Tab");
      await expect(last).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(last).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => inside(page, strip, last), "the chosen seat is in view").toBe(true);
      await shot(page, out(`seat-strip-${pax}-chosen-${test.info().project.name}.png`));
      await strip.getByRole("button", { name: "Add a seat" }).click();
      const added = strip.getByRole("button", { name: String(pax + 1), exact: true });
      await expect(added).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => inside(page, strip, added), "a seat added is in view").toBe(true);
      await strip.getByRole("button", { name: "Shared", exact: true }).click();
      await expect.poll(() => inside(page, strip, strip.getByRole("button", { name: "Shared", exact: true })), "Shared is in view again").toBe(true);
      await holdsItsShape(page, strip, `${pax + 1} seats at 820×1180`);
    } finally {
      await page.setViewportSize({ width: 1180, height: 820 });
      await settleOrder(orderId).catch(() => undefined);
    }
  });
}

/** The strip's row scrolled to its end, to the pixel. */
const atEnd = (strip: Locator) => strip.evaluate((el) => Math.abs(el.scrollLeft - (el.scrollWidth - el.clientWidth)) <= 1);
/** Resolves after the next painted frame, so an instant scroll has landed and a smooth one has barely begun. */
const nextFrame = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function chooseByKeyboard(page: Page, strip: Locator, seat: number) {
  await strip.getByRole("button", { name: "Shared", exact: true }).focus();
  for (let i = 0; i < seat; i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(strip.getByRole("button", { name: String(seat), exact: true })).toHaveAttribute("aria-pressed", "true");
}

test("a table of 8: + stays in reach, so three seats are added with three taps and no swipe", async ({ page }) => {
  test.setTimeout(240_000);
  const { table, orderId } = await tableWithSeats(8);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.setViewportSize({ width: 820, height: 1180 });
    await openTable(page, table.name);
    const strip = page.getByRole("group", { name: "Seat for new lines" });
    const plus = strip.getByRole("button", { name: "Add a seat" });
    await chooseByKeyboard(page, strip, 8);
    await expect.poll(() => inside(page, strip, plus), "+ in view with the last seat chosen").toBe(true);
    for (const seat of [9, 10, 11]) {
      await plus.click();
      const added = strip.getByRole("button", { name: String(seat), exact: true });
      await expect(added).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => inside(page, strip, plus), `+ in view after adding seat ${seat}`).toBe(true);
      expect(await inside(page, strip, added), `seat ${seat} in view`).toBe(true);
    }
    await shot(page, out(`seat-strip-8-added-three-${test.info().project.name}.png`));
  } finally {
    await page.setViewportSize({ width: 1180, height: 820 });
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("a table of 12 with reduced motion: the strip jumps to the seat chosen, to the same place", async ({ page }) => {
  test.setTimeout(240_000);
  const { table, orderId } = await tableWithSeats(12);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await pairAndSignIn(page, MANAGER_PIN);
    await page.setViewportSize({ width: 820, height: 1180 });
    await openTable(page, table.name);
    const strip = page.getByRole("group", { name: "Seat for new lines" });
    await chooseByKeyboard(page, strip, 12);
    await nextFrame(page);
    expect(await atEnd(strip), "the last seat brings the end of the row at once").toBe(true);
    await strip.getByRole("button", { name: "Shared", exact: true }).click();
    await nextFrame(page);
    expect(await strip.evaluate((el) => el.scrollLeft), "Shared brings the start of the row at once").toBe(0);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
    await page.setViewportSize({ width: 1180, height: 820 });
    await settleOrder(orderId).catch(() => undefined);
  }
});

test("a table of 8: a seat added on another device leaves the row where the waiter scrolled it", async ({ page }) => {
  test.setTimeout(240_000);
  const { table, orderId } = await tableWithSeats(8);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.setViewportSize({ width: 820, height: 1180 });
    await openTable(page, table.name);
    const strip = page.getByRole("group", { name: "Seat for new lines" });
    await strip.evaluate((el) => (el.scrollLeft = 120));
    await register("PATCH", `/v1/orders/${orderId}`, { pax: 9 });
    await expect(strip.getByRole("button", { name: "9", exact: true })).toBeVisible();
    await page.waitForTimeout(400);
    expect(await strip.evaluate((el) => el.scrollLeft), "the row stays put").toBe(120);
  } finally {
    await page.setViewportSize({ width: 1180, height: 820 });
    await settleOrder(orderId).catch(() => undefined);
  }
});

/**
 * Tables that already fit look as on main: every chip and + 44×44, no sideways scroll, and Shared as wide as main made
 * it, its word and 12px a side, or, where the row is tighter than that (a table of 4 at 1180×820), the room the row
 * leaves it. Worked out on the page, as the font's widths differ between machines. A table of 4 on the narrower panels
 * did not fit on main (Shared was squeezed to 44px), so it is the big-table case above.
 */
const FITS = [
  { pax: 2, sizes: SIZES },
  { pax: 4, sizes: [SIZES[0]!] },
];
for (const { pax, sizes } of FITS) {
  test(`a table of ${pax} that fits: the seat strip is as it was, with nothing to scroll`, async ({ page }) => {
    test.setTimeout(240_000);
    const { table, orderId } = await tableWithSeats(pax);
    try {
      await pairAndSignIn(page, MANAGER_PIN);
      await openTable(page, table.name);
      const strip = page.getByRole("group", { name: "Seat for new lines" });
      for (const size of sizes) {
        const label = `${pax} seats at ${size.width}×${size.height}`;
        await page.setViewportSize(size);
        await expect.poll(() => strip.evaluate((el) => el.scrollWidth - el.clientWidth), `${label}: nothing to scroll`).toBe(0);
        const boxes = await strip.getByRole("button").evaluateAll((bs) => bs.map((b) => ({ name: b.getAttribute("aria-label") ?? b.textContent, ...(b.getBoundingClientRect().toJSON() as DOMRect) })));
        expect(boxes.map((b) => b.name)).toEqual(["Shared", ...Array.from({ length: pax }, (_, i) => String(i + 1)), "Add a seat"]);
        // Main's Shared: its word and 12px a side, at most the row's inner width less the label, the other chips and the gaps.
        const shared = await strip.evaluate((el) => {
          const s = getComputedStyle(el);
          const kids = Array.from(el.children) as HTMLElement[];
          const others = kids.filter((k) => k.textContent !== "Shared").reduce((w, k) => w + k.getBoundingClientRect().width, 0);
          const room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - others - parseFloat(s.columnGap) * (kids.length - 1);
          const range = document.createRange();
          range.selectNode(document.createTreeWalker(kids.find((k) => k.textContent === "Shared")!, NodeFilter.SHOW_TEXT).nextNode()!);
          return Math.min(range.getBoundingClientRect().width + 24, room);
        });
        for (const b of boxes) {
          expect(b.width, `${label}: ${b.name} width`).toBeCloseTo(b.name === "Shared" ? shared : 44, 1);
          expect(b.height, `${label}: ${b.name} height`).toBeCloseTo(44, 1);
        }
      }
    } finally {
      await page.setViewportSize({ width: 1180, height: 820 });
      await settleOrder(orderId).catch(() => undefined);
    }
  });
}
