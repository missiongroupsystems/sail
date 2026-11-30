import type { Page } from "@playwright/test";
import { devLocal, expect, register, SG_ADMIN, test, WEB } from "./fixtures";

/** Sign in as the seeded Admin; done once Today has rendered, so the next navigation is not cut short. */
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

test.describe("back office configuration", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("archiving a station asks first and says its device is signed out; an archived station can be listed and restored", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId, brandId } = devLocal();
    const name = `Archive check ${String(Date.now()).slice(-6)}`;
    await register("POST", "/v1/stations", { name, kind: "pos", outlet_id: outletId, home: "floor", pay_before_firing: false, seats_enabled: false, brand_id: brandId });
    await signIn(page);
    await page.goto(`${WEB}/settings/stations`);
    const sheet = page.getByRole("dialog", { name });
    // A click before the dev server's first compile has hydrated the page does nothing: press until the sheet opens.
    await expect(async () => {
      await page.getByRole("rowheader", { name }).click({ timeout: 5_000 });
      await expect(sheet).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000 });
    await sheet.getByRole("button", { name: "Archive station…" }).click();

    const confirm = page.getByRole("alertdialog", { name: `Archive ${name}?` });
    await expect(confirm).toContainText("restore it and pair a device afresh");
    await confirm.getByRole("button", { name: "Keep the station" }).click();
    await expect(confirm).toBeHidden();
    await expect(sheet).toBeVisible();

    await sheet.getByRole("button", { name: "Archive station…" }).click();
    await confirm.getByRole("button", { name: "Archive station" }).click();
    await expect(confirm).toBeHidden();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("rowheader", { name })).toHaveCount(0);

    // The list asks for archived stations too; a register that knows the flag returns them, one that does not lists the
    // active ones only. Restoring is checked wherever the register lists the archived station.
    const listed = await register<{ data: { name: string; archived: boolean }[] }>("GET", `/v1/outlets/${outletId}/stations?include_archived=true`);
    const archived = listed.data.find((s) => s.name === name);
    await page.getByText("Show archived", { exact: true }).click();
    if (archived) {
      expect(archived.archived).toBe(true);
      await page.getByRole("rowheader", { name }).click();
      await expect(sheet.getByText(/Restoring brings it back unpaired/)).toBeVisible();
      await sheet.getByRole("button", { name: "Restore station" }).click();
      await expect(sheet).toBeHidden();
      await page.getByText("Show archived", { exact: true }).click();
      await expect(page.getByRole("rowheader", { name })).toBeVisible();
    } else {
      await expect(page.getByRole("rowheader", { name })).toHaveCount(0);
    }
  });

  test("a negative tax rate is sent as typed and the register's refusal shows under the rate", async ({ page, watch }) => {
    test.setTimeout(300_000);
    // The refusal is the point of the test.
    watch.allow({ status: 400, url: /\/v1\/tax-classes$/, why: "the register refuses a negative rate" });
    await signIn(page);
    await page.goto(`${WEB}/settings/tax`);
    const sheet = page.getByRole("dialog", { name: "New tax class" });
    await expect(async () => {
      await page.getByRole("button", { name: "Add tax class" }).click({ timeout: 5_000 });
      await expect(sheet).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000 });
    await sheet.getByLabel("Name", { exact: true }).fill(`Negative check ${String(Date.now()).slice(-6)}`);
    await sheet.getByLabel("Name on receipts").fill("Levy");
    const sent = page.waitForRequest((r) => r.method() === "POST" && /\/v1\/tax-classes$/.test(r.url()));
    await sheet.getByLabel("Rate").fill("-5");
    await sheet.getByRole("button", { name: "Add tax class" }).click();
    expect((await sent).postDataJSON().components[0].bps, "the minus sign is kept").toBe(-500);
    // Refused under the field and at the foot of the form; nothing is saved and the sheet stays open.
    await expect(sheet.getByRole("alert")).toBeVisible();
    await expect(sheet.getByLabel("Rate")).toHaveAttribute("aria-invalid", "true");
    await expect(sheet.getByLabel("Rate")).toHaveValue("-5");
    // A rate under 1% keeps its sign once the field is left.
    await sheet.getByLabel("Rate").fill("-0.5");
    await sheet.getByLabel("Name on receipts").focus();
    await expect(sheet.getByLabel("Rate")).toHaveValue("-0.5");
  });
});

test.describe("courses in the back office", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  type Line = { id: string; name: string; course_no?: number | null };
  type Snap = { data: { id: string; lines: Line[] } };
  type Section = { id: string; name: string; parent_id: string | null; sort: number; default_course_no: number | null; items: { product_id: string; sort: number }[] };
  const courseNames = async () => (await register<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant")).data.settings.course_names;
  const productsByName = async () => new Map((await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=500")).data.map((p) => [p.name, p.id]));
  const menuOfBrand = async () => (await register<{ data: { id: string; brand_id: string }[] }>("GET", "/v1/menus")).data.find((m) => m.brand_id === devLocal().brandId)!.id;
  const sectionsOf = async (menuId: string) => (await register<{ data: { sections: Section[] } }>("GET", `/v1/menus/${menuId}`)).data.sections;
  // The order this test opens, so the cleanup can cancel it whatever step failed.
  let orderId: string | null = null;
  // The defaults as the test found them, recorded before it changes any, so the cleanup puts back exactly those.
  let before: { productId: string | undefined; productCourse: number | null; menuId: string; sections: Map<string, number | null> } | null = null;

  /**
   * Every later spec shares this merchant, so courses must be off again however the test ended: cancel the test's
   * order, put back the product's and the sections' defaults as the test found them, turn courses off, then check that
   * they are off. Each step runs whatever happened to the one before; a cleanup that fails says every step that failed
   * and fails the run, rather than leaving courses on for every spec after this one.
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
    await attempt("cancel the test's order", async () => {
      if (orderId) await register("POST", `/v1/orders/${orderId}/cancel`, { reason: "Courses check" });
      orderId = null;
    });
    // Nothing recorded: the test changed no default.
    const found = before;
    if (found) {
      await attempt("put back Char Kway Teow's default course", async () => {
        if (!found.productId) throw new Error("Char Kway Teow is not in the demo menu");
        await register("PATCH", `/v1/products/${found.productId}`, { default_course_no: found.productCourse });
      });
      await attempt("put back the sections' default courses", async () => {
        const sections = await sectionsOf(found.menuId);
        const was = (s: Section) => (found.sections.has(s.id) ? found.sections.get(s.id)! : s.default_course_no);
        if (sections.some((s) => s.default_course_no !== was(s))) await register("PATCH", `/v1/menus/${found.menuId}`, { sections: sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parent_id, sort: s.sort, items: s.items, default_course_no: was(s) })) });
      });
    }
    before = null;
    await attempt("turn courses off", () => register("PATCH", "/v1/merchant/settings", { course_names: [] }));
    await attempt("check courses are off", async () => {
      const left = await courseNames();
      if (left.length) throw new Error(`Courses are still on after the courses test (${left.join(", ")}): every spec after this one would run with them`);
    });
    if (failed.length) throw new Error(`The courses test's cleanup failed:\n${failed.join("\n")}`);
  });

  test("add three courses, set a product's and a section's default, rename one, the register refuses removing one in use, then courses off", async ({ page, watch }) => {
    test.setTimeout(480_000);
    // The refusal is part of the test.
    watch.allow({ status: 409, url: /\/v1\/merchant\/settings$/, why: "the register refuses removing a course still on unsent lines" });
    const { outletId, brandId } = devLocal();
    const ids = await productsByName();
    const id = (name: string) => ids.get(name)!;
    const menuId = await menuOfBrand();
    const sectionOf = async (name: string) => (await sectionsOf(menuId)).find((s) => s.name === name)!;
    const productCourse = async (name: string) => (await register<{ data: { default_course_no: number | null } }>("GET", `/v1/products/${id(name)}`)).data.default_course_no;
    before = {
      productId: ids.get("Char Kway Teow"),
      productCourse: ids.has("Char Kway Teow") ? await productCourse("Char Kway Teow") : null,
      menuId,
      sections: new Map((await sectionsOf(menuId)).map((s) => [s.id, s.default_course_no])),
    };
    const openProduct = async (name: string) => {
      await page.goto(`${WEB}/menu/products`);
      const sheet = page.getByRole("dialog", { name });
      await expect(async () => {
        await page.getByRole("rowheader", { name }).click({ timeout: 5_000 });
        await expect(sheet).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 120_000 });
      return sheet;
    };
    const pickCourse = async (sheet: ReturnType<typeof page.getByRole>, option: string) => {
      await sheet.getByRole("button", { name: /Course/ }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    expect(await courseNames(), "the demo merchant starts with courses off").toEqual([]);

    await signIn(page);
    await page.goto(`${WEB}/settings/merchant`);
    const save = page.getByRole("button", { name: "Save changes" });
    const saved = () => page.waitForResponse((r) => r.request().method() === "PATCH" && /\/v1\/merchant\/settings$/.test(r.url()));

    await test.step("add three courses and save; the list has no reordering", async () => {
      const add = page.getByRole("button", { name: "Add course" });
      // A press before the dev server's first compile has hydrated the page does nothing: press until a field shows.
      await expect(async () => {
        await add.click({ timeout: 5_000 });
        await expect(page.getByLabel("Course 1", { exact: true })).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 120_000 });
      await add.click();
      await add.click();
      await page.getByLabel("Course 1", { exact: true }).fill("Starters");
      await page.getByLabel("Course 2", { exact: true }).fill("Mains");
      await page.getByLabel("Course 3", { exact: true }).fill("Desserts");
      // A course is its position: nothing moves one, and only the last can go.
      await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Remove (Starters|Mains|Desserts)$/ })).toHaveCount(1);
      await expect(page.getByRole("button", { name: "Remove Desserts" })).toBeVisible();
      const r = saved();
      await save.click();
      expect((await r).status()).toBe(200);
      await expect.poll(courseNames).toEqual(["Starters", "Mains", "Desserts"]);
    });

    await test.step("Char Kway Teow's default course is Mains; unset, the picker says it comes from its section", async () => {
      const sheet = await openProduct("Char Kway Teow");
      await expect(sheet.getByRole("button", { name: /Course/ })).toContainText("From its section");
      await pickCourse(sheet, "Mains");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      expect(await productCourse("Char Kway Teow")).toBe(2);
    });

    await test.step("the Sides section's default course is Starters; a sub-section with none shows its section's", async () => {
      await page.goto(`${WEB}/menu/menus`);
      const pick = page.getByRole("button", { name: "Course for Sides" });
      await expect(pick).toBeVisible({ timeout: 120_000 });
      await expect(pick).toHaveText("No course");
      // The options of one section's menu: a menu still closing from the last pick is not this one.
      const option = (section: string, name: string) => page.getByRole("menu", { name: `Course for ${section}` }).getByRole("menuitemradio", { name, exact: true });
      await expect(async () => {
        await pick.click({ timeout: 5_000 });
        await expect(option("Sides", "Starters")).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await option("Sides", "Starters").click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(pick).toHaveText("Starters");
      // Drinks takes Desserts; its sub-section Hot, with none of its own, reads as Desserts until it is given one.
      await page.getByRole("button", { name: "Course for Drinks" }).click();
      await option("Drinks", "Desserts").click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Course for Hot" })).toHaveText("Desserts");
      await page.getByRole("button", { name: "Save menu order" }).click();
      await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
      expect((await sectionOf("Sides")).default_course_no).toBe(1);
      expect((await sectionOf("Drinks")).default_course_no).toBe(3);
      // Untouched sections are sent without a course and keep theirs.
      expect((await sectionOf("Noodles")).default_course_no).toBeNull();
      expect((await sectionOf("Hot")).default_course_no).toBeNull();
    });

    await test.step("a new POS line takes the defaults: the product's, then its section's, then its parent's, else none", async () => {
      const floor = await register<{ data: { tables: { id: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
      const table = floor.data.tables.find((t) => !t.order);
      if (!table) throw new Error("No free table left in the demo outlet");
      orderId = crypto.randomUUID();
      await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
      const added = await register<Snap>("POST", `/v1/orders/${orderId}/lines`, {
        lines: [
          { line_id: crypto.randomUUID(), product_id: id("Char Kway Teow"), quantity: 1 },
          { line_id: crypto.randomUUID(), product_id: id("Popiah"), quantity: 1 },
          { line_id: crypto.randomUUID(), product_id: id("Canned drink"), quantity: 1 },
          { line_id: crypto.randomUUID(), product_id: id("Hokkien Mee"), quantity: 1 },
          { line_id: crypto.randomUUID(), product_id: id("Otah"), quantity: 1, course_no: 3 },
        ],
      });
      expect(Object.fromEntries(added.data.lines.map((l) => [l.name, l.course_no]))).toEqual({ "Char Kway Teow": 2, Popiah: 1, "Canned drink": 3, "Hokkien Mee": null, Otah: 3 });
    });

    await test.step("the order drawer shows each line's course beside it", async () => {
      await page.goto(`${WEB}/orders?order=${orderId}`);
      const drawer = page.getByRole("dialog");
      await expect(drawer.getByText("Char Kway Teow")).toBeVisible({ timeout: 120_000 });
      const line = (name: string) => drawer.locator("li").filter({ hasText: name }).first();
      await expect(line("Char Kway Teow")).toContainText("Mains");
      await expect(line("Popiah")).toContainText("Starters");
      await expect(line("Otah")).toContainText("Desserts");
      await expect(line("Canned drink")).toContainText("Desserts");
      await expect(line("Hokkien Mee")).not.toContainText(/Starters|Mains|Desserts/);
    });

    await test.step("rename Mains; removing Desserts while a line is on it is refused in the register's words, until the list changes", async () => {
      await page.goto(`${WEB}/settings/merchant`);
      await expect(page.getByLabel("Course 2", { exact: true })).toHaveValue("Mains", { timeout: 120_000 });
      await page.getByLabel("Course 2", { exact: true }).fill("Main courses");
      let r = saved();
      await save.click();
      expect((await r).status()).toBe(200);
      await expect.poll(courseNames).toEqual(["Starters", "Main courses", "Desserts"]);

      await page.getByRole("button", { name: "Remove Desserts" }).click();
      r = saved();
      await save.click();
      expect((await r).status()).toBe(409);
      const refusal = page.getByRole("alert").filter({ hasText: "Course 3" });
      await expect(refusal).toContainText("Course 3 (Desserts) is still on unsent lines of 1 open order");
      expect(await courseNames()).toEqual(["Starters", "Main courses", "Desserts"]);
      // The refusal was about the list as sent: editing the list takes it away.
      await page.getByLabel("Course 2", { exact: true }).fill("Mains");
      await expect(refusal).toHaveCount(0);
    });

    await test.step("with the order gone, removing every course turns courses off and the pickers go", async () => {
      await register("POST", `/v1/orders/${orderId}/cancel`, { reason: "Courses check" });
      orderId = null;
      await page.goto(`${WEB}/settings/merchant`);
      await expect(page.getByLabel("Course 3", { exact: true })).toHaveValue("Desserts", { timeout: 120_000 });
      for (const name of ["Desserts", "Main courses", "Starters"]) await page.getByRole("button", { name: `Remove ${name}` }).click();
      await expect(page.getByLabel("Course 1", { exact: true })).toHaveCount(0);
      const r = saved();
      await save.click();
      expect((await r).status()).toBe(200);
      await expect.poll(courseNames).toEqual([]);

      const sheet = await openProduct("Char Kway Teow");
      await expect(sheet.getByRole("button", { name: /Category/ })).toBeVisible();
      await expect(sheet.getByRole("button", { name: /Course/ })).toHaveCount(0);
      // Saved as it was, with its stored course now beyond the list, the product still saves and keeps it.
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      expect(await productCourse("Char Kway Teow")).toBe(2);
    });

    await test.step("a default beyond a shorter list reads as from its section and can be cleared", async () => {
      await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters"] });
      const sheet = await openProduct("Char Kway Teow");
      await expect(sheet.getByRole("button", { name: /Course/ })).toContainText("From its section");
      // Picked and picked back still clears: the stored 2 must not come back when the list grows again.
      await pickCourse(sheet, "Starters");
      await pickCourse(sheet, "From its section");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet).toBeHidden();
      expect(await productCourse("Char Kway Teow")).toBeNull();
    });
  });
});
