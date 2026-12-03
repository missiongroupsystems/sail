import type { Page } from "@playwright/test";
import { devLocal, expect, leaveToday, register, SG_ADMIN, test, WEB } from "./fixtures";

/**
 * Floor & QR fits the plan to its tables: a new outlet's six small tables from 0,0 sit in the middle of the plan with
 * room round them, not in the corner of a large empty sheet; the page never scrolls sideways and the table panel is
 * never cut off; and a drag still saves the cell it is dropped on.
 */

type T = { id: string; name: string; x: number; y: number; w: number; h: number };

async function signIn(page: Page) {
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(SG_ADMIN);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
  await leaveToday(page);
}

async function openArea(page: Page, name: string) {
  await page.goto(`${WEB}/floor`);
  await expect(async () => {
    await page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name, exact: true }).click({ timeout: 5_000 });
    await expect(page.getByRole("navigation", { name: "Areas" }).getByRole("button", { name, exact: true })).toHaveAttribute("aria-current", "true", { timeout: 5_000 });
  }).toPass({ timeout: 120_000 });
}

test("Floor & QR: six tables from 0,0 sit centred with room round them, at every laptop width, and a drag saves its cell", async ({ page }) => {
  test.setTimeout(300_000);
  const { outletId } = devLocal();
  const stamp = String(Date.now()).slice(-5);
  const areaName = `Fit ${stamp}`;
  // An area of its own, last on the POS floor, so the demo outlet's tables stay as the other specs expect them.
  const area = await register<{ data: { id: string } }>("POST", "/v1/areas", { outlet_id: outletId, name: areaName, sort: 62 });
  const empty = `Empty ${stamp}`;
  await register("POST", "/v1/areas", { outlet_id: outletId, name: empty, sort: 63 });
  const seats = [2, 2, 4, 4, 4, 6];
  const made: T[] = [];
  for (let i = 0; i < 6; i++) made.push((await register<{ data: T }>("POST", "/v1/tables", { outlet_id: outletId, area_id: area.data.id, name: `F${stamp}-${i + 1}`, seats: seats[i], x: (i % 3) * 3, y: Math.floor(i / 3) * 3, w: 2, h: 2 })).data);
  const read = async (id: string) => (await register<{ data: T[] }>("GET", `/v1/tables?outlet_id=${outletId}&area_id=${area.data.id}`)).data.find((t) => t.id === id)!;

  try {
    await signIn(page);
    const plan = page.getByRole("application", { name: `Floor plan for ${areaName}` });
    const panel = page.locator("aside").filter({ has: page.getByRole("heading", { level: 2 }) });
    const tile = (i: number) => plan.getByRole("button", { name: new RegExp(`^F${stamp}-${i},`) });

    for (const width of [1024, 1280, 1360, 1440, 1920]) {
      await test.step(`at ${width}px the page does not scroll sideways and the table panel is in full view`, async () => {
        await page.setViewportSize({ width, height: 860 });
        await openArea(page, areaName);
        await tile(1).click();
        await expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue(`F${stamp}-1`);
        const fit = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        expect(fit.scroll, "no sideways scroll").toBeLessThanOrEqual(fit.client);
        const card = (await panel.boundingBox())!;
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width, "the panel's right edge is inside the window").toBeLessThanOrEqual(fit.client);
      });
    }

    await page.setViewportSize({ width: 1360, height: 860 });
    await openArea(page, areaName);
    const cell = await plan.evaluate((el) => parseFloat((el as HTMLElement).style.backgroundSize));

    await test.step("at 1360px the six tables sit in the middle of the plan, two empty cells or more on every side", async () => {
      const box = (await plan.boundingBox())!;
      const tiles = await Promise.all([1, 2, 3, 4, 5, 6].map(async (i) => (await tile(i).boundingBox())!));
      const left = Math.min(...tiles.map((b) => b.x)) - box.x;
      const right = box.x + box.width - Math.max(...tiles.map((b) => b.x + b.width));
      const top = Math.min(...tiles.map((b) => b.y)) - box.y;
      const bottom = box.y + box.height - Math.max(...tiles.map((b) => b.y + b.height));
      expect(Math.abs(left - right), `centred across: ${left} and ${right}`).toBeLessThanOrEqual(2);
      expect(Math.abs(top - bottom), `centred down: ${top} and ${bottom}`).toBeLessThanOrEqual(2);
      for (const gap of [left, right, top, bottom]) expect(gap, "room round the tables").toBeGreaterThanOrEqual(2 * cell);
      // Down the plan there is that room and no more: the plan is as tall as its tables, not a fixed sheet.
      expect(top).toBeLessThan(3 * cell);
      // The tables read at a comfortable size: neither specks nor posters.
      expect(tiles[0]!.width).toBeGreaterThanOrEqual(60);
      expect(tiles[0]!.width).toBeLessThanOrEqual(100);
      // Name and seats inside the card, nothing cut off.
      const name = tile(1).locator("span.font-heading");
      expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(tile(6)).toContainText("6");
    });

    await test.step("a drag saves the cell it is dropped on, as the grid has always counted it", async () => {
      const b = (await tile(6).boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2 + 2 * cell, b.y + b.height / 2 + cell, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await read(made[5]!.id))).toMatchObject({ x: 8, y: 4, w: 2, h: 2 });
      await expect(panel.getByRole("textbox", { name: "X", exact: true })).toHaveValue("8");
      await expect(panel.getByRole("textbox", { name: "Y", exact: true })).toHaveValue("4");
      // The plan grew to keep room round the moved table: it is still fully on the plan.
      const box = (await plan.boundingBox())!;
      const moved = (await tile(6).boundingBox())!;
      expect(moved.x + moved.width).toBeLessThan(box.x + box.width);
      expect(moved.y + moved.height).toBeLessThan(box.y + box.height);
    });

    await test.step("a corner drag resizes, an arrow key nudges, and typed X and Y move the table", async () => {
      await tile(2).click();
      const corner = tile(2).locator("[role=presentation]");
      const c = (await corner.boundingBox())!;
      const now = await plan.evaluate((el) => parseFloat((el as HTMLElement).style.backgroundSize));
      await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
      await page.mouse.down();
      await page.mouse.move(c.x + c.width / 2 + now, c.y + c.height / 2, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await read(made[1]!.id))).toMatchObject({ x: 3, y: 0, w: 3, h: 2 });

      await tile(1).focus();
      await page.keyboard.press("ArrowDown");
      await expect.poll(async () => (await read(made[0]!.id))).toMatchObject({ x: 0, y: 1 });

      await tile(4).click();
      await panel.getByRole("textbox", { name: "X", exact: true }).fill("12");
      await panel.getByRole("textbox", { name: "X", exact: true }).blur();
      await expect.poll(async () => (await read(made[3]!.id))).toMatchObject({ x: 12, y: 3 });
      await expect(tile(4)).toHaveAttribute("data-x", "12");
    });

    await test.step("an area with no tables says so and offers Add table, with no empty plan", async () => {
      await openArea(page, empty);
      await expect(page.getByText(`No tables in ${empty} yet.`)).toBeVisible();
      await expect(page.getByRole("application", { name: `Floor plan for ${empty}` })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add table" })).toHaveCount(2);
    });
  } finally {
    for (const t of made) await register("PATCH", `/v1/tables/${t.id}`, { archived: true });
  }
});
