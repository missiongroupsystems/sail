import type { Page } from "@playwright/test";
import { devLocal, expect, pairAndSignIn, register, test } from "./fixtures";

/**
 * Findings from a hands-on walk of the POS at iPad size (1180 × 820).
 *
 * 1. Split: from an even split, By item puts the lines whole on Bill 1 so a tap moves one to another bill; an empty
 *    bill has nothing to pay and is not counted.
 * 2. The section rail shows a long name on two lines, so sections that start alike can be told apart.
 * 3. A tile whose item needs a choice before it is added has a quiet mark after its price.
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
    await expect(mee.locator("svg")).toHaveCount(0);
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
