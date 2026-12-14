import type { Locator, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { devLocal, expect, pairAndSignIn, register, SG_ADMIN, signInBackOffice, test } from "./fixtures";

/**
 * Floor decor: plain rectangles (a wall, the bar) on an area's plan. In the back office they are added from their own
 * tray, then moved, resized, given a short text and deleted like a table; on the POS floor they are drawn behind the
 * tables and do nothing when tapped. Each test works in an area of its own, so the demo outlet's plan stays as it was.
 * An area can be neither archived nor deleted, so each test keeps one area under a fixed name across runs (found again,
 * not made again) and archives everything it put there.
 */

type D = { id: string; kind: string; label: string | null; x: number; y: number; w: number; h: number; archived: boolean };
const MANAGER_PIN = "222222";
const SHOTS = resolve(import.meta.dirname, "..", "screenshots", "feat", "floor-decor");
/** A screenshot for the record, without the development server's badge (shot() leaves the page itself alone). */
const save = async (target: Page | Locator, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), caret: "initial", style: "nextjs-portal { display: none !important; }" });
};

/** The test's own area of the demo outlet, found or made, emptied of tables and decor; and its live decor as the register has it. */
async function area(name: string) {
  const { outletId } = devLocal();
  const found = (await register<{ data: { id: string; name: string }[] }>("GET", `/v1/areas?outlet_id=${outletId}`)).data.find((a) => a.name === name);
  const id = found?.id ?? (await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name, sort: 63 })).data.id;
  const read = async () => (await register<{ data: D[] }>("GET", `/v1/decor?outlet_id=${outletId}&area_id=${id}`)).data;
  const empty = async () => {
    for (const d of await read()) await register("PATCH", `/v1/decor/${d.id}`, { archived: true });
    for (const t of (await register<{ data: { id: string; area_id: string }[] }>("GET", `/v1/tables?outlet_id=${outletId}&area_id=${id}`)).data) await register("PATCH", `/v1/tables/${t.id}`, { archived: true });
  };
  await empty();
  return { id, name, read, empty };
}

const box = async (l: Locator) => (await l.boundingBox())!;
const centre = async (l: Locator) => {
  const b = await box(l);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test.describe("floor decor", () => {
  test("the editor adds a bar, gives it text, moves, resizes and deletes it", async ({ page }) => {
    test.setTimeout(300_000);
    const a = await area("Decor editor");
    try {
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
        await expect(tray.getByRole("button")).toHaveText(["Wall", "Bar", "Counter", "Pillar", "Plant"]);
        await tray.getByRole("button", { name: "Bar", exact: true }).click();
        await expect(plan.getByRole("button", { name: "Bar", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect.poll(a.read).toEqual([expect.objectContaining({ kind: "bar", label: null, x: 0, y: 0, w: 6, h: 2 })]);
        await expect(page.locator("main aside").getByRole("heading", { name: "Bar" })).toBeVisible();
        // The area still has no tables, and says so, under the plan rather than over the bar.
        const line = page.getByText(`No tables in ${a.name} yet`);
        await expect(line).toBeVisible();
        expect((await box(line)).y).toBeGreaterThan((await box(plan)).y + (await box(plan)).height);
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
      await test.step("a press on an empty cell of the plan clears the selection", async () => {
        const p = await box(plan);
        await page.mouse.click(p.x + p.width - 20, p.y + p.height - 20);
        await expect(bar).toHaveAttribute("aria-pressed", "false");
        await expect(bar.locator("[data-resize]")).toHaveCount(0);
      });
      await save(page, "editor-after.png");

      await test.step("Delete, once confirmed, takes it off the plan", async () => {
        await bar.click();
        await page.locator("main aside").getByRole("button", { name: "Delete", exact: true }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Delete bar" }).click();
        await expect(bar).toHaveCount(0);
        await expect.poll(a.read).toEqual([]);
      });
    } finally {
      await a.empty();
    }
  });

  test("the POS draws decor behind the tables, and a tap on it does nothing", async ({ page }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    const a = await area("Decor POS");
    await register("POST", "/v1/tables", { outlet_id: outletId, area_id: a.id, name: `DP${String(Date.now()).slice(-4)}`, seats: 4, shape: "square", x: 1, y: 2, w: 2, h: 2 });
    try {
      await page.setViewportSize({ width: 1180, height: 820 });
      await pairAndSignIn(page, MANAGER_PIN);
      const areas = page.getByRole("group", { name: "Areas" });
      await areas.getByRole("button", { name: a.name }).click();
      await expect(page.getByRole("button", { name: /^Table DP\d+,/ })).toBeVisible();
      await save(page, "pos-before.png");

      // A wall along the room's far edge and a bar beside the table, both outside the cells the table spans (the editor
      // shows them, so the POS must), and a pillar the table's size right under it, which the table must cover.
      const made = async (body: Record<string, unknown>) => (await register<{ data: { id: string } }>("POST", "/v1/decor", { outlet_id: outletId, area_id: a.id, ...body })).data.id;
      const wallId = await made({ kind: "wall", x: 0, y: 7, w: 9, h: 1 });
      const barId = await made({ kind: "bar", label: "Bar", x: 5, y: 1, w: 2, h: 4 });
      await register("POST", "/v1/decor", { outlet_id: outletId, area_id: a.id, kind: "pillar", x: 1, y: 2, w: 2, h: 2 });
      const decor = page.locator("[data-decor-id]");
      // The floor is read again when the screen comes back (the snapshot is fresh for 5 s).
      await expect(async () => {
        await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Orders", exact: true }).click();
        await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
        await areas.getByRole("button", { name: a.name }).click();
        await expect(decor).toHaveCount(3, { timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      const barShape = decor.filter({ hasText: "Bar" });
      await expect(barShape).toBeVisible();
      await save(page, "pos-after.png");

      await test.step("the wall and the bar are where the editor puts them against the table", async () => {
        const t = await box(page.getByRole("button", { name: /^Table DP\d+,/ }));
        const [wall, bar] = [await box(page.locator(`[data-decor-id="${wallId}"]`)), await box(page.locator(`[data-decor-id="${barId}"]`))];
        for (const b of [wall, bar]) expect(b.width * b.height).toBeGreaterThan(0);
        // About one cell and its gap: half the table, which is 2 cells and a gap wide (rounding takes up the half gap).
        const pitch = { x: t.width / 2, y: t.height / 2 };
        expect(Math.round((bar.x - t.x) / pitch.x)).toBe(4);
        expect(Math.round((bar.y - t.y) / pitch.y)).toBe(-1);
        expect(Math.round((wall.x - t.x) / pitch.x)).toBe(-1);
        expect(Math.round((wall.y - t.y) / pitch.y)).toBe(5);
      });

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

      await test.step("a press over the bar reaches the floor under it, not the shape", async () => {
        const c = await centre(barShape);
        const hit = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          return { decor: el?.closest("[data-decor-id]") != null, table: el?.closest("button") != null };
        }, c);
        // With pointer events on the shape, it would be what the press lands on.
        expect(hit).toEqual({ decor: false, table: false });
      });

      await test.step("the table paints over the pillar, its rounded corners included, and a tap on it opens it", async () => {
        const t = await box(tableButton);
        // Hit-test as paint does: with every shape and cover made pressable, the top piece at each point is what is drawn there.
        const tops = await page.evaluate(({ x, y, w, h }) => {
          const flat = Array.from(document.querySelectorAll<HTMLElement>("[data-decor-id], [data-cover]"));
          for (const el of flat) el.style.pointerEvents = "auto";
          const at = (px: number, py: number) => {
            const el = document.elementFromPoint(px, py);
            return el?.closest("button") ? "table" : el?.closest("[data-cover]") ? "cover" : el?.closest("[data-decor-id]") ? "decor" : "floor";
          };
          const r = { middle: at(x + w / 2, y + h / 2), corner: at(x + 1, y + 1) };
          for (const el of flat) el.style.pointerEvents = "";
          return r;
        }, { x: t.x, y: t.y, w: t.width, h: t.height });
        expect(tops).toEqual({ middle: "table", corner: "cover" });
        await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2);
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      });
    } finally {
      await a.empty();
    }
  });

  test("a plant from the tray is round in the editor and on the POS; a shape under a table shows its focus ring", async ({ page, browser, watch }) => {
    test.setTimeout(300_000);
    const { outletId } = devLocal();
    const a = await area("Decor plant");
    // A table, and a pillar wholly under its middle: the pillar has no spot of its own to show its ring on.
    const tableId = (await register<{ data: { id: string } }>("POST", "/v1/tables", { outlet_id: outletId, area_id: a.id, name: `PL${String(Date.now()).slice(-4)}`, seats: 4, shape: "square", x: 0, y: 0, w: 3, h: 3 })).data.id;
    const pillarId = (await register<{ data: { id: string } }>("POST", "/v1/decor", { outlet_id: outletId, area_id: a.id, kind: "pillar", x: 1, y: 1, w: 1, h: 1 })).data.id;
    /** Whether an element is drawn round: its corner radius at least half its shorter side. */
    const round = (l: Locator) => l.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) >= Math.min(el.clientWidth, el.clientHeight) / 2);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInBackOffice(page, SG_ADMIN, devLocal().admin_password, "/floor");
      const plan = page.getByRole("application", { name: `Floor plan for ${a.name}` });
      await expect(async () => {
        await page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name: a.name, exact: true }).click({ timeout: 5_000 });
        await expect(plan).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 120_000 });

      await test.step("the pillar under the table, reached by keyboard, shows its focus ring above it; a press there still takes the table", async () => {
        const pillar = plan.locator(`[data-table-id="${pillarId}"]`);
        const table = plan.locator(`[data-table-id="${tableId}"]`);
        await table.focus();
        await page.keyboard.press("Tab");
        await expect(pillar).toBeFocused();
        const ring = pillar.locator("[data-focus-ring]");
        // The ring is drawn above the table, in the plan's own layers (the pillar takes none of its own), and takes no press.
        await expect(ring).toBeVisible();
        expect(await ring.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
        expect(await pillar.evaluate((el) => getComputedStyle(el).zIndex)).toBe("auto");
        expect(Number(await ring.evaluate((el) => getComputedStyle(el).zIndex))).toBeGreaterThan(Number(await table.evaluate((el) => getComputedStyle(el).zIndex)));
        expect(await ring.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
        // A press at the table's middle, over the focused pillar, is the table's: it is selected and dragged one cell.
        const c = await centre(table);
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-table-id]")?.getAttribute("data-table-id"), c)).toBe(tableId);
        const step = (await table.boundingBox())!.width / 3;
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c.x + step, c.y, { steps: 6 });
        await page.mouse.up();
        await expect(table).toHaveAttribute("aria-pressed", "true");
        await expect(pillar).toHaveAttribute("aria-pressed", "false");
        await expect.poll(async () => (await register<{ data: { x: number } }>("GET", `/v1/tables/${tableId}`)).data.x).toBe(1);
        expect((await a.read()).find((d) => d.id === pillarId)).toMatchObject({ x: 1, y: 1 });
      });

      await test.step("Plant from the tray puts a round plant on the plan", async () => {
        await page.getByRole("button", { name: "Add decor" }).click();
        await page.getByRole("toolbar", { name: "Decor to add" }).getByRole("button", { name: "Plant", exact: true }).click();
        const plant = plan.getByRole("button", { name: "Plant", exact: true });
        await expect(plant).toHaveAttribute("aria-pressed", "true");
        await expect.poll(async () => (await a.read()).filter((d) => d.kind === "plant")).toEqual([expect.objectContaining({ kind: "plant", w: 1, h: 1 })]);
        expect(await round(plant)).toBe(true);
        expect(await round(plan.locator(`[data-table-id="${pillarId}"]`))).toBe(false);
      });

      await test.step("the POS draws the plant round", async () => {
        const plantId = (await a.read()).find((d) => d.kind === "plant")!.id;
        const pos = await browser.newPage({ viewport: { width: 1180, height: 820 } });
        watch.attach(pos);
        try {
          await pairAndSignIn(pos, MANAGER_PIN);
          await pos.getByRole("group", { name: "Areas" }).getByRole("button", { name: a.name }).click();
          const shape = pos.locator(`[data-decor-id="${plantId}"]`);
          await expect(shape).toBeVisible();
          expect(await round(shape)).toBe(true);
          expect(await round(pos.locator(`[data-decor-id="${pillarId}"]`))).toBe(false);
        } finally {
          await pos.close();
        }
      });
    } finally {
      await a.empty();
    }
  });
});
