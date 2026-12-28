import type { Page, Request, Route } from "@playwright/test";
import { devLocal, expect, floorTables, freeTable, pairAndSignIn, register, settleOrder, test } from "./fixtures";

/**
 * This station's own writes to one order never race each other (a capture run found '3 bills' then Pre-bill refused
 * with 409 and "The order changed on another station"). A count of bills chosen on Even is sent 250 ms after the tap;
 * Pre-bill, or leaving for Pay, inside that moment sends it first, and the next write waits for it and goes with the
 * version it left; Pay opens only once it has landed, on the new bills. The first write is held on its way to the
 * register and the page's clock is the test's, so the order of the requests never depends on the runner's speed. Runs in Chromium and WebKit.
 */
const MANAGER_PIN = "222222";

test.use({ viewport: { width: 1180, height: 820 } });

type Check = { id: string; label: string; balance: number; allocations: { line_id: string; share: string }[] };
type Order = { id: string; version: number; bill_requested_at: string | null; checks: Check[] };
const getOrder = async (id: string) => (await register<{ data: Order }>("GET", `/v1/orders/${id}`)).data;

/** A dine-in order for two on a free table, with two sent lines. */
async function seatedTable() {
  const { outletId, brandId } = devLocal();
  const products = await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=60");
  const id = (name: string) => products.data.find((p) => p.name === name)!.id;
  const table = await freeTable((await floorTables())[0]!.area_id);
  const order = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
  await register("POST", `/v1/orders/${order.data.id}/lines`, { lines: [id("Mee Goreng"), id("Kopi")].map((product_id) => ({ line_id: crypto.randomUUID(), product_id, quantity: 1 })) });
  await register("POST", `/v1/orders/${order.data.id}/fire`, {});
  return { order: order.data, table };
}

const mode = (page: Page, name: string) => page.getByRole("group", { name: "Split mode" }).getByRole("button", { name, exact: true });

/** Signed in, the order's Bill open on an even split in two, and the page's clock stopped. */
async function evenBill(page: Page, tableName: string) {
  await page.clock.install();
  await pairAndSignIn(page, MANAGER_PIN);
  await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^Table ${tableName},`) }).click();
  await expect(page.getByRole("region", { name: "Order" })).toBeVisible();
  await page.getByRole("button", { name: /^Bill/ }).click();
  await mode(page, "Split equally").click();
  await expect(page.getByRole("region", { name: "Bill 2" })).toContainText("½ share");
  // From here no timer of the page fires until the test moves its clock on.
  await page.clock.pauseAt(Date.now() + 5000);
}

/** The split, pre-bill and payment requests the page sends to the order (dry runs aside), and how each was answered. */
const WRITE = /\/v1\/(orders\/[^/]+\/(checks\/split-even|prebill)|checks\/[^/]+\/payments)$/;
async function holdFirstWrite(page: Page) {
  const writes: { request: Request; name: string; expected: unknown; status?: number }[] = [];
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  let reached = () => {};
  const heldOne = new Promise<void>((r) => (reached = r));
  let seen = 0;
  page.on("response", (r) => {
    const w = writes.find((x) => x.request === r.request());
    if (w) w.status = r.status();
  });
  await page.route(WRITE, async (route: Route) => {
    const req = route.request();
    const body = (req.postDataJSON() ?? {}) as { expected_version?: unknown; dry_run?: boolean };
    if (req.method() !== "POST" || body.dry_run) return route.continue();
    writes.push({ request: req, name: /split-even$/.test(req.url()) ? "split" : /prebill$/.test(req.url()) ? "prebill" : "payment", expected: body.expected_version });
    if (++seen === 1) {
      reached();
      await released;
    }
    await route.continue();
  });
  return { writes, release, heldOne };
}

test("'3 bills' then Pre-bill at once: the split goes first and the pre-bill after it, with no 409 and no notice", async ({ page }) => {
  test.setTimeout(300_000);
  const { order, table } = await seatedTable();
  try {
    await evenBill(page, table.name);
    const before = (await getOrder(order.id)).version;
    const { writes, release, heldOne } = await holdFirstWrite(page);
    await page.getByRole("group", { name: "Number of bills" }).getByRole("button", { name: "3 bills" }).click();
    await page.getByRole("region", { name: "Bill 1" }).getByRole("button", { name: "Print bill" }).click();
    await heldOne;
    // Well past the 250 ms while the first write is still on its way: anything that did not wait its turn goes now.
    await page.clock.runFor(1000);
    release();
    await page.clock.resume();
    await expect(page.getByText(/^(Printing the bill|No receipt printer\. Table marked as asking for the bill\.)$/)).toBeVisible();
    await expect.poll(() => writes.length === 2 && writes.every((w) => w.status !== undefined)).toBe(true);
    expect(writes.map((w) => ({ name: w.name, expected: w.expected, status: w.status }))).toEqual([
      { name: "split", expected: before, status: 200 },
      { name: "prebill", expected: before + 1, status: 200 },
    ]);
    await expect(page.getByText("The order changed on another station")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Bill 3" })).toBeVisible();
    const after = await getOrder(order.id);
    expect(after.checks).toHaveLength(3);
    expect(after.bill_requested_at).not.toBeNull();
  } finally {
    await settleOrder(order.id);
  }
});

test("'3 bills' then Pay at once: Pay opens on the bills the split left, and offers and charges exactly the third", async ({ page }) => {
  test.setTimeout(300_000);
  const { order, table } = await seatedTable();
  try {
    await evenBill(page, table.name);
    const before = (await getOrder(order.id)).version;
    const { writes, release } = await holdFirstWrite(page);
    await page.getByRole("group", { name: "Number of bills" }).getByRole("button", { name: "3 bills" }).click();
    await page.getByRole("region", { name: "Bill 1" }).getByRole("button", { name: /^Pay / }).click();
    // The tap on 3 bills was not lost on the way to Pay: it is on its way.
    await expect.poll(() => writes.map((w) => w.name)).toEqual(["split"]);
    await page.clock.runFor(1000);
    await page.clock.resume();
    // The split lands a moment later: a Pay screen opened before it would show, and charge, the half.
    const landed = new Promise<void>((r) => setTimeout(() => r(release()), 1500));
    await expect(page.getByRole("group", { name: "Payment method" })).toBeVisible();
    await page.getByRole("group", { name: "Payment method" }).getByRole("button", { name: "Card", exact: true }).click();
    const take = page.getByRole("button", { name: /^Charge .+ by Card$/ });
    const shown = Number(((await take.textContent()) ?? "").replace(/[^\d]/g, ""));
    await landed;
    await expect.poll(async () => (await getOrder(order.id)).checks.length).toBe(3);
    const third = (await getOrder(order.id)).checks.find((c) => c.label === "Bill 1")!.balance;
    expect(shown, "the amount Pay offers is the bill's after the split").toBe(third);
    await take.click();
    await expect(page.getByText(/^Paid · Bill 1 · /)).toBeVisible();
    await expect.poll(() => writes.length === 2 && writes.every((w) => w.status !== undefined)).toBe(true);
    expect(writes.map((w) => ({ name: w.name, expected: w.expected, status: w.status }))).toEqual([
      { name: "split", expected: before, status: 200 },
      { name: "payment", expected: before + 1, status: 200 },
    ]);
    expect((writes[1]!.request.postDataJSON() as { amount: number }).amount, "the amount charged is the third").toBe(third);
    await expect(page.getByText("The order changed on another station")).toHaveCount(0);
    const after = await getOrder(order.id);
    expect(after.checks.find((c) => c.label === "Bill 1")!.balance).toBe(0);
    expect(after.checks.filter((c) => c.balance > 0)).toHaveLength(2);
  } finally {
    await settleOrder(order.id);
  }
});
