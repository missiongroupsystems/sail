import type { Page } from "@playwright/test";
import { devLocal, expect, pairAndSignIn, register, test } from "./fixtures";

/**
 * Findings from a hands-on walk of the POS at iPad size (1180 × 820).
 *
 * 1. Split: from an even split, By item puts the lines whole on Bill 1 so a tap moves one to another bill; an empty
 *    bill has nothing to pay and is not counted.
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
