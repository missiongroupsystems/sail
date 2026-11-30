import type { Browser, BrowserContext, Page } from "@playwright/test";
import { devLocal, expect, GUEST, pairAndSignIn, pairedDisplay, register, SG_ADMIN, test, WEB } from "./fixtures";

const MANAGER_PIN = "222222"; // Mia Manager (dev seed): sends, holds, releases and takes payment without asking anyone

type Settings = { course_names: string[] };
type Product = { id: string; name: string; default_course_no: number | null };
type Section = { id: string; name: string; parent_id: string | null; sort: number; default_course_no: number | null; items: { product_id: string; sort: number }[] };
type Floor = { data: { tables: { id: string; name: string; status: string; order: { id: string } | null }[] } };
type Snapshot = { id: string; status: string; lines: { id: string; name: string; status: string; course_no?: number | null }[]; checks: { id: string; balance: number }[] };

/** Sign in to the back office as the seeded Admin; done once Today has rendered, so the next navigation is not cut short. */
async function signIn(page: Page) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(SG_ADMIN);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

/** A browser of its own (the iPad, the guest's phone) in the run's time zone and language. */
function device(browser: Browser, viewport: { width: number; height: number }): Promise<BrowserContext> {
  const { timezoneId, locale } = test.info().project.use;
  return browser.newContext({ viewport, timezoneId, locale });
}

/**
 * Courses as a restaurant runs them, across every screen: the back office names Starters, Mains and Desserts and gives
 * the Noodles section Mains; the POS seats a table and orders a Starter, a Main, a Dessert and a drink, and sends the
 * Starters while holding the rest; the kitchen display shows the Starters with what is held, live; a bump reads Ready on
 * the POS; Mains go; the guest's QR order of a Main and a Dessert is accepted with hold; the Desserts are released and
 * sent; the table pays; and the back office's order drawer shows each line's course.
 */
test.describe("courses from the back office to the bill", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const { outletId } = devLocal();
  const PRODUCTS = { starter: "Popiah", main: "Hokkien Mee", dessert: "Otah", drink: "Canned drink" } as const;
  const SECTION = "Noodles"; // holds Hokkien Mee, which takes its course from here
  // What the test found, recorded before it changes anything, so the clean-up puts back exactly that.
  let before: { names: string[]; products: Product[]; menuId: string; sections: Map<string, number | null> } | null = null;
  let orderId: string | null = null;
  let tableId: string | null = null;

  const courseNames = async () => (await register<{ data: { settings: Settings } }>("GET", "/v1/merchant")).data.settings.course_names;
  const sectionsOf = async (menuId: string) => (await register<{ data: { sections: Section[] } }>("GET", `/v1/menus/${menuId}`)).data.sections;

  test.beforeAll(async () => {
    const names = await courseNames();
    expect(names, "the demo merchant starts with courses off").toEqual([]);
    const products = (await register<{ data: Product[] }>("GET", "/v1/products?limit=500")).data.filter((p) => (Object.values(PRODUCTS) as string[]).includes(p.name));
    if (products.length !== 4) throw new Error(`The demo menu is missing one of ${Object.values(PRODUCTS).join(", ")}`);
    const menuId = (await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/menus")).data.find((m) => m.brand_id === devLocal().brandId)!.id;
    before = { names, products, menuId, sections: new Map((await sectionsOf(menuId)).map((s) => [s.id, s.default_course_no])) };
  });

  /**
   * Every later spec shares this merchant and its floor. Each step is tried whatever happened before it: an order the
   * test left open is emptied and cancelled (a waiting QR order rejected first), its tickets are bumped off the display,
   * the products' and sections' default courses go back as found, and courses go off. Then it checks that courses are
   * off, the defaults are as found and its table is free, and names every step that failed.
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
    await attempt("find the order on the test's table", async () => {
      if (orderId || !tableId) return;
      orderId = (await register<Floor>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)?.order?.id ?? null;
    });
    const id = orderId;
    if (id) {
      await attempt("reject the test's waiting QR orders", async () => {
        const rounds = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`);
        for (const r of rounds.data.filter((x) => x.order_id === id)) await register("POST", `/v1/rounds/${r.id}/reject`, { reason: "End-to-end test" });
      });
      await attempt("empty and cancel the test's order if it is not paid", async () => {
        const snap = (await register<{ data: Snapshot }>("GET", `/v1/orders/${id}`)).data;
        if (snap.status === "completed" || snap.status === "cancelled") return;
        for (const l of snap.lines.filter((x) => x.status !== "voided")) await register("POST", `/v1/orders/${id}/lines/${l.id}/void`, { reason_text: "End-to-end test" });
        await register("POST", `/v1/orders/${id}/cancel`, { reason: "End-to-end test" });
      });
      await attempt("bump or clear the test's tickets off the display", async () => {
        const tickets = await register<{ data: { id: string; order_id: string; status: string }[] }>("GET", `/v1/outlets/${outletId}/kitchen-tickets`);
        // A cancelled ticket stays on the board until it is cleared, which is a bump too.
        for (const t of tickets.data.filter((x) => x.order_id === id && x.status !== "ready")) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
      });
    }
    const found = before;
    if (found) {
      for (const p of found.products) await attempt(`put back ${p.name}'s default course`, () => register("PATCH", `/v1/products/${p.id}`, { default_course_no: p.default_course_no }));
      await attempt("put back the sections' default courses", async () => {
        const sections = await sectionsOf(found.menuId);
        const was = (s: Section) => (found.sections.has(s.id) ? found.sections.get(s.id)! : s.default_course_no);
        if (sections.some((s) => s.default_course_no !== was(s))) await register("PATCH", `/v1/menus/${found.menuId}`, { sections: sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parent_id, sort: s.sort, items: s.items, default_course_no: was(s) })) });
      });
    }
    await attempt("turn courses off", () => register("PATCH", "/v1/merchant/settings", { course_names: found?.names ?? [] }));
    await attempt("check courses are off", async () => {
      const left = await courseNames();
      if (left.length) throw new Error(`Courses are still on (${left.join(", ")}): every spec after this one would run with them`);
    });
    if (found) {
      await attempt("check the defaults are as found", async () => {
        const products = (await register<{ data: Product[] }>("GET", "/v1/products?limit=500")).data;
        for (const p of found.products) {
          const now = products.find((x) => x.id === p.id)?.default_course_no;
          if (now !== p.default_course_no) throw new Error(`${p.name}'s default course is ${now}, was ${p.default_course_no}`);
        }
        for (const s of await sectionsOf(found.menuId)) if (found.sections.has(s.id) && s.default_course_no !== found.sections.get(s.id)) throw new Error(`Section ${s.name}'s default course is ${s.default_course_no}`);
      });
    }
    await attempt("check the test's table is free", async () => {
      if (!tableId) return;
      const t = (await register<Floor>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((x) => x.id === tableId);
      if (t?.order) throw new Error(`The test's table is still ${t.status}`);
    });
    if (failed.length) throw new Error(`The courses flow test's clean-up failed:\n${failed.join("\n")}`);
  });

  test("name the courses and a section's default, then send a table's courses from the POS, follow them on the kitchen display and the guest's phone, pay, and read the courses in the order drawer", async ({ browser, page, watch }) => {
    test.setTimeout(900_000);
    const found = before!;
    const productId = (name: string) => found.products.find((p) => p.name === name)!.id;

    // Three screens besides the back office: the iPad, the kitchen display and later the guest's phone.
    const ipad = await device(browser, { width: 1180, height: 820 });
    const pos = await ipad.newPage();
    watch.attach(pos);
    const { context: wall, kds } = await pairedDisplay(browser);
    watch.attach(kds);

    const order = pos.getByRole("region", { name: "Order" });
    const course = (name: string) => order.getByRole("group", { name, exact: true });
    const search = pos.getByPlaceholder("Search the menu");
    const add = async (name: string) => {
      await search.fill(name);
      await pos.getByRole("button", { name: new RegExp(`^${name},`) }).click();
      await search.fill("");
    };
    const tickets = kds.getByRole("region", { name: "Tickets" });
    let tableName = "";
    const card = (item: string) => tickets.getByRole("button", { name: new RegExp(`^Bump Table ${tableName},`) }).filter({ hasText: item });

    await test.step("back office: add Starters, Mains and Desserts in Settings > Merchant", async () => {
      await signIn(page);
      await page.goto(`${WEB}/settings/merchant`);
      const addCourse = page.getByRole("button", { name: "Add course" });
      // A press before the dev server's first compile has hydrated the page does nothing: press until a field shows.
      await expect(async () => {
        await addCourse.click({ timeout: 5_000 });
        await expect(page.getByLabel("Course 1", { exact: true })).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 120_000 });
      await addCourse.click();
      await addCourse.click();
      await page.getByLabel("Course 1", { exact: true }).fill("Starters");
      await page.getByLabel("Course 2", { exact: true }).fill("Mains");
      await page.getByLabel("Course 3", { exact: true }).fill("Desserts");
      const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/v1\/merchant\/settings$/.test(r.url()));
      await page.getByRole("button", { name: "Save changes" }).click();
      expect((await saved).status()).toBe(200);
      await expect.poll(courseNames).toEqual(["Starters", "Mains", "Desserts"]);
    });

    await test.step("back office: the Noodles section's default course is Mains", async () => {
      await page.goto(`${WEB}/menu/menus`);
      const pick = page.getByRole("button", { name: `Course for ${SECTION}` });
      await expect(pick).toBeVisible({ timeout: 120_000 });
      await expect(pick).toHaveText("No course");
      const option = page.getByRole("menu", { name: `Course for ${SECTION}` }).getByRole("menuitemradio", { name: "Mains", exact: true });
      await expect(async () => {
        await pick.click({ timeout: 5_000 });
        await expect(option).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await option.click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(pick).toHaveText("Mains");
      await page.getByRole("button", { name: "Save menu order" }).click();
      await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
      expect((await sectionsOf(found.menuId)).find((s) => s.name === SECTION)!.default_course_no).toBe(2);
      // The Starter and the Dessert carry their own default; the Main takes its section's, and the drink has none.
      await register("PATCH", `/v1/products/${productId(PRODUCTS.starter)}`, { default_course_no: 1 });
      await register("PATCH", `/v1/products/${productId(PRODUCTS.dessert)}`, { default_course_no: 3 });
      await register("PATCH", `/v1/products/${productId(PRODUCTS.main)}`, { default_course_no: null });
      await register("PATCH", `/v1/products/${productId(PRODUCTS.drink)}`, { default_course_no: null });
    });

    await test.step("POS: seat a table and add a Starter, a Main, a Dessert and a drink; each lands under its course", async () => {
      await pairAndSignIn(pos, MANAGER_PIN);
      await pos.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      const free = pos.getByRole("button", { name: /^Table \d+, Free/ }).first();
      tableName = (await free.getAttribute("aria-label"))!.match(/^Table (\S+),/)![1]!;
      await free.click();
      tableId = (await register<Floor>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.name === tableName)!.id;
      await pos.getByRole("button", { name: "2 guests", exact: true }).click();
      await expect(pos.getByRole("navigation", { name: "Menu sections" })).toBeVisible();
      await expect.poll(async () => (await register<Floor>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)?.order?.id ?? null).not.toBeNull();
      orderId = (await register<Floor>("GET", `/v1/outlets/${outletId}/floor`)).data.tables.find((t) => t.id === tableId)!.order!.id;
      for (const p of [PRODUCTS.starter, PRODUCTS.main, PRODUCTS.dessert, PRODUCTS.drink]) await add(p);
      await expect(pos.getByRole("button", { name: "Send 4 to kitchen" })).toBeVisible();
      await expect(course("Starters").getByRole("button", { name: /Popiah/ })).toBeVisible();
      await expect(course("Mains").getByRole("button", { name: /Hokkien Mee/ })).toBeVisible();
      await expect(course("Desserts").getByRole("button", { name: /Otah/ })).toBeVisible();
      await expect(order.getByRole("group").getByRole("button", { name: /Canned drink/ })).toHaveCount(0);
      for (const c of ["Starters", "Mains", "Desserts"]) await expect(course(c)).toContainText("Not sent");
    });

    await test.step("POS: 'Send and hold the rest' from the Starters header", async () => {
      const fired = pos.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/fire`) && r.method() === "POST");
      await order.getByRole("button", { name: "More for Starters", exact: true }).click();
      await pos.getByRole("menuitem", { name: "Send and hold the rest" }).click();
      expect((await fired).postDataJSON()).toMatchObject({ course_no: 1, hold_later: true });
      await expect(course("Starters")).toContainText("Sent");
      await expect(course("Mains")).toContainText("Held");
      await expect(course("Desserts")).toContainText("Held");
    });

    await test.step("kitchen display, with no reload: the Starters under their heading, the drink above, and 'Held: Mains 1 · Desserts 1'", async () => {
      const starters = card(PRODUCTS.starter);
      await expect(starters).toBeVisible();
      await expect(starters.locator("[data-course]")).toHaveText(["Starters"]);
      const text = (await starters.innerText()).replace(/\s+/g, " ").toLowerCase();
      expect(text.indexOf("canned drink")).toBeGreaterThan(-1);
      expect(text.indexOf("canned drink")).toBeLessThan(text.indexOf("starters"));
      await expect(starters.getByText("Held: Mains 1 · Desserts 1", { exact: true })).toBeVisible();
      await kds.screenshot({ path: test.info().outputPath("kds-starters-held.png") });
    });

    await test.step("kitchen display: bump the Starters; the POS header reads Ready", async () => {
      await card(PRODUCTS.starter).click();
      await expect(card(PRODUCTS.starter)).toHaveCount(0);
      await expect(course("Starters")).toContainText("Ready");
    });

    await test.step("POS: Send Mains; the display shows the Mains with 'Held: Desserts 1'", async () => {
      const fired = pos.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/fire`) && r.method() === "POST");
      await order.getByRole("button", { name: "Send Mains", exact: true }).click();
      expect((await fired).postDataJSON()).toMatchObject({ course_no: 2 });
      await expect(course("Mains")).toContainText("Sent");
      const mains = card(PRODUCTS.main);
      await expect(mains).toBeVisible();
      await expect(mains.locator("[data-course]")).toHaveText(["Mains"]);
      await expect(mains.getByText("Held: Desserts 1", { exact: true })).toBeVisible();
    });

    const phoneContext = await device(browser, { width: 390, height: 844 });
    const phone = await phoneContext.newPage();
    watch.attach(phone);
    let token = "";

    await test.step("guest's phone: a QR order of a Main and a Dessert", async () => {
      const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${tableId}/qr/rotate`, {});
      token = qr.data.url.split("/t/")[1]!;
      await phone.goto(`${GUEST}/t/${token}`);
      for (const name of [PRODUCTS.main, PRODUCTS.dessert]) {
        await phone.getByRole("button", { name: new RegExp(`^${name},`) }).click();
        const sheet = phone.getByRole("dialog", { name });
        await sheet.getByRole("button", { name: /^Add to order/ }).click();
        await expect(sheet).toBeHidden();
      }
      await phone.getByRole("button", { name: /^View your order, 2 items/ }).click();
      await phone.getByRole("button", { name: /^Send/ }).first().click();
      await expect(phone.getByRole("heading", { name: "Order sent" })).toBeVisible();
    });

    await test.step("POS: accept it with 'Accept, send Mains, hold the rest': the guest's Main goes, the guest's Dessert is held", async () => {
      await expect(order.getByText("QR order waiting")).toBeVisible();
      const accepted = pos.waitForRequest((r) => /\/v1\/rounds\/[^/]+\/accept$/.test(r.url()) && r.method() === "POST");
      await order.getByRole("button", { name: "More ways to accept" }).click();
      await pos.getByRole("menuitem", { name: "Accept, send Mains, hold the rest" }).click();
      expect((await accepted).postDataJSON()).toEqual({ hold_later: true });
      await expect(order.getByText("QR order waiting")).toHaveCount(0);
      await expect(course("Mains").getByRole("button", { name: /Hokkien Mee/ })).toHaveCount(2);
      await expect(course("Desserts")).toContainText("Held");
      const snap = (await register<{ data: Snapshot }>("GET", `/v1/orders/${orderId}`)).data;
      expect(snap.lines.filter((l) => l.name === PRODUCTS.main).map((l) => l.status)).toEqual(["fired", "fired"]);
      expect(snap.lines.filter((l) => l.name === PRODUCTS.dessert).map((l) => l.status)).toEqual(["held", "held"]);
      // The display's newest ticket of the table says both Desserts are held.
      await expect(tickets.getByText("Held: Desserts 2", { exact: true })).toBeVisible();
    });

    await test.step("guest's phone: the held Dessert reads Accepted, not Waiting for staff", async () => {
      await phone.goto(`${GUEST}/t/${token}`);
      // This phone sent the round: the menu leads to its own order, and from there to the whole table's, line by line.
      await phone.getByRole("button", { name: /^Your order/ }).click();
      await phone.getByRole("button", { name: /^See the whole table/ }).click();
      const round = phone.getByRole("region", { name: /^Order sent / });
      await expect(round.getByRole("listitem").filter({ hasText: PRODUCTS.dessert })).toContainText("Accepted");
      await expect(round).not.toContainText("Waiting for staff");
    });

    await test.step("POS: release the Desserts and send the rest; the display shows them with nothing held", async () => {
      const released = pos.waitForRequest((r) => r.url().endsWith(`/v1/orders/${orderId}/courses/3/release`) && r.method() === "POST");
      await order.getByRole("button", { name: "More for Desserts", exact: true }).click();
      await pos.getByRole("menuitem", { name: "Release" }).click();
      await released;
      await expect(course("Desserts")).toContainText("Not sent");
      await pos.getByRole("button", { name: "Send 2 to kitchen" }).click();
      await expect(course("Desserts")).toContainText("Sent");
      const desserts = card(PRODUCTS.dessert);
      await expect(desserts).toBeVisible();
      await expect(desserts.locator("[data-course]")).toHaveText(["Desserts"]);
      await expect(tickets).not.toContainText("Held:");
    });

    await test.step("POS: the table pays by card and the order completes", async () => {
      await pos.getByRole("button", { name: /^Pay / }).click();
      await pos.getByRole("group", { name: "Payment method" }).getByRole("button", { name: "Card", exact: true }).click();
      await pos.getByRole("button", { name: /^Take .+ by Card$/ }).click();
      await expect(pos.getByText(/^Paid · Bill 1 · /)).toBeVisible();
      await pos.getByRole("button", { name: "No receipt" }).click();
      await expect.poll(async () => (await register<{ data: Snapshot }>("GET", `/v1/orders/${orderId}`)).data.status).toBe("completed");
    });

    await test.step("back office: the order drawer shows each line's course", async () => {
      await page.goto(`${WEB}/orders?order=${orderId}`);
      const drawer = page.getByRole("dialog");
      await expect(drawer.getByText(PRODUCTS.starter)).toBeVisible({ timeout: 120_000 });
      const lines = (name: string) => drawer.locator("li").filter({ hasText: name });
      await expect(lines(PRODUCTS.starter).first()).toContainText("Starters");
      await expect(lines(PRODUCTS.main)).toHaveCount(2);
      for (const l of await lines(PRODUCTS.main).all()) await expect(l).toContainText("Mains");
      await expect(lines(PRODUCTS.dessert)).toHaveCount(2);
      for (const l of await lines(PRODUCTS.dessert).all()) await expect(l).toContainText("Desserts");
      await expect(lines(PRODUCTS.drink).first()).not.toContainText(/Starters|Mains|Desserts/);
      await page.screenshot({ path: test.info().outputPath("order-drawer-courses.png") });
    });

    await phoneContext.close();
    await wall.close();
    await ipad.close();
  });
});
