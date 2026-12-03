import type { Locator, Page } from "@playwright/test";
import { devLocal, expect, register, SG_ADMIN, test, WEB } from "./fixtures";

/**
 * The back office's floor editor: the plan fits the page and its own frame, a drag follows the pointer and lands on a
 * whole cell (the same cell as before), X/Y/W/H wait under Advanced, and ready-made tables come from a palette.
 * Each test works in an area of its own, last on the POS floor, so the demo outlet's tables stay as the other specs expect.
 */

type T = { id: string; name: string; area_id: string; seats: number; shape: string; x: number; y: number; w: number; h: number; archived: boolean };
const run = () => String(Date.now()).slice(-5);

async function signIn(page: Page) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(SG_ADMIN);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
}

/**
 * The file's own area (one per run: an area cannot be deleted, and a row of them pushes the plan down the page), with
 * these tables in it and no others: the last test's tables are archived first. Names carry the run.
 */
let shared: { id: string; name: string } | null = null;
async function area(tables: Omit<T, "id" | "area_id" | "archived" | "shape">[]) {
  const { outletId } = devLocal();
  if (!shared) {
    const name = `Plan ${run()}`;
    shared = { id: (await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name, sort: 62 })).data.id, name };
  }
  const { id, name } = shared;
  const read = async () => (await register<{ data: T[] }>("GET", `/v1/tables?outlet_id=${outletId}&area_id=${id}`)).data.filter((t) => !t.archived);
  const archive = async () => {
    for (const t of await read()) await register("PATCH", `/v1/tables/${t.id}`, { archived: true });
  };
  await archive();
  for (const t of tables) await register("POST", "/v1/tables", { outlet_id: outletId, area_id: id, ...t });
  return { name, read, archive };
}

/** The floor page on an area; the plan once it is there. */
async function openArea(page: Page, name: string) {
  await page.goto(`${WEB}/floor`);
  const plan = page.getByRole("application", { name: `Floor plan for ${name}` });
  await expect(async () => {
    await page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name, exact: true }).click({ timeout: 5_000 });
    await expect(plan).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 120_000 });
  // The pointer does not scroll the page: the plan is brought into view first.
  await plan.scrollIntoViewIfNeeded();
  return plan;
}

const cellOf = async (plan: Locator) => Number(await plan.getAttribute("data-cell"));
const box = async (l: Locator) => (await l.boundingBox())!;
/**
 * The ease into a cell still running on the plan's tables. Only the editor's own animation counts: with reduced motion
 * the app's style sheet turns every change into a 1 ms CSS transition, which is not an ease.
 */
const easing = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && !(a instanceof CSSTransition) && !(a instanceof CSSAnimation) && ((a.effect as KeyframeEffect | null)?.target as Element | null)?.matches("[data-table-id]")).length);
/** A dropped or nudged table has eased into its cell. */
const settled = (page: Page) => expect.poll(() => easing(page)).toBe(0);

// The owner's set-up: six 2 × 2 tables in two rows of three from 0,0 with a cell between, and one long table.
const OWNER = (k: string) => [
  ...[2, 2, 4, 4, 4, 6].map((seats, i) => ({ name: `${k}-${i + 1}`, seats, x: (i % 3) * 3, y: Math.floor(i / 3) * 3, w: 2, h: 2 })),
  { name: `${k}-Long`, seats: 20, x: 9, y: 0, w: 14, h: 5 },
];

test.describe("floor editor", () => {
  test("the page never scrolls sideways and the table card stays on screen, from 1024 px up", async ({ page }) => {
    test.setTimeout(300_000);
    const k = run();
    const a = await area(OWNER(k));
    try {
      await signIn(page);
      for (const width of [1360, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const plan = await openArea(page, a.name);
        await plan.getByRole("button", { name: new RegExp(`^${k}-Long,`) }).click();
        const card = page.locator("main aside");
        await expect(card.getByRole("heading", { name: `${k}-Long` })).toBeVisible();
        const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        expect(m.scroll, `no sideways scroll at ${width}`).toBeLessThanOrEqual(m.client);
        const c = await box(card);
        expect(c.x, `card inside the viewport at ${width}`).toBeGreaterThanOrEqual(0);
        expect(c.x + c.width, `card inside the viewport at ${width}`).toBeLessThanOrEqual(m.client);
        // The plan is inside the page's width, and the whole grid fits its frame: nothing scrolls inside it either.
        const p = await box(plan);
        expect(p.x + p.width).toBeLessThanOrEqual(m.client);
        const frame = await plan.evaluate((el) => ({ scroll: el.parentElement!.scrollWidth, client: el.parentElement!.clientWidth }));
        expect(frame.scroll, `the plan fits its frame at ${width}`).toBeLessThanOrEqual(frame.client);
      }
    } finally {
      await a.archive();
    }
  });

  test("a table at 0,0 and one at the far edge keep their outline, ring and handle inside the frame", async ({ page }) => {
    test.setTimeout(240_000);
    const k = run();
    const a = await area([
      { name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 },
      { name: `${k}-Z`, seats: 2, x: 22, y: 12, w: 2, h: 2 },
    ]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      const plan = await openArea(page, a.name);
      const frame = await box(plan);
      for (const n of ["A", "Z"]) {
        const tile = plan.getByRole("button", { name: new RegExp(`^${k}-${n},`) });
        await tile.click();
        await expect(tile).toHaveAttribute("aria-pressed", "true");
        const b = await box(tile);
        // The ring is the outline: its width plus its offset, outside the table's box.
        const ring = await tile.evaluate((el) => {
          const s = getComputedStyle(el);
          return parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
        });
        expect(ring).toBeGreaterThan(0);
        const h = await box(tile.locator("[data-resize]"));
        const left = Math.min(b.x - ring, h.x);
        const top = Math.min(b.y - ring, h.y);
        const right = Math.max(b.x + b.width + ring, h.x + h.width);
        const bottom = Math.max(b.y + b.height + ring, h.y + h.height);
        expect(left - frame.x, `${n}: clear of the frame's left`).toBeGreaterThanOrEqual(2);
        expect(top - frame.y, `${n}: clear of the frame's top`).toBeGreaterThanOrEqual(2);
        expect(frame.x + frame.width - right, `${n}: clear of the frame's right`).toBeGreaterThanOrEqual(2);
        expect(frame.y + frame.height - bottom, `${n}: clear of the frame's bottom`).toBeGreaterThanOrEqual(2);
      }
    } finally {
      await a.archive();
    }
  });

  for (const motion of ["no-preference", "reduce"] as const) {
    test(`a drag follows the pointer, shows where it lands, and saves the same whole cells as before (motion: ${motion})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.emulateMedia({ reducedMotion: motion });
      const k = run();
      const a = await area(OWNER(k));
      try {
        await signIn(page);
        await page.setViewportSize({ width: 1360, height: 900 });
        const plan = await openArea(page, a.name);
        const cell = await cellOf(plan);
        const tile = plan.getByRole("button", { name: new RegExp(`^${k}-5,`) });
        const start = await box(tile);
        const ghost = plan.locator("[data-ghost]");

        await test.step("mid-drag the table is off the grid, and the ghost is on it", async () => {
          await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
          await page.mouse.down();
          // 1.6 cells across and a third of a cell down.
          await page.mouse.move(start.x + start.width / 2 + 1.6 * cell, start.y + start.height / 2 + cell / 3, { steps: 8 });
          // Off the grid: 1.6 cells across and a third down, as the pointer is.
          await expect.poll(async () => Math.abs((await box(tile)).x - start.x - 1.6 * cell), { message: "follows the pointer across" }).toBeLessThan(2);
          await expect.poll(async () => Math.abs((await box(tile)).y - start.y - cell / 3), { message: "follows the pointer down" }).toBeLessThan(2);
          await expect(ghost).toBeVisible();
          const g = await box(ghost);
          // The ghost sits on whole cells: two across (1.6 rounds to 2), none down.
          expect(Math.abs(g.x - start.x - 2 * cell)).toBeLessThan(1.5);
          expect(Math.abs(g.y - start.y)).toBeLessThan(1.5);
          // Not saved yet.
          await expect(tile).toHaveAttribute("data-x", "3");
        });

        await test.step("released, it lands on that cell and saves it", async () => {
          const target = await box(ghost);
          // Every ease the plan starts on a table, with its length.
          await page.evaluate(() => {
            const w = window as unknown as { eases: number[] };
            w.eases = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (this: Element, frames, options) {
              if (this.matches("[data-table-id]")) w.eases.push(typeof options === "object" ? Number(options.duration) : Number(options));
              return animate.call(this, frames, options);
            };
          });
          await page.mouse.up();
          await expect(ghost).toHaveCount(0);
          // It eases into the cell (one table, 120 to 180 ms) once the plan has the cell, unless motion is reduced; either
          // way it ends on the same cell.
          const eases = () => page.evaluate(() => (window as unknown as { eases: number[] }).eases);
          if (motion !== "reduce") await expect.poll(async () => (await eases()).length).toBeGreaterThan(0);
          await settled(page);
          if (motion === "reduce") expect(await eases()).toEqual([]);
          else {
            expect(await eases()).toHaveLength(1);
            expect((await eases())[0]).toBeGreaterThanOrEqual(120);
            expect((await eases())[0]).toBeLessThanOrEqual(180);
          }
          await expect.poll(async () => Math.abs((await box(tile)).x - target.x)).toBeLessThan(1.5);
          await expect.poll(async () => Math.abs((await box(tile)).y - target.y)).toBeLessThan(1.5);
          // Before this change a drag of 1.6 cells across and a third down saved x + 2, y + 0: it still does.
          await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-5`)).toMatchObject({ x: 5, y: 3, w: 2, h: 2 });
          // The other tables did not move.
          const others = (await a.read()).filter((t) => t.name !== `${k}-5`);
          expect(others.map((t) => [t.name, t.x, t.y])).toEqual(OWNER(k).filter((t) => t.name !== `${k}-5`).map((t) => [t.name, t.x, t.y]));
        });

        await test.step("a drag of whole cells saves whole cells, back and down", async () => {
          const b = await box(tile);
          await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
          await page.mouse.down();
          await page.mouse.move(b.x + b.width / 2 - 2 * cell, b.y + b.height / 2 + cell, { steps: 10 });
          await page.mouse.up();
          await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-5`)).toMatchObject({ x: 3, y: 4 });
          await settled(page);
        });

        await test.step("an arrow key nudges one cell", async () => {
          await tile.focus();
          await page.keyboard.press("ArrowRight");
          await expect(tile).toHaveAttribute("data-x", "4");
          await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-5`)!.x).toBe(4);
          await settled(page);
        });

        if (motion === "reduce") {
          await test.step("with reduced motion nothing eases", async () => {
            const b = await box(tile);
            await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
            await page.mouse.down();
            await page.mouse.move(b.x + b.width / 2 + cell, b.y + b.height / 2, { steps: 5 });
            await page.mouse.up();
            expect(await easing(page)).toBe(0);
            await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-5`)!.x).toBe(5);
          });
        }
      } finally {
        await a.archive();
      }
    });
  }

  test("X, Y, W and H wait under Advanced, closed for each table, and still save", async ({ page }) => {
    test.setTimeout(240_000);
    const k = run();
    const a = await area([{ name: `${k}-A`, seats: 2, x: 1, y: 1, w: 2, h: 2 }, { name: `${k}-B`, seats: 2, x: 5, y: 1, w: 2, h: 2 }]);
    try {
      await signIn(page);
      const plan = await openArea(page, a.name);
      const card = page.locator("main aside");
      await plan.getByRole("button", { name: new RegExp(`^${k}-A,`) }).click();
      for (const f of ["X", "Y", "W", "H"]) await expect(card.getByRole("textbox", { name: f, exact: true })).toBeHidden();
      // Keyboard: the disclosure is reached and opened like any button.
      const advanced = card.getByText("Advanced", { exact: true });
      await advanced.focus();
      await page.keyboard.press("Enter");
      await expect(card.getByRole("textbox", { name: "X", exact: true })).toHaveValue("1");
      await card.getByRole("textbox", { name: "X", exact: true }).fill("8");
      await card.getByRole("textbox", { name: "W", exact: true }).fill("3");
      await card.getByRole("textbox", { name: "W", exact: true }).blur();
      await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-A`)).toMatchObject({ x: 8, y: 1, w: 3, h: 2 });
      await expect(plan.getByRole("button", { name: new RegExp(`^${k}-A,`) })).toHaveAttribute("data-x", "8");
      // Another table opens with Advanced closed: nothing is remembered.
      await plan.getByRole("button", { name: new RegExp(`^${k}-B,`) }).click();
      await expect(card.getByRole("heading", { name: `${k}-B` })).toBeVisible();
      await expect(card.getByRole("textbox", { name: "X", exact: true })).toBeHidden();
    } finally {
      await a.archive();
    }
  });

  test("Add table offers ready-made tables: a click, a drag or Enter puts one on the plan, of that shape and seats, at a free place", async ({ page }) => {
    test.setTimeout(300_000);
    const k = run();
    const a = await area(OWNER(k));
    const clear = (t: T, all: T[]) => all.filter((o) => o.id !== t.id && !o.archived).every((o) => t.x >= o.x + o.w || o.x >= t.x + t.w || t.y >= o.y + o.h || o.y >= t.y + t.h);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      const plan = await openArea(page, a.name);
      const palette = page.getByRole("toolbar", { name: "Tables to add" });
      await expect(palette).toHaveCount(0);
      const addTable = page.getByRole("button", { name: "Add table" });
      await addTable.click();
      // One tray of shapes drawn to scale, each with its seats; the shape's name is for assistive technology.
      await expect(palette.getByRole("button")).toHaveText(["2 seats", "4 seats", "4 seats", "6 seats", "8 seats", "1 seat"]);
      await expect(palette.getByRole("button", { name: "Square for 2, 2 seats" })).toBeVisible();
      await expect(palette).toHaveAccessibleDescription("Drag one onto the plan, or select it to add it.");
      // Said to assistive technology only: nothing on screen carries the sentence.
      const hint = page.getByText("Drag one onto the plan");
      await expect(hint).toHaveCount(1);
      expect((await box(hint)).width, "the description is visually hidden").toBeLessThanOrEqual(1);

      let known = new Set((await a.read()).map((t) => t.id));
      const added = async () => {
        let t: T | undefined;
        await expect.poll(async () => (t = (await a.read()).find((x) => !known.has(x.id)))).toBeTruthy();
        known = new Set((await a.read()).map((x) => x.id));
        await expect(plan.getByRole("button", { name: new RegExp(`^${t!.name},`) })).toHaveAttribute("aria-pressed", "true");
        return t!;
      };

      await test.step("a click adds a Round for 4 at a free place, selected and focused before the register answers", async () => {
        // The save is held back (1.5 s here, so a slow runner cannot blur it; the unit test holds it 500 ms): the table
        // is on the plan, selected and focused, long before.
        let answered = false;
        await page.route("**/v1/tables", async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          await new Promise((r) => setTimeout(r, 1500));
          await route.fallback();
          answered = true;
        });
        await palette.getByRole("button", { name: "Round for 4" }).click();
        const tile = plan.getByRole("button", { name: /^T\d+, 4 seats, round/ }).and(page.locator('[aria-pressed="true"]'));
        await expect(tile).toBeFocused({ timeout: 1000 });
        expect(answered, "the table showed before the answer").toBe(false);
        const at = { x: await tile.getAttribute("data-x"), y: await tile.getAttribute("data-y") };
        const t = await added();
        await page.unroute("**/v1/tables");
        // The answer moved nothing and kept the selection.
        await expect(tile).toHaveAttribute("data-x", at.x!);
        await expect(tile).toHaveAttribute("data-y", at.y!);
        await expect(tile).toHaveAttribute("aria-pressed", "true");
        expect(t).toMatchObject({ shape: "round", seats: 4, w: 3, h: 3 });
        expect(t.name).toMatch(/^T\d+$/);
        expect(clear(t, await a.read()), `${t.name} at ${t.x},${t.y} is clear of the others`).toBe(true);
        await expect(plan.getByRole("button", { name: new RegExp(`^${t.name}, 4 seats, round`) })).toHaveAttribute("aria-pressed", "true");
      });

      await test.step("a drag drops a Square for 2 where it is let go", async () => {
        const cell = await cellOf(plan);
        const item = await box(palette.getByRole("button", { name: "Square for 2" }));
        // The plan's first cell, from the table at 0,0 (drawn inside its cells).
        const corner = await box(plan.getByRole("button", { name: new RegExp(`^${k}-1,`) }));
        const inset = (2 * cell - corner.width) / 2;
        const originX = corner.x - inset;
        const originY = corner.y - inset;
        // Under the second column of tables, in the empty rows 5 and 6 (the Round for 4 went to 0,6). Held by its middle.
        const dropX = originX + 4.2 * cell;
        const dropY = originY + 6 * cell;
        await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2);
        await page.mouse.down();
        await page.mouse.move(dropX - 40, dropY - 40, { steps: 6 });
        await page.mouse.move(dropX, dropY, { steps: 4 });
        await expect(plan.locator("[data-ghost]")).toBeVisible();
        await page.mouse.up();
        const t = await added();
        expect(t).toMatchObject({ shape: "square", seats: 2, w: 2, h: 2, x: 3, y: 5 });
        expect(clear(t, await a.read())).toBe(true);
      });

      await test.step("Enter on a palette item adds it and gives it the focus", async () => {
        await palette.getByRole("button", { name: "Long for 8" }).focus();
        await page.keyboard.press("Enter");
        const t = await added();
        expect(t).toMatchObject({ shape: "rect", seats: 8, w: 6, h: 3 });
        expect(clear(t, await a.read())).toBe(true);
        const tile = plan.getByRole("button", { name: new RegExp(`^${t.name}, 8 seats, rect`) });
        await expect(tile).toBeFocused();
        // The focused table moves with the arrow keys straight away.
        await page.keyboard.press("ArrowLeft");
        await expect.poll(async () => (await a.read()).find((x) => x.id === t.id)!.x).toBe(t.x - 1);
      });

      await test.step("the arrow keys move along the tray, and Escape closes it and gives the focus back to Add table", async () => {
        await palette.getByRole("button", { name: "Square for 2" }).focus();
        await page.keyboard.press("ArrowRight");
        await expect(palette.getByRole("button", { name: "Square for 4" })).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(palette).toHaveCount(0);
        await expect(addTable).toBeFocused();
        await expect(addTable).toHaveAttribute("aria-expanded", "false");
      });
    } finally {
      await a.archive();
    }
  });

  test("an area with no tables says so, calmly, and takes a table from the palette", async ({ page }) => {
    test.setTimeout(240_000);
    const a = await area([]);
    try {
      await signIn(page);
      const plan = await openArea(page, a.name);
      await expect(plan.getByText(`No tables in ${a.name} yet`)).toBeVisible();
      await page.getByRole("button", { name: "Add table" }).click();
      await page.getByRole("toolbar", { name: "Tables to add" }).getByRole("button", { name: "Square for 4" }).click();
      await expect.poll(async () => (await a.read()).length).toBe(1);
      expect((await a.read())[0]).toMatchObject({ x: 0, y: 0, shape: "square", seats: 4 });
      await expect(plan.getByText(`No tables in ${a.name} yet`)).toHaveCount(0);
    } finally {
      await a.archive();
    }
  });
});

/** The plan in the middle of the screen, so a pointer on it is clear of the edges, where a held pointer scrolls the page. */
const centre = (plan: Locator) => plan.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
/** A point kept 48 px inside the viewport (a held pointer within 32 px of its edge scrolls the page). */
const inside = (page: Page, x: number, y: number) => {
  const v = page.viewportSize()!;
  return [Math.min(Math.max(x, 48), v.width - 48), Math.min(Math.max(y, 48), v.height - 48)] as const;
};
/** The window on the grid the plan shows now: "x0,y0,cols,rows". */
const viewOf = (plan: Locator) => plan.getAttribute("data-view");
/** The top-left corner (px) of the plan's cell 0,0, from a table at a known cell (drawn inside its cells). */
async function origin(plan: Locator, anchor: Locator, at: { x: number; y: number }) {
  const cell = await cellOf(plan);
  const b = await box(anchor);
  const w = Number(await anchor.getAttribute("data-w"));
  const inset = (w * cell - b.width) / 2;
  return { x: b.x - inset - at.x * cell, y: b.y - inset - at.y * cell, cell };
}

test.describe("floor editor: the whole grid in one drag", () => {
  test("one drag takes a table from 0,0 to any cell, the far corner included, though the plan opens small", async ({ page }) => {
    test.setTimeout(300_000);
    const k = run();
    const a = await area([
      { name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 },
      { name: `${k}-B`, seats: 2, x: 0, y: 3, w: 2, h: 2 },
    ]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      for (const [to, want] of [["corner", { x: 22, y: 12 }], ["cell", { x: 18, y: 10 }]] as const) {
        await test.step(`to ${want.x},${want.y}`, async () => {
          const id = (await a.read()).find((t) => t.name === `${k}-A`)!.id;
          await register("PATCH", `/v1/tables/${id}`, { x: 0, y: 0 });
          const plan = await openArea(page, a.name);
          await expect(plan).toHaveAttribute("data-view", "0,0,10,7");
          await centre(plan);
          const tile = plan.getByRole("button", { name: new RegExp(`^${k}-A,`) });
          const anchor = plan.getByRole("button", { name: new RegExp(`^${k}-B,`) });
          const s = await box(tile);
          const p = await box(plan);
          await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
          await page.mouse.down();
          // Past the plan's far corner: the plan grows ahead of the table, to the whole grid, while the pointer is held there.
          await page.mouse.move(...inside(page, p.x + p.width - 4, p.y + p.height - 4), { steps: 12 });
          await expect.poll(() => viewOf(plan), { timeout: 10_000 }).toBe("0,0,24,14");
          // The tables ease to the grown window's cells: measure them once they are there.
          await settled(page);
          if (to === "cell") {
            // The pointer goes to the middle of cells 18..20 × 10..12 as the grown plan draws them; the table, held by its middle, follows.
            const o = await origin(plan, anchor, { x: 0, y: 3 });
            await page.mouse.move(o.x + 19 * o.cell, o.y + 11 * o.cell, { steps: 6 });
            const g = await box(plan.locator("[data-ghost]"));
            expect(Math.abs(g.x - (o.x + 18 * o.cell)), "the ghost is on 18,10").toBeLessThan(o.cell / 2);
            const t = await box(tile);
            expect(Math.abs(t.x + t.width / 2 - (o.x + 19 * o.cell)), "the table is under the pointer").toBeLessThan(1.5);
            expect(Math.abs(t.y + t.height / 2 - (o.y + 11 * o.cell)), "the table is under the pointer").toBeLessThan(1.5);
          }
          await page.mouse.up();
          await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-A`)).toMatchObject({ ...want, w: 2, h: 2 });
          await settled(page);
          await expect(tile).toHaveAttribute("data-x", String(want.x));
          // At rest the plan is the layout and its margin again.
          await expect(plan).toHaveAttribute("data-view", `0,0,${Math.min(24, want.x + 4)},14`);
        });
      }
    } finally {
      await a.archive();
    }
  });

  test("a fast fling let go at once is saved on the cell its outline shows, and the table does not jump after", async ({ page }) => {
    test.setTimeout(240_000);
    const k = run();
    const a = await area([{ name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 }]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      const plan = await openArea(page, a.name);
      await expect(plan).toHaveAttribute("data-view", "0,0,10,6");
      await centre(plan);
      const tile = plan.getByRole("button", { name: new RegExp(`^${k}-A,`) });
      const o = await origin(plan, tile, { x: 0, y: 0 });
      await page.mouse.move(o.x + o.cell, o.y + o.cell);
      await page.mouse.down();
      // In one move to where column 18 is drawn while the window is 10 columns wide, and let go straight away: the
      // window has had no time to step towards it.
      await page.mouse.move(...inside(page, o.x + 19 * o.cell, o.y + o.cell));
      const ghost = await plan.locator("[data-ghost]").evaluate((el) => ({ x: Number((el as HTMLElement).dataset.x), y: Number((el as HTMLElement).dataset.y), box: el.getBoundingClientRect().toJSON() as DOMRect }));
      await page.mouse.up();
      await expect.poll(async () => (await a.read())[0]).toMatchObject({ x: ghost.x, y: ghost.y, w: 2, h: 2 });
      await settled(page);
      await page.waitForTimeout(500);
      await settled(page);
      await expect(tile).toHaveAttribute("data-x", String(ghost.x));
      await expect(tile).toHaveAttribute("data-y", String(ghost.y));
      // Where the outline was when it was let go, give or take the table's inset inside its cells.
      const t = await box(tile);
      expect(Math.abs(t.x + t.width / 2 - (ghost.box.x + ghost.box.width / 2)), "no jump across").toBeLessThan(1.5);
      expect(Math.abs(t.y + t.height / 2 - (ghost.box.y + ghost.box.height / 2)), "no jump down").toBeLessThan(1.5);
    } finally {
      await a.archive();
    }
  });

  test("a table from the palette lands where it is dropped, far from the others, and never on top of one", async ({ page }) => {
    test.setTimeout(300_000);
    const k = run();
    const a = await area([
      { name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 },
      { name: `${k}-B`, seats: 2, x: 0, y: 3, w: 2, h: 2 },
    ]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      const plan = await openArea(page, a.name);
      await page.getByRole("button", { name: "Add table" }).click();
      const palette = page.getByRole("toolbar", { name: "Tables to add" });
      const anchor = plan.getByRole("button", { name: new RegExp(`^${k}-B,`) });
      const added = async (n: number) => {
        await expect.poll(async () => (await a.read()).length).toBe(n);
        return (await a.read()).find((t) => !t.name.startsWith(k))!;
      };

      await test.step("dropped on a table, it lands on the nearest free place, where the outline showed it", async () => {
        await centre(plan);
        const item = await box(palette.getByRole("button", { name: "Square for 2" }));
        const o = await origin(plan, anchor, { x: 0, y: 3 });
        await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2);
        await page.mouse.down();
        // On A's middle (cells 0..2 × 0..2): the nearest free 2 × 2 is 2,0.
        await page.mouse.move(o.x + o.cell, o.y + o.cell, { steps: 10 });
        const g = await box(plan.locator("[data-ghost]"));
        expect(Math.abs(g.x - (o.x + 2 * o.cell))).toBeLessThan(o.cell / 2);
        expect(Math.abs(g.y - o.y)).toBeLessThan(o.cell / 2);
        await page.mouse.up();
        expect(await added(3)).toMatchObject({ x: 2, y: 0, w: 2, h: 2 });
      });

      await test.step("dropped far from the tables, past the plan's first window", async () => {
        await settled(page);
        await centre(plan);
        const item = await box(palette.getByRole("button", { name: "Square for 2" }));
        const p = await box(plan);
        await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2);
        await page.mouse.down();
        await page.mouse.move(...inside(page, p.x + p.width - 30, p.y + p.height - 30), { steps: 12 });
        await expect.poll(() => viewOf(plan), { timeout: 10_000 }).toBe("0,0,24,14");
        await settled(page);
        const o = await origin(plan, anchor, { x: 0, y: 3 });
        await page.mouse.move(o.x + 19 * o.cell, o.y + 11 * o.cell, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => (await a.read()).length).toBe(4);
        expect((await a.read()).find((t) => !t.name.startsWith(k) && t.x !== 2)).toMatchObject({ x: 18, y: 10, w: 2, h: 2 });
      });
    } finally {
      await a.archive();
    }
  });

  test("a second finger on another table does not take the drag, and a cancelled touch puts the table back", async ({ page }) => {
    test.setTimeout(240_000);
    const k = run();
    const a = await area([
      { name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 },
      { name: `${k}-B`, seats: 2, x: 6, y: 0, w: 2, h: 2 },
    ]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 900 });
      const plan = await openArea(page, a.name);
      const cell = await cellOf(plan);
      const A = plan.getByRole("button", { name: new RegExp(`^${k}-A,`) });
      const B = plan.getByRole("button", { name: new RegExp(`^${k}-B,`) });
      const at = async (l: Locator) => {
        const b = await box(l);
        return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
      };
      const a0 = await at(A);
      const b0 = await at(B);
      // Two fingers, as a tablet sends them: real touches, each with its own pointer id.
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", points: { x: number; y: number; id: number }[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });

      await test.step("two fingers: only the first one's table moves", async () => {
        const one = { ...a0, id: 1 };
        await touch("touchStart", [one]);
        for (let i = 1; i <= 4; i++) await touch("touchMove", [{ ...one, y: a0.y + (i / 2) * cell }]);
        const held = { ...one, y: a0.y + 2 * cell };
        await touch("touchStart", [held, { ...b0, id: 2 }]);
        for (let i = 1; i <= 4; i++) await touch("touchMove", [held, { ...b0, id: 2, y: b0.y + i * cell }]);
        await touch("touchEnd", [held]);
        await touch("touchEnd", []);
        await expect.poll(async () => (await a.read()).map((t) => [t.name, t.x, t.y]).sort()).toEqual([[`${k}-A`, 0, 2], [`${k}-B`, 6, 0]]);
        await settled(page);
      });

      await test.step("a cancelled touch puts the table back and saves nothing", async () => {
        const start = await box(A);
        const p = await at(A);
        await touch("touchStart", [{ ...p, id: 3 }]);
        for (let i = 1; i <= 4; i++) await touch("touchMove", [{ ...p, id: 3, x: p.x + i * cell }]);
        await touch("touchCancel", []);
        await expect(plan.locator("[data-ghost]")).toHaveCount(0);
        await settled(page);
        await expect.poll(async () => Math.abs((await box(A)).x - start.x)).toBeLessThan(1.5);
        await page.waitForTimeout(500);
        expect((await a.read()).find((t) => t.name === `${k}-A`)).toMatchObject({ x: 0, y: 2 });
      });
    } finally {
      await a.archive();
    }
  });

  test("on a short screen a table is dragged to rows below the fold: the page scrolls while the pointer is held at its edge", async ({ page }) => {
    test.setTimeout(240_000);
    const k = run();
    const a = await area([
      { name: `${k}-A`, seats: 2, x: 0, y: 0, w: 2, h: 2 },
      { name: `${k}-Z`, seats: 2, x: 22, y: 12, w: 2, h: 2 },
    ]);
    try {
      await signIn(page);
      await page.setViewportSize({ width: 1360, height: 380 });
      const plan = await openArea(page, a.name);
      // The plan's top at the top of the screen: its last rows are below the fold.
      await plan.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
      const p = await box(plan);
      expect(p.y + p.height, "the plan's last rows are below the fold").toBeGreaterThan(380 + 30);
      const s = await box(plan.getByRole("button", { name: new RegExp(`^${k}-A,`) }));
      const scrolled = () => page.evaluate(() => window.scrollY);
      const top = await scrolled();
      await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
      await page.mouse.down();
      await page.mouse.move(s.x + s.width / 2, 376, { steps: 12 });
      // Held at the bottom edge until the table is in the last row.
      await expect.poll(scrolled, { timeout: 10_000 }).toBeGreaterThan(top);
      await expect.poll(async () => {
        const g = await plan.locator("[data-ghost]").boundingBox();
        const q = await box(plan);
        return g ? Math.round(q.y + q.height - (g.y + g.height)) : -1;
      }, { timeout: 15_000 }).toBeLessThan(40);
      await page.mouse.up();
      await expect.poll(async () => (await a.read()).find((t) => t.name === `${k}-A`)).toMatchObject({ x: 0, y: 12 });
    } finally {
      await a.archive();
    }
  });
});
