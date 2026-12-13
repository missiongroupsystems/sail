import type { Locator, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { devLocal, expect, pairAndSignIn, register, SG_ADMIN, shot, signInBackOffice, test } from "./fixtures";

/**
 * Floor decor: plain rectangles (a wall, the bar) on an area's plan. In the back office they are added from their own
 * tray, then moved, resized, given a short text and deleted like a table; on the POS floor they are drawn behind the
 * tables and do nothing when tapped. Each test works in an area of its own, so the demo outlet's plan stays as it was.
 */

type D = { id: string; kind: string; label: string | null; x: number; y: number; w: number; h: number; archived: boolean };
const MANAGER_PIN = "222222";
const SHOTS = resolve(import.meta.dirname, "..", "screenshots", "feat", "floor-decor");
const save = (target: Page | Locator, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  return shot(target, resolve(SHOTS, name));
};

/** An area of the demo outlet for this run, and its live decor as the register has it. */
async function area(name: string) {
  const { outletId } = devLocal();
  const id = (await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name, sort: 63 })).data.id;
  const read = async () => (await register<{ data: D[] }>("GET", `/v1/decor?outlet_id=${outletId}&area_id=${id}`)).data;
  return { id, name, read };
}

const box = async (l: Locator) => (await l.boundingBox())!;
const centre = async (l: Locator) => {
  const b = await box(l);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test.describe("floor decor", () => {
  test("the editor adds a bar, gives it text, moves, resizes and deletes it", async ({ page }) => {
    test.setTimeout(300_000);
    const a = await area(`Decor ${String(Date.now()).slice(-5)}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/floor");
    const plan = page.getByRole("application", { name: `Floor plan for ${a.name}` });
    await expect(async () => {
      await page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name: a.name, exact: true }).click({ timeout: 5_000 });
      await expect(plan).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000 });
    await save(page, "editor-before.png");

    await test.step("Add decor opens its tray; Bar puts a bar on the plan, selected", async () => {
      await page.getByRole("button", { name: "Add decor" }).click();
      const tray = page.getByRole("toolbar", { name: "Decor to add" });
      await expect(tray.getByRole("button")).toHaveText(["Wall", "Bar", "Counter", "Pillar"]);
      await tray.getByRole("button", { name: "Bar", exact: true }).click();
      await expect(plan.getByRole("button", { name: "Bar", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect.poll(a.read).toEqual([expect.objectContaining({ kind: "bar", label: null, x: 0, y: 0, w: 6, h: 2 })]);
      await expect(page.locator("main aside").getByRole("heading", { name: "Bar" })).toBeVisible();
    });

    const bar = plan.getByRole("button", { name: /^Bar(, |$)/ });
    await test.step("its text is saved and drawn in its middle", async () => {
      await page.locator("main aside").getByRole("textbox", { name: "Text" }).fill("Main bar");
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await a.read())[0]?.label).toBe("Main bar");
      await expect(bar).toHaveAccessibleName("Bar, Main bar");
      const text = bar.getByText("Main bar", { exact: true });
      const [b, t] = [await centre(bar), await centre(text)];
      expect(Math.abs(b.x - t.x)).toBeLessThan(1.5);
      expect(Math.abs(b.y - t.y)).toBeLessThan(1.5);
    });

    const cell = Number(await plan.getAttribute("data-cell"));
    await test.step("a drag moves it by whole cells", async () => {
      const c = await centre(bar);
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await page.mouse.move(c.x + 2 * cell, c.y + cell, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => (await a.read())[0]).toMatchObject({ x: 2, y: 1, w: 6, h: 2 });
    });

    await test.step("its corner resizes it", async () => {
      const c = await centre(bar.locator("[data-resize]"));
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await page.mouse.move(c.x + cell, c.y + cell, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await a.read())[0]).toMatchObject({ x: 2, y: 1, w: 7, h: 3 });
      await expect(bar).toHaveAttribute("data-w", "7");
    });
    await page.mouse.click(5, 5);
    await save(page, "editor-after.png");

    await test.step("Delete, once confirmed, takes it off the plan", async () => {
      await bar.click();
      await page.locator("main aside").getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete bar" }).click();
      await expect(bar).toHaveCount(0);
      await expect.poll(a.read).toEqual([]);
    });
  });

  test("the POS draws decor behind the tables, and a tap on it does nothing", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    const a = await area(`Decor POS ${String(Date.now()).slice(-5)}`);
    const table = (await register<{ data: { id: string } }>("POST", "/v1/tables", { outlet_id: outletId, area_id: a.id, name: `DP${String(Date.now()).slice(-4)}`, seats: 4, shape: "square", x: 1, y: 2, w: 2, h: 2 })).data;
    try {
      await page.setViewportSize({ width: 1180, height: 820 });
      await pairAndSignIn(page, MANAGER_PIN);
      const areas = page.getByRole("group", { name: "Areas" });
      await areas.getByRole("button", { name: a.name }).click();
      await expect(page.getByRole("button", { name: /^Table DP\d+,/ })).toBeVisible();
      await save(page, "pos-before.png");

      // A counter along the top, and a pillar right under the table, which must stay on top of it.
      await register("POST", "/v1/decor", { outlet_id: outletId, area_id: a.id, kind: "counter", label: "Pass", x: 0, y: 0, w: 6, h: 1 });
      await register("POST", "/v1/decor", { outlet_id: outletId, area_id: a.id, kind: "pillar", x: 1, y: 2, w: 2, h: 2 });
      const decor = page.locator("[data-decor-id]");
      // The floor is read again when the screen comes back (the snapshot is fresh for 5 s).
      await expect(async () => {
        await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Orders", exact: true }).click();
        await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
        await areas.getByRole("button", { name: a.name }).click();
        await expect(decor).toHaveCount(2, { timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      const counter = decor.filter({ hasText: "Pass" });
      await expect(counter).toBeVisible();
      await save(page, "pos-after.png");

      const tableButton = page.getByRole("button", { name: /^Table DP\d+,/ });
      await test.step("it is drawn, not a control: before the tables, below them, never pressed, named or focused", async () => {
        for (const d of await decor.all()) {
          const facts = await d.evaluate((el, table) => {
            const style = getComputedStyle(el);
            const z = (e: Element) => (getComputedStyle(e).zIndex === "auto" ? 0 : Number(getComputedStyle(e).zIndex));
            return {
              // Same layer, and earlier in the page: the table paints over it.
              sameParent: el.parentElement === table!.parentElement,
              before: (el.compareDocumentPosition(table!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
              notAbove: z(el) <= z(table!),
              pointerEvents: style.pointerEvents,
              controls: [el, ...Array.from(el.querySelectorAll("*"))].filter((e) => e.hasAttribute("role") || e.hasAttribute("tabindex")).length,
            };
          }, await tableButton.elementHandle());
          expect(facts).toEqual({ sameParent: true, before: true, notAbove: true, pointerEvents: "none", controls: 0 });
          await expect(d).toHaveAttribute("aria-hidden", "true");
        }
        for (let i = 0; i < 25; i++) {
          await page.keyboard.press("Tab");
          expect(await page.evaluate(() => document.activeElement?.closest("[data-decor-id]") != null)).toBe(false);
        }
      });

      await test.step("a tap on the counter, over an empty cell, opens nothing and changes nothing", async () => {
        const c = await centre(counter);
        const before = page.url();
        await page.mouse.click(c.x, c.y);
        await page.waitForTimeout(500);
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(page.url()).toBe(before);
        await expect(page.getByRole("region", { name: "Order" })).toHaveCount(0);
        await expect(counter).toBeVisible();
      });

      await test.step("a tap where the table lies over the pillar opens that table", async () => {
        const t = await centre(tableButton);
        await page.mouse.click(t.x, t.y);
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      });
    } finally {
      await register("PATCH", `/v1/tables/${table.id}`, { archived: true });
      for (const d of await a.read()) await register("PATCH", `/v1/decor/${d.id}`, { archived: true });
    }
  });
});
