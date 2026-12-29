import type { Page } from "@playwright/test";
import { API, devLocal, expect, freeTable, pairAndSignIn, register, settleOrder, test } from "./fixtures";

const MANAGER_PIN = "222222"; // Mia Manager (dev seed): sends, holds and moves lines without asking anyone

test.use({ viewport: { width: 1180, height: 820 } });

type Settings = { course_names: string[]; kitchen_warn_minutes: number; kitchen_late_minutes: number };
type Product = { id: string; name: string; default_course_no: number | null };
type Snapshot = { id: string; order_type: string; lines: { id: string; name: string; status: string; quantity: number; course_no?: number | null }[]; courses?: { course_no: number; state: string; counts: Record<string, number> }[] };

/**
 * Courses on the POS order screen, at the iPad's 1180×820: a table orders a Starter, a Main, a Dessert and a drink;
 * the Starters' ⋯ "Send and hold the rest"; another Main joins the held Mains, held; the dessert moves to Mains before Mains is sent, with an Undo; a course is
 * held and released; a Starter added after the Starters went is marked New, and the Starters go late by the kitchen's
 * own minutes with it not sent (Late with Send), say why on the Floor's Now panel, and clear once bumped; a guest's QR
 * round names its courses and is accepted with hold; and a takeaway order, and the table once courses are off, show
 * the order sheet as it was before courses.
 */
test.describe("courses on the POS order screen", () => {
  const { outletId, brandId } = devLocal();
  const PRODUCTS = { starter: "Popiah", main: "Hokkien Mee", dessert: "Otah", drink: "Canned drink" } as const;
  let before: { settings: Settings; products: Product[] } | null = null;
  const orders: string[] = [];
  let tableId: string | null = null;

  test.beforeAll(async () => {
    const merchant = await register<{ data: { settings: Settings } }>("GET", "/v1/merchant");
    const products = (await register<{ data: Product[] }>("GET", "/v1/products?limit=100")).data.filter((p) => (Object.values(PRODUCTS) as string[]).includes(p.name));
    if (products.length !== 4) throw new Error(`The demo menu is missing one of ${Object.values(PRODUCTS).join(", ")}`);
    const { course_names, kitchen_warn_minutes, kitchen_late_minutes } = merchant.data.settings;
    expect(course_names, "the demo merchant starts with courses off").toEqual([]);
    before = { settings: { course_names, kitchen_warn_minutes, kitchen_late_minutes }, products };
  });

  /**
   * Every later spec shares this merchant and its floor. Each order the test opened is settled however the test ended
   * (a waiting QR round rejected, the rest sent, paid by hand, its tickets bumped), before the tables fixture checks
   * that no table is left occupied.
   */
  test.afterEach(async () => {
    // An order opened on the test's table that the test never got to note is settled too.
    const open = tableId ? (await register<{ data: { tables: { id: string; order: { id: string } | null }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)?.order?.id : undefined;
    if (open && !orders.includes(open)) orders.push(open);
    for (const id of orders.splice(0)) await settleOrder(id);
  });

  /**
   * Then everything else the test changed goes back however it ended: the products' default courses and the kitchen's
   * minutes as found, courses off, and the table checked free. Each step is tried; any failure is said.
   */
  test.afterAll(async () => {
    const failed: string[] = [];
    const attempt = async (step: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (e) {
        failed.push(`${step}: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    const found = before;
    if (found) {
      for (const p of found.products) await attempt(`put back ${p.name}'s default course`, () => register("PATCH", `/v1/products/${p.id}`, { default_course_no: p.default_course_no }));
      await attempt("put back the kitchen's minutes", () => register("PATCH", "/v1/merchant/settings", { kitchen_warn_minutes: found.settings.kitchen_warn_minutes, kitchen_late_minutes: found.settings.kitchen_late_minutes }));
    }
    await attempt("turn courses off", () => register("PATCH", "/v1/merchant/settings", { course_names: found?.settings.course_names ?? [] }));
    await attempt("check courses are off and the minutes are back", async () => {
      const s = (await register<{ data: { settings: Settings } }>("GET", "/v1/merchant")).data.settings;
      if (s.course_names.length) throw new Error(`Courses are still on (${s.course_names.join(", ")}): every spec after this one would run with them`);
      if (found && (s.kitchen_warn_minutes !== found.settings.kitchen_warn_minutes || s.kitchen_late_minutes !== found.settings.kitchen_late_minutes)) throw new Error(`The kitchen's minutes are ${s.kitchen_warn_minutes} and ${s.kitchen_late_minutes}`);
    });
    await attempt("check the table is free", async () => {
      if (!tableId) return;
      const floor = await register<{ data: { tables: { id: string; status: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
      const t = floor.data.tables.find((x) => x.id === tableId);
      if (t?.order) throw new Error(`The test's table is still ${t.status}`);
    });
    if (failed.length) throw new Error(`The POS courses test's cleanup failed:\n${failed.join("\n")}`);
  });

  /** Both iPad orientations: landscape 1180×820 and portrait 820×1180, back to landscape after. */
  async function shots(page: Page, name: string, open?: () => Promise<unknown>) {
    for (const [width, height] of [
      [1180, 820],
      [820, 1180],
    ] as const) {
      await page.setViewportSize({ width, height });
      // No row left in its hover look from the last tap.
      await page.mouse.move(400, 700);
      await page.waitForTimeout(400);
      if (open) await open();
      // Each shot once its animations have settled (a menu rising in, a line sliding in, the dock's pending spinner aside).
      await page.waitForTimeout(300);
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
      await page.screenshot({ path: test.info().outputPath(`${name}-${width}x${height}.png`) });
      if (open) await page.keyboard.press("Escape");
    }
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.waitForTimeout(300);
  }

  /**
   * Once the page holds still: its finite animations done (a line sliding in, a menu rising) and no scroll box moving
   * across two frames. On a production build the next read comes milliseconds after the change that started them.
   */
  async function still(page: Page) {
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)));
      const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
      const positions = () => Array.from(document.querySelectorAll<HTMLElement>(".overflow-y-auto"), (el) => el.scrollTop).join(",");
      for (let last = positions(), n = 0; n < 120; n++) {
        await frame();
        await frame();
        const now = positions();
        if (now === last) return;
        last = now;
      }
      throw new Error("The page's lists were still scrolling after 120 frames");
    });
  }

  /** Nothing in the order sheet is cut off or hidden past its edge, and the dock is one row. */
  async function fits(page: Page) {
    await still(page);
    const report = await page.evaluate(() => {
      const sheet = document.querySelector('section[aria-label="Order"]')!;
      const box = sheet.getBoundingClientRect();
      const out: string[] = [];
      for (const el of Array.from(sheet.querySelectorAll<HTMLElement>("button, [role=group] span"))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.right > box.right + 0.5 || r.left < box.left - 0.5) out.push(`${el.textContent?.trim()} is past the sheet's edge`);
      }
      const dock = sheet.querySelector<HTMLElement>('[role="toolbar"][aria-label="Order actions"]')!;
      const tops = new Set(Array.from(dock.querySelectorAll("button")).map((b) => Math.round(b.getBoundingClientRect().top)));
      if (tops.size > 1) out.push(`the dock wraps onto ${tops.size} rows`);
      return out;
    });
    expect(report).toEqual([]);
  }

  test("a table's courses: send Starters and hold the rest, move a dessert, send Mains, hold and release, a new Starter, Late on the order and the Floor, a QR round with hold, then takeaway and courses off", async ({ page }) => {
    test.setTimeout(900_000);
    const found = before!;
    const id = (name: string) => found.products.find((p) => p.name === name)!.id;
    const order = page.getByRole("region", { name: "Order" });
    const course = (name: string) => order.getByRole("group", { name, exact: true });
    const more = (name: string) => order.getByRole("button", { name: `More for ${name}`, exact: true });
    const menuItems = () => page.getByRole("menuitem");
    const search = page.getByPlaceholder("Search the menu");
    const go = (to: "Floor" | "Orders") => page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: to, exact: true }).click();
    const add = async (name: string) => {
      await search.fill(name);
      await page.getByRole("button", { name: new RegExp(`^${name.replace(/[()]/g, "\\$&")},`) }).click();
      await search.fill("");
    };
    let orderId = "";

    await test.step("courses Starters, Mains and Desserts, with a default for each product; the kitchen's late minutes made short", async () => {
      await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", "Mains", "Desserts"], kitchen_warn_minutes: 1, kitchen_late_minutes: 2 });
      await register("PATCH", `/v1/products/${id(PRODUCTS.starter)}`, { default_course_no: 1 });
      await register("PATCH", `/v1/products/${id(PRODUCTS.main)}`, { default_course_no: 2 });
      await register("PATCH", `/v1/products/${id(PRODUCTS.dessert)}`, { default_course_no: 3 });
      await register("PATCH", `/v1/products/${id(PRODUCTS.drink)}`, { default_course_no: null });
    });

    await test.step("seat a free table and add a Starter, a Main, a Dessert and a drink: each lands under its course", async () => {
      await pairAndSignIn(page, MANAGER_PIN);
      await go("Floor");
      // A free table in the area the Floor opens on, so its button is on screen.
      const table = await freeTable(undefined, { inArea: true });
      tableId = table.id;
      await page.getByRole("button", { name: new RegExp(`^Table ${table.name}, Free`) }).click();
      await page.getByRole("button", { name: "2 guests", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
      orderId = await expect
        .poll(async () => (await register<{ data: { tables: { id: string; order: { id: string } | null }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)?.order?.id ?? "")
        .not.toBe("")
        .then(async () => (await register<{ data: { tables: { id: string; order: { id: string } | null }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)!.order!.id);
      orders.push(orderId);
      for (const p of [PRODUCTS.starter, PRODUCTS.main, PRODUCTS.dessert, PRODUCTS.drink]) await add(p);
      await expect(page.getByRole("button", { name: "Send 4 to kitchen" })).toBeVisible();
      for (const c of ["Starters", "Mains", "Desserts"]) await expect(course(c)).toContainText("Not sent");
      await expect(course("Starters").getByRole("button", { name: /Popiah/ })).toBeVisible();
      await expect(course("Mains").getByRole("button", { name: /Hokkien Mee/ })).toBeVisible();
      await expect(course("Desserts").getByRole("button", { name: /Otah/ })).toBeVisible();
      // The drink has no course: under the order's own New header, above the courses.
      await expect(order.getByRole("group").getByRole("button", { name: /Canned drink/ })).toHaveCount(0);
      await expect(order.getByText("To send", { exact: true })).toHaveCount(1);
      // The dock is the dock without courses: Hold first.
      await expect(page.getByRole("toolbar", { name: "Order actions" }).getByRole("button")).toHaveText(["Hold", "Discount", "Bill", /^Send 4/]);
      await fits(page);
      await shots(page, "grouped-not-sent");
    });

    await test.step("the Starters' ⋯ menu: 'Send and hold the rest' sends the Starters and the drink and holds Mains and Desserts", async () => {
      // Only the first course to send offers it; Mains and Desserts offer Hold alone.
      await more("Mains").click();
      await expect(menuItems()).toHaveText(["Hold for later"]);
      await page.keyboard.press("Escape");
      await shots(page, "menu-first-course", async () => {
        await more("Starters").click();
        await expect(menuItems()).toHaveText(["Send and hold the rest", "Hold for later"]);
      });
      const fired = page.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/fire`) && r.method() === "POST");
      await more("Starters").click();
      await page.getByRole("menuitem", { name: "Send and hold the rest" }).click();
      expect((await fired).postDataJSON()).toMatchObject({ course_no: 1, hold_later: true });
      await expect(course("Starters")).toContainText("Sent");
      await expect(course("Mains")).toContainText("Held");
      await expect(course("Desserts")).toContainText("Held");
      // A sent course has nothing to send or hold: no Send and no ⋯.
      await expect(course("Starters").getByRole("button", { name: /^(Send|More for) / })).toHaveCount(0);
      const snap = (await register<{ data: Snapshot }>("GET", `/v1/orders/${orderId}`)).data;
      expect(Object.fromEntries(snap.lines.map((l) => [l.name, l.status]))).toEqual({ Popiah: "fired", "Hokkien Mee": "held", Otah: "held", "Canned drink": "fired" });
      // A held line under a Held header says Held on the line too, as a held line with no course does.
      await expect(course("Mains").getByText("Held", { exact: true })).toHaveCount(2);
      await fits(page);
      await shots(page, "grouped-sent-held");
      // A held course that is now the first to send: send it and hold the rest. No Release: its own Send fires it.
      await shots(page, "menu-held-course", async () => {
        await more("Mains").click();
        await expect(menuItems()).toHaveText(["Send and hold the rest"]);
      });
    });

    await test.step("another Main added while Mains are held joins them held: the held line of it goes to 2 from the tap, no Send on the dock", async () => {
      const toolbar = page.getByRole("toolbar", { name: "Order actions" });
      const added = page.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/lines`) && r.method() === "POST");
      const answered = page.waitForResponse((r) => r.url().endsWith(`/v1/orders/${orderId}/lines`) && r.request().method() === "POST");
      await add(PRODUCTS.main);
      // The register decides: the request leaves hold out, and a line that joins a held course starts held.
      expect((await added).postDataJSON().lines[0]).not.toHaveProperty("hold");
      // The same item, held as the new one would be: one line of 2, not a second line.
      await expect(course("Mains").getByRole("button", { name: /Hokkien Mee/ })).toHaveCount(1);
      await expect(course("Mains").getByRole("button", { name: /^2 Hokkien Mee/ })).toBeVisible();
      await expect(course("Mains")).toContainText("Held");
      await expect(course("Mains")).not.toContainText("Not sent");
      expect((await answered).ok()).toBe(true);
      await expect(course("Mains")).toContainText("Held");
      await expect(course("Mains")).not.toContainText("Not sent");
      // Nothing new to send alone: the dock is the dock of an order whose unsent lines are all held.
      await expect(toolbar.getByRole("button", { name: /^Send \d/ })).toHaveCount(0);
      await expect(toolbar.getByRole("button")).toHaveText(["Discount", "Bill", /^Pay /]);
      const snap = (await register<{ data: Snapshot }>("GET", `/v1/orders/${orderId}`)).data;
      expect(snap.lines.filter((l) => l.name === PRODUCTS.main).map((l) => [l.status, l.quantity])).toEqual([["held", 2]]);
      expect(snap.courses!.find((c) => c.course_no === 2)!.counts).toMatchObject({ pending: 0, held: 1 });
      await fits(page);
    });

    await test.step("before Mains goes, the dessert moves to Mains in its line sheet; a sent line shows its course, read-only", async () => {
      await course("Starters").getByRole("button", { name: /Popiah/ }).click();
      const sent = page.getByRole("dialog", { name: "Popiah" });
      await expect(sent.getByText("Starters", { exact: true })).toBeVisible();
      await expect(sent.getByRole("group", { name: "Course" })).toHaveCount(0);
      await shots(page, "line-sheet-sent-course");
      await page.keyboard.press("Escape");
      await expect(sent).toBeHidden();
      await course("Desserts").getByRole("button", { name: /Otah/ }).click();
      const sheet = page.getByRole("dialog", { name: "Otah" });
      const picker = sheet.getByRole("group", { name: "Course" });
      await expect(picker.getByRole("button", { name: "Desserts" })).toHaveAttribute("aria-pressed", "true");
      await expect(picker.getByRole("button")).toHaveText(["No course", "Starters", "Mains", "Desserts"]);
      await picker.getByRole("button", { name: "Mains" }).click();
      await shots(page, "line-sheet-course-picker");
      const patched = page.waitForRequest((r) => r.url().includes(`/v1/orders/${orderId}/lines/`) && r.method() === "PATCH");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      expect((await patched).postDataJSON()).toMatchObject({ course_no: 2 });
      await expect(sheet).toBeHidden();
      await expect(course("Desserts")).toHaveCount(0);
      await expect(course("Mains").getByRole("button", { name: /Otah/ })).toBeVisible();
      // The move leaves an Undo that names it; Undo puts the dessert back, and the move is made again.
      await expect(page.getByText("Moved Otah to Mains")).toBeVisible();
      const undone = page.waitForRequest((r) => r.url().includes(`/v1/orders/${orderId}/lines/`) && r.method() === "PATCH");
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      expect((await undone).postDataJSON()).toMatchObject({ course_no: 3 });
      await expect(course("Desserts").getByRole("button", { name: /Otah/ })).toBeVisible();
      await course("Desserts").getByRole("button", { name: /Otah/ }).click();
      await sheet.getByRole("group", { name: "Course" }).getByRole("button", { name: "Mains" }).click();
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      await expect(course("Mains").getByRole("button", { name: /Otah/ })).toBeVisible();
    });

    await test.step("Send on the held Mains header sends the Mains, the moved dessert with them", async () => {
      const fired = page.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/fire`) && r.method() === "POST");
      await order.getByRole("button", { name: "Send Mains" }).click();
      expect((await fired).postDataJSON()).toMatchObject({ course_no: 2 });
      expect((await fired).postDataJSON()).not.toHaveProperty("hold_later");
      await expect(course("Mains")).toContainText("Sent");
      await expect(order.getByRole("button", { name: /^Send Mains$/ })).toHaveCount(0);
    });

    await test.step("another dessert lands under Desserts; its header holds it, and held alone it has Send and no ⋯", async () => {
      await add(PRODUCTS.dessert);
      await expect(course("Desserts")).toContainText("Not sent");
      const posted = (path: string) => page.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/courses/3/${path}`) && r.method() === "POST");
      const req = posted("hold");
      await more("Desserts").click();
      await expect(menuItems()).toHaveText(["Hold for later"]);
      await page.getByRole("menuitem", { name: "Hold for later", exact: true }).click();
      await req;
      await expect(course("Desserts")).toContainText("Held");
      await fits(page);
      await shots(page, "grouped-held-course");
      // Held alone: its Send sends it, so there is no ⋯ and no Release.
      await expect(more("Desserts")).toHaveCount(0);
      await expect(order.getByRole("button", { name: "Send Desserts" })).toBeVisible();
      // Back to not sent through the register, for the steps that follow.
      await register("POST", `/v1/orders/${orderId}/courses/3/release`, {});
      await expect(course("Desserts")).toContainText("Not sent");
      // Sent courses have nothing to hold: no menu.
      await expect(more("Starters")).toHaveCount(0);
    });

    await test.step("a second Starter added after the Starters went: the course offers Send, the new line under To send", async () => {
      await add(PRODUCTS.starter);
      // The To send header over the new line says it; the course's pill does not repeat it.
      await expect(course("Starters")).not.toContainText("Not sent");
      await expect(course("Starters").getByRole("button", { name: /Popiah/ })).toHaveCount(2);
      await expect(course("Starters").getByText("To send", { exact: true })).toBeVisible();
      await expect(order.getByRole("button", { name: "Send Starters" })).toBeVisible();
      await fits(page);
      await shots(page, "unsent-line-in-sent-course");
    });

    await test.step("the Starters, partly sent more than the kitchen's late minutes ago and not bumped, read Late with their Send; the Floor says why", async () => {
      // Late though the course reads Not sent: its first Starter went long ago and is not ready. Late takes the pill's
      // place; Send stays for the new Starter.
      await expect(course("Starters")).toContainText("Late", { timeout: 200_000 });
      await expect(course("Starters")).not.toContainText("Not sent");
      await expect(order.getByRole("button", { name: "Send Starters" })).toBeVisible();
      // A course with nothing sent is never late.
      await expect(course("Desserts")).toContainText("Not sent");
      await fits(page);
      await shots(page, "late-partly-sent");
      await go("Floor");
      const mine = (await register<{ data: { tables: { id: string; name: string }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)!;
      await expect(page.getByRole("button", { name: new RegExp(`^Table ${mine.name}, .*needs you$`) })).toBeVisible({ timeout: 70_000 });
      // The Waiting panel says why, in its own rows and count.
      const now = page.getByRole("complementary", { name: "Waiting" });
      await expect(now.getByText(`Table ${mine.name} · Starters late`, { exact: true })).toBeVisible();
      // The count reads "N waiting" to a screen reader; only the number shows.
      await expect(now.locator("header").getByText(/^\d+ waiting$/)).toBeVisible();
      await shots(page, "floor-now-late");
      // Opening the order from the row: the late course is brought into view. A round of drinks, sent, sits above the
      // courses (lines with no course come first), so the Starters start below the sheet's fold and only a scroll shows them.
      const drinks = Array.from({ length: 14 }, () => crypto.randomUUID());
      await register("POST", `/v1/orders/${orderId}/lines`, { lines: drinks.map((line_id) => ({ line_id, product_id: id(PRODUCTS.drink), quantity: 1 })) });
      await register("POST", `/v1/orders/${orderId}/fire`, { line_ids: drinks });
      await now.locator("li").filter({ hasText: `Table ${mine.name} · Starters late` }).getByRole("button", { name: "View" }).click();
      await expect(course("Starters")).toBeInViewport();
      // Read once the list holds still (a second read of the order can bring the course into view again), in one go:
      // the Starters' header is inside the list's visible box, the list was scrolled to show it, and at the list's top
      // the Starters would be out of sight.
      await still(page);
      const view = await order.locator(".overflow-y-auto").first().evaluate((el) => {
        const box = el.getBoundingClientRect();
        const starters = el.querySelector<HTMLElement>('[role="group"][aria-label="Starters"]')!.getBoundingClientRect();
        return { scrolled: el.scrollTop, inside: starters.top >= box.top - 0.5 && starters.top < box.bottom, belowFoldAtTop: starters.top - box.top + el.scrollTop > el.clientHeight };
      });
      expect(view).toEqual({ scrolled: expect.any(Number), inside: true, belowFoldAtTop: true });
      expect(view.scrolled).toBeGreaterThan(0);
    });

    await test.step("the Starters sent and bumped on the kitchen display: Ready, and Late is gone", async () => {
      await order.getByRole("button", { name: "Send Starters" }).click();
      await expect(order.getByRole("button", { name: "Send Starters" })).toHaveCount(0);
      const tickets = await register<{ data: { id: string; order_id: string; status: string; lines: { name: string }[] }[] }>("GET", `/v1/outlets/${outletId}/kitchen-tickets`);
      const starters = tickets.data.filter((t) => t.order_id === orderId && t.lines.some((l) => l.name === PRODUCTS.starter));
      expect(starters.length).toBeGreaterThan(0);
      for (const t of starters) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
      await expect(course("Starters")).toContainText("Ready");
      await expect(course("Starters")).not.toContainText("Late");
    });

    await test.step("a guest's QR round of a Starter and a Main: Accept offers 'Accept, send Starters, hold the rest'", async () => {
      const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${tableId}/qr/rotate`, {});
      const token = qr.data.url.split("/t/")[1]!;
      const session = await fetch(`${API}/v1/guest/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, device_id: `e2e-${crypto.randomUUID()}` }) });
      const guestToken = ((await session.json()) as { data: { guest_token: string } }).data.guest_token;
      const round = await fetch(`${API}/v1/guest/rounds`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${guestToken}` }, body: JSON.stringify({ round_id: crypto.randomUUID(), lines: [{ line_id: crypto.randomUUID(), product_id: id(PRODUCTS.starter), quantity: 1 }, { line_id: crypto.randomUUID(), product_id: id(PRODUCTS.main), quantity: 2 }] }) });
      expect(round.status).toBe(201);
      await expect(order.getByText("QR order waiting")).toBeVisible();
      // The round's lines stay in its block, under no course header, and open no line sheet; across two courses, each
      // line's course is named in the caption's type.
      await expect(course("Starters").getByRole("button", { name: /Popiah/ })).toHaveCount(2);
      const block = order.locator("div.rounded-tile").filter({ hasText: "QR order waiting" });
      await expect(block.locator("p.text-caption")).toHaveText(["Starters", "Mains"]);
      await shots(page, "guest-round-block", async () => {
        await order.getByRole("button", { name: "More ways to accept" }).click();
        await expect(page.getByRole("menuitem", { name: "Accept, send Starters, hold the rest" })).toBeVisible();
      });
      const accepted = page.waitForRequest((r) => /\/v1\/rounds\/[^/]+\/accept$/.test(r.url()) && r.method() === "POST");
      await order.getByRole("button", { name: "More ways to accept" }).click();
      await page.getByRole("menuitem", { name: "Accept, send Starters, hold the rest" }).click();
      expect((await accepted).postDataJSON()).toEqual({ hold_later: true });
      await expect(order.getByText("QR order waiting")).toHaveCount(0);
      // The guest's Main is held beside the Mains sent before (late by now): "1 held", with Fire for it.
      await expect(course("Mains")).toContainText(/Sent|Late/);
      await expect(course("Mains")).toContainText("1 held");
      await expect(course("Mains").getByText("Held", { exact: true })).toHaveCount(1);
      await expect(order.getByRole("button", { name: "Send Mains" })).toBeVisible();
      // The guest's Starter has just gone: the course is sent again and not late, though its first Starter went long ago.
      await expect(course("Starters")).toContainText("Sent");
      await expect(course("Starters")).not.toContainText("Late");
      await fits(page);
      // The round of drinks above the courses (the Late step) is scrolled past, to the courses this shot is of.
      await shots(page, "grouped-held-remainder", () => course("Mains").scrollIntoViewIfNeeded());
    });

    await test.step("a long course name (30 characters, the most) is read whole on the iPad, beside its pill, its held count and Fire", async () => {
      const long = "Mains from the charcoal grills";
      expect(long).toHaveLength(30);
      await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", long, "Desserts"] });
      await expect(course(long)).toContainText("1 held");
      await expect(order.getByRole("button", { name: `Send ${long}` })).toBeVisible();
      for (const [width, height] of [
        [1180, 820],
        [820, 1180],
      ] as const) {
        await page.setViewportSize({ width, height });
        const name = course(long).getByText(long, { exact: true });
        // Nothing of it is clipped: no ellipsis, no line cut off.
        expect(await name.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), `${width}x${height}`).toBe(true);
      }
      await page.setViewportSize({ width: 1180, height: 820 });
      await fits(page);
      await shots(page, "long-course-name", () => course(long).scrollIntoViewIfNeeded());
      await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", "Mains", "Desserts"] });
      await expect(course("Mains")).toBeVisible();
    });

    await test.step("a takeaway order with courses on: no course anywhere, the sheet as before courses", async () => {
      const takeawayId = crypto.randomUUID();
      await register("POST", "/v1/orders", { order_id: takeawayId, order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
      orders.push(takeawayId);
      const added = await register<{ data: Snapshot & { order_no: string } }>("POST", `/v1/orders/${takeawayId}/lines`, { lines: [PRODUCTS.starter, PRODUCTS.main, PRODUCTS.drink].map((p) => ({ line_id: crypto.randomUUID(), product_id: id(p), quantity: 1 })) });
      expect(added.data.courses).toEqual([]);
      expect(added.data.lines.every((l) => l.course_no === null)).toBe(true);
      await go("Orders");
      await page.getByText(added.data.order_no, { exact: true }).first().click();
      await expect(order.getByText("To send", { exact: true })).toBeVisible();
      await expect(order.getByRole("group", { name: /^(Starters|Mains|Desserts)$/ })).toHaveCount(0);
      await expect(order.getByText("Not sent")).toHaveCount(0);
      await order.getByRole("button", { name: /Popiah/ }).click();
      await expect(page.getByRole("dialog", { name: "Popiah" }).getByText("Course", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await shots(page, "takeaway-courses-on");
    });

    await test.step("courses off: the table's order reads as it did before courses, by rounds", async () => {
      await go("Floor");
      const mine = (await register<{ data: { tables: { id: string; name: string }[] } }>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)!;
      await page.getByRole("button", { name: new RegExp(`^Table ${mine.name},`) }).click();
      // The register keeps courses on while a course has unsent lines: plain Send sends the pending dessert, the Mains
      // header the guest's held Main; then nothing is left to send.
      const plain = page.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/fire`) && r.method() === "POST");
      await page.getByRole("button", { name: "Send 1 to kitchen" }).click();
      expect((await plain).postDataJSON()).not.toHaveProperty("course_no");
      await expect(course("Desserts")).toContainText(/Sent|Late/);
      await order.getByRole("button", { name: "Send Mains" }).click();
      await expect(course("Mains")).not.toContainText("held");
      await expect(order.getByRole("button", { name: /^Send / })).toHaveCount(0);
      await register("PATCH", "/v1/merchant/settings", { course_names: [] });
      await expect(order.getByText(/^Sent /).first()).toBeVisible();
      await expect(order.getByRole("group", { name: /^(Starters|Mains|Desserts)$/ })).toHaveCount(0);
      await expect(order.getByText("Not sent")).toHaveCount(0);
      await shots(page, "dine-in-courses-off");
    });
  });
});
