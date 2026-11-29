import type { Page } from "@playwright/test";
import { devLocal, expect, GUEST, pairAndSignIn, register, test } from "./fixtures";

/**
 * Findings from a hands-on walk of the POS at iPad size (1180 × 820).
 *
 * 1. Split: from an even split, By item puts the lines whole on Bill 1 so a tap moves one to another bill; an empty
 *    bill has nothing to pay and is not counted.
 * 2. The section rail shows a long name on two lines, so sections that start alike can be told apart.
 * 3. A tile whose item needs a choice before it is added has a quiet mark after its price.
 * 4. A group that allows an option several times (a box of four) counts each option with − and +, on the POS and on
 *    the guest's phone, within the option's maximum and the group's.
 */

const MANAGER_PIN = "222222";

async function products(): Promise<Record<string, string>> {
  const p = await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=60");
  return Object.fromEntries(p.data.map((x) => [x.name, x.id]));
}

type Check = { id: string; label: string; status: string; balance: number; allocations: { line_id: string }[] };
type Order = { id: string; status: string; totals: { total: number }; checks: Check[] };
const getOrder = async (id: string) => (await register<{ data: Order }>("GET", `/v1/orders/${id}`)).data;

async function byHand(): Promise<string> {
  const tenders = await register<{ data: { id: string; is_cash: boolean; provider?: string | null }[] }>("GET", "/v1/tender-types");
  return tenders.data.find((t) => !t.is_cash && !t.provider)!.id;
}

async function payAll(orderId: string) {
  const tender = await byHand();
  for (const c of (await getOrder(orderId)).checks.filter((x) => x.balance > 0)) await register("POST", `/v1/checks/${c.id}/payments`, { payment_id: crypto.randomUUID(), tender_type_id: tender, amount: c.balance });
}

async function bumpAll(orderId: string) {
  const tickets = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${devLocal().outletId}/kitchen-tickets`);
  for (const t of tickets.data.filter((x) => x.order_id === orderId)) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {}).catch(() => undefined);
}

/** Leave nothing behind: the order paid by hand (or cancelled when empty), its tickets bumped. */
async function settle(orderId: string) {
  const o = await getOrder(orderId);
  if (o.status !== "completed" && o.status !== "cancelled") {
    if (o.totals.total === 0) await register("POST", `/v1/orders/${orderId}/cancel`, { reason: "Test over" }).catch(() => undefined);
    else await payAll(orderId);
  }
  await bumpAll(orderId);
}

/** A dine-in order for two on a free table of the first area, with sent lines. */
async function seatedTable(lines: { product_id: string; quantity: number }[]) {
  const { outletId, brandId } = devLocal();
  const floor = await register<{ data: { tables: { id: string; name: string; area_id: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
  const area = floor.data.tables[0]!.area_id;
  const table = floor.data.tables.find((t) => !t.order && t.area_id === area) ?? floor.data.tables.find((t) => !t.order)!;
  const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
  await register("POST", `/v1/orders/${order.data.id}/lines`, { lines: lines.map((l) => ({ line_id: crypto.randomUUID(), ...l })) });
  await register("POST", `/v1/orders/${order.data.id}/fire`, {});
  return { order: order.data, table };
}

async function openBill(page: Page, tableName: string) {
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^Table ${tableName},`) }).click();
  await expect(page.getByRole("region", { name: "Order" })).toBeVisible();
  await page.getByRole("button", { name: /^Bill/ }).click();
  await expect(page.getByRole("group", { name: "Split mode" })).toBeVisible();
}

const mode = (page: Page, name: string) => page.getByRole("group", { name: "Split mode" }).getByRole("button", { name, exact: true });

test.use({ viewport: { width: 1180, height: 820 } });

test("1: from Even, By item puts every line whole on Bill 1 and a tap moves one to Bill 2; an empty bill has no Pay and is not counted, and is gone once the order is paid", async ({ page }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Mee Goreng"]!, quantity: 1 }, { product_id: ids["Kopi"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await openBill(page, table.name);
    const bill1 = page.getByRole("region", { name: "Bill 1" });
    const bill2 = page.getByRole("region", { name: "Bill 2" });
    const lines = page.getByRole("region", { name: "Lines" });

    await mode(page, "Even").click();
    await expect(bill2).toContainText("½ share");
    await mode(page, "By item").click();
    // Every line is whole on Bill 1; Bill 2 waits, empty.
    await expect(lines.getByRole("button", { name: /Kopi/ })).toContainText("Bill 1");
    await expect(lines.getByRole("button", { name: /Mee Goreng/ })).toContainText("Bill 1");
    await expect(bill2).toContainText("Nothing on this bill yet.");
    // An empty bill has nothing to pay or print, and is not counted.
    await expect(bill2.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
    await expect(bill2.getByRole("button", { name: "Pre-bill" })).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Order total" })).toContainText("across 1 bill");
    // Tap a line, then the bill: it moves.
    await lines.getByRole("button", { name: /Kopi/ }).click();
    await page.getByRole("button", { name: "Bill 2, move the selected line here" }).click();
    await expect(bill2).toContainText("Kopi");
    await expect(bill1).not.toContainText("Kopi");
    await expect(bill2.getByRole("button", { name: /^Pay/ })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Order total" })).toContainText("across 2 bills");

    // One bill, then By item: an empty Bill 2 again, with nothing to pay.
    await mode(page, "One bill").click();
    await expect(bill2).toHaveCount(0);
    await mode(page, "By item").click();
    await expect(bill2).toContainText("Nothing on this bill yet.");
    await expect(bill2.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Order total" })).toContainText("across 1 bill");

    // Paid on Bill 1, the order closes with one bill: the empty one is not recorded as paid at 0.
    await payAll(order.id);
    const done = await getOrder(order.id);
    expect(done.status).toBe("completed");
    expect(done.checks.map((c) => [c.label, c.status])).toEqual([["Bill 1", "paid"]]);
  } finally {
    await settle(order.id);
  }
});

test("1: a count of bills chosen on Even and then By item at once: the bills stay as By item made them", async ({ page }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Mee Goreng"]!, quantity: 1 }, { product_id: ids["Kopi"]!, quantity: 1 }]);
  try {
    // The page's clock is the test's: the count chosen on Even waits for it, however slow the runner is.
    await page.clock.install();
    await pairAndSignIn(page, MANAGER_PIN);
    await openBill(page, table.name);
    await mode(page, "Even").click();
    await expect(page.getByRole("region", { name: "Bill 2" })).toContainText("½ share");
    await page.clock.pauseAt(Date.now() + 2000);
    // 3 bills is sent a moment after the tap (the clock is stopped); By item comes first.
    await page.getByRole("group", { name: "Number of bills" }).getByRole("button", { name: "3 bills" }).click();
    await mode(page, "By item").click();
    await expect(page.getByRole("region", { name: "Bill 2" })).toContainText("Nothing on this bill yet.");
    // Well past the moment: no even split came after it.
    await page.clock.runFor(2000);
    await page.clock.resume();
    await expect(mode(page, "By item")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("region", { name: "Bill 3" })).toHaveCount(0);
    expect((await getOrder(order.id)).checks.map((c) => c.allocations.length)).toEqual([2, 0]);
  } finally {
    await settle(order.id);
  }
});

type LayoutPage = { id: string; name: string; tiles: unknown[] };

/** Two pages whose names start with the same words, added to the demo POS layout for the test and taken off after it. */
async function withLongSections(ids: Record<string, string>, run: (names: string[]) => Promise<void>) {
  const layouts = await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/layouts");
  const layout = layouts.data.find((l) => l.brand_id === devLocal().brandId)!;
  const before = (await register<{ data: { pages: LayoutPage[] } }>("GET", `/v1/layouts/${layout.id}`)).data.pages;
  const names = ["Weekend specials grill", "Weekend specials wok", "Weekend specials from the charcoal grill"];
  const tile = (id: string, label: string, product: string) => ({ id, kind: "product", label, product_id: ids[product]!, color: "stone", access_level: "everyone" });
  const added = [
    { id: "walk-grill", name: names[0]!, tiles: [tile("walk-g1", "Otah", "Otah")] },
    { id: "walk-wok", name: names[1]!, tiles: [tile("walk-w1", "Mee Goreng", "Mee Goreng")] },
    { id: "walk-long", name: names[2]!, tiles: [tile("walk-l1", "Laksa", "Laksa")] },
  ];
  await register("PATCH", `/v1/layouts/${layout.id}`, { pages: [...before, ...added] });
  try {
    await run(names);
  } finally {
    await register("PATCH", `/v1/layouts/${layout.id}`, { pages: before });
  }
}

test("2: the section rail wraps a long name onto a second line (then cuts it), and every row keeps the same height", async ({ page }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Kopi"]!, quantity: 1 }]);
  try {
    await withLongSections(ids, async (names) => {
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).click();
      const rail = page.getByRole("navigation", { name: "Menu sections" });
      const layout = async (name: string) => {
        const row = rail.getByRole("button", { name, exact: true });
        await expect(row).toBeVisible();
        return row.locator("span").first().evaluate((el) => {
          const lh = parseFloat(getComputedStyle(el).lineHeight);
          return { lines: Math.round(el.getBoundingClientRect().height / lh), clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
        });
      };
      // Two names that start alike are shown whole, on two lines, so they can be told apart.
      for (const name of names.slice(0, 2)) expect(await layout(name), name).toEqual({ lines: 2, clipped: false });
      // A name longer than two lines is cut at the end of the second.
      expect(await layout(names[2]!)).toEqual({ lines: 2, clipped: true });
      // Rows stay one height: a two-line name fits the row a one-line name has.
      const heights = await rail.getByRole("button").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights), JSON.stringify(heights)).toEqual(new Set([48]));
    });
  } finally {
    await settle(order.id);
  }
});

test("3: a tile whose item needs a choice has a quiet mark after its price; one with only optional choices has none", async ({ page }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Kopi"]!, quantity: 1 }]);
  try {
    await pairAndSignIn(page, MANAGER_PIN);
    await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).click();
    const grid = page.getByRole("list", { name: "Mains" });
    // Laksa asks for a protein; Mee Goreng's spice is optional.
    const laksa = grid.getByRole("button", { name: /^Laksa,/ });
    const mee = grid.getByRole("button", { name: /^Mee Goreng,/ });
    await expect(laksa).toHaveAccessibleName(/needs a choice/);
    await expect(laksa.locator("svg.lucide-ellipsis")).toBeVisible();
    await expect(mee).not.toHaveAccessibleName(/needs a choice/);
    await expect(mee.locator("svg.lucide-ellipsis")).toHaveCount(0);
    // The mark sits in the foot, beside the price, in the quietest ink.
    const [price, mark] = await Promise.all([laksa.getByText(/\$/).boundingBox(), laksa.locator("svg.lucide-ellipsis").boundingBox()]);
    expect(Math.abs(price!.y + price!.height / 2 - (mark!.y + mark!.height / 2))).toBeLessThan(3);
    expect(mark!.x).toBeGreaterThan(price!.x + price!.width);
    await laksa.click();
    await expect(page.getByRole("dialog", { name: "Laksa" })).toBeVisible();
  } finally {
    await settle(order.id);
  }
});

/** A box of four kueh: choose four, each flavour up to three times. On the demo menu and the POS layout's Sides page for the test. */
async function withKuehBox(run: () => Promise<void>) {
  const flavours = ["Ondeh ondeh", "Kueh lapis", "Pandan"];
  const opts: string[] = [];
  for (const name of flavours) opts.push((await register<{ data: { id: string } }>("POST", "/v1/products", { name, price: 0, kind: "component" })).data.id);
  const group = await register<{ data: { id: string } }>("POST", "/v1/modifier-groups", { name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: opts.map((product_id) => ({ product_id })) });
  const box = await register<{ data: { id: string } }>("POST", "/v1/products", { name: "Kueh box of four", price: 800, modifier_group_ids: [group.data.id] });
  const menus = await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/menus");
  const menu = menus.data.find((m) => m.brand_id === devLocal().brandId)!;
  type Sec = { id: string; name: string; parent_id: string | null; sort: number; items: { product_id: string; sort: number }[] };
  const sections = (await register<{ data: { sections: Sec[] } }>("GET", `/v1/menus/${menu.id}`)).data.sections.map((x) => ({ id: x.id, name: x.name, parent_id: x.parent_id, sort: x.sort, items: x.items.map((i) => ({ product_id: i.product_id, sort: i.sort })) }));
  const withBox = sections.map((x) => (x.name === "Sides" ? { ...x, items: [...x.items, { product_id: box.data.id, sort: 99 }] } : x));
  await register("PATCH", `/v1/menus/${menu.id}`, { sections: withBox });
  const layouts = await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/layouts");
  const layout = layouts.data.find((l) => l.brand_id === devLocal().brandId)!;
  const pages = (await register<{ data: { pages: { id: string; name: string; tiles: unknown[] }[] } }>("GET", `/v1/layouts/${layout.id}`)).data.pages;
  const tile = { id: "walk-box", kind: "product", label: "Kueh box of four", product_id: box.data.id, color: "olive", access_level: "everyone" };
  await register("PATCH", `/v1/layouts/${layout.id}`, { pages: pages.map((pg) => (pg.id === "sides" ? { ...pg, tiles: [...pg.tiles, tile] } : pg)) });
  try {
    await run();
  } finally {
    await register("PATCH", `/v1/layouts/${layout.id}`, { pages });
    await register("PATCH", `/v1/menus/${menu.id}`, { sections });
    await register("PATCH", `/v1/products/${box.data.id}`, { archived: true });
  }
}

test("4: a box of four on the POS: − and + per flavour, each up to its maximum and the box's four, and the line keeps the counts", async ({ page }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Kopi"]!, quantity: 1 }]);
  try {
    await withKuehBox(async () => {
      await pairAndSignIn(page, MANAGER_PIN);
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).click();
      await page.getByRole("navigation", { name: "Menu sections" }).getByRole("button", { name: "Sides", exact: true }).click();
      await page.getByRole("button", { name: /^Kueh box of four,/ }).click();
      const sheet = page.getByRole("dialog", { name: "Kueh box of four" });
      const flavour = (name: string) => sheet.getByRole("group", { name, exact: true });
      const more = (name: string) => flavour(name).getByRole("button", { name: `One more ${name}` });
      await expect(sheet.getByRole("button", { name: "Choose 4: Flavours" })).toBeDisabled();
      // A tap on the name adds one, as + does.
      await flavour("Ondeh ondeh").getByText("Ondeh ondeh", { exact: true }).click();
      await expect(flavour("Ondeh ondeh").getByRole("status")).toHaveText("1");
      // From the keyboard: + to the most, and focus stays on it there.
      await more("Ondeh ondeh").focus();
      for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
      // Three is the most of one flavour.
      await expect(more("Ondeh ondeh")).toBeDisabled();
      await expect(more("Ondeh ondeh")).toBeFocused();
      await expect(flavour("Ondeh ondeh").getByRole("status")).toHaveText("3");
      await expect(sheet.getByRole("button", { name: "Choose 1 more: Flavours" })).toBeDisabled();
      await more("Pandan").click();
      // Four in the box: no flavour can take another.
      for (const name of ["Ondeh ondeh", "Kueh lapis", "Pandan"]) await expect(more(name)).toBeDisabled();
      await flavour("Ondeh ondeh").getByRole("button", { name: "One fewer Ondeh ondeh" }).click();
      await more("Kueh lapis").click();
      await sheet.getByRole("button", { name: "Add Kueh box of four" }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByRole("region", { name: "Order" })).toContainText("2× Ondeh ondeh");
      // The register keeps the counts.
      const counts = async () => {
        const after = (await getOrder(order.id)) as unknown as { lines: { name: string; modifiers: { name: string; quantity: number }[] }[] };
        return after.lines.find((l) => l.name === "Kueh box of four")?.modifiers.map((m) => `${m.name} ${m.quantity}`).sort() ?? null;
      };
      // The counts, in any order.
      await expect.poll(counts).toEqual(["Kueh lapis 1", "Ondeh ondeh 2", "Pandan 1"]);
    });
  } finally {
    await settle(order.id);
  }
});

test("4: a box of four on the guest's phone: a flavour taken three times counts three towards the four", async ({ browser, watch }) => {
  test.setTimeout(300_000);
  const ids = await products();
  const { order, table } = await seatedTable([{ product_id: ids["Kopi"]!, quantity: 1 }]);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  watch.attach(phone);
  try {
    await withKuehBox(async () => {
      const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
      await phone.goto(`${GUEST}/t/${qr.data.url.split("/t/")[1]!}`);
      await phone.getByRole("button", { name: /^Kueh box of four,/ }).click();
      const sheet = phone.getByRole("dialog", { name: "Kueh box of four" });
      await sheet.getByText("Ondeh ondeh", { exact: true }).click();
      const increase = sheet.getByRole("button", { name: "Increase ondeh ondeh" });
      await increase.click();
      await increase.click();
      // Three is the most of one flavour.
      await expect(increase).toBeDisabled();
      // Three of the four are chosen: one more to go (not three more, as if one flavour were one choice).
      await expect(sheet.getByText("Choose 1 more: Flavours")).toBeVisible();
      await sheet.getByText("Pandan", { exact: true }).click();
      // Four in the box: the last flavour cannot be added, and Pandan cannot go up.
      await expect(sheet.getByRole("checkbox", { name: /^Kueh lapis/ })).toBeDisabled();
      await expect(sheet.getByRole("button", { name: "Increase pandan" })).toBeDisabled();
      await sheet.getByRole("button", { name: /^Add to order/ }).click();
      await expect(sheet).toBeHidden();
      await phone.getByRole("button", { name: /^View your order, 1 item/ }).click();
      await expect(phone.getByText("3× Ondeh ondeh")).toBeVisible();
    });
  } finally {
    await phone.close();
    await settle(order.id);
  }
});
