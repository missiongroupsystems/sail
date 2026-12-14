import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import type { FloorDecor, FloorTable } from "../api/types";
import { FloorCanvas, areaDecor } from "./FloorScreen";

/** Decor on the POS floor: drawn behind the tables wherever the editor shows it, and no change at all to an area without it. */

const AREA = "area-1";
const table = (id: string, x: number, y: number, w = 2, h = 2): FloorTable => ({ id, area_id: AREA, name: id, seats: 4, shape: "rect", x, y, w, h, status: "free", order: null, requests_waiting: 0 }) as unknown as FloorTable;
const tables = [table("T1", 0, 0), table("T2", 3, 0), table("T3", 0, 3, 3, 2)];
const shape = (id: string, x: number, y: number, w: number, h: number): FloorDecor => ({ id, area_id: AREA, kind: "wall", label: id, x, y, w, h });

async function draw(ts: FloorTable[], decor: FloorDecor[]) {
  const view = await mount(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
      <FloorCanvas tables={ts} decor={decor} now={0} receivedAt={0} lateOrders={new Set()} disabled={false} onTable={() => {}} />
    </LocaleProvider>,
  );
  const boxes = [...document.querySelectorAll<HTMLElement>("button")].map((b) => ({ name: b.textContent, style: b.getAttribute("style")?.replace(/--table-[a-z]+:[^;]*;?/g, "") }));
  const decorEls = [...document.querySelectorAll<HTMLElement>("[data-decor-id]")];
  const grid = document.querySelector<HTMLElement>("[data-decor-id], button")?.parentElement?.getAttribute("style") ?? null;
  return { view, boxes, decorEls, grid };
}

/** A box's place on the grid, read back from the px it is drawn at: the pitch is one cell and its gap, across and down. */
const style = (el: Element) => {
  const s = (el as HTMLElement).style;
  return { left: parseFloat(s.left), top: parseFloat(s.top), width: parseFloat(s.width), height: parseFloat(s.height) };
};
const onGrid = (el: Element) => {
  const t1 = style(document.querySelector('[aria-label^="Table T1,"]')!);
  const across = style(document.querySelector('[aria-label^="Table T2,"]')!).left / 3;
  const down = style(document.querySelector('[aria-label^="Table T3,"]')!).top / 3;
  const b = style(el);
  return { x: Math.round((b.left - t1.left) / across), y: Math.round((b.top - t1.top) / down) };
};

test("decor outside the tables' extent is drawn, in the same place against the tables as in the editor", async () => {
  // The tables reach column 5 and row 5. A wall along the bottom edge of the grid and a bar beside the tables lie
  // wholly outside that; the editor shows both, so the POS does, at the cells they were placed on.
  const { decorEls, grid } = await draw(tables, [shape("Wall", 0, 13, 24, 1), shape("Bar", 6, 0, 2, 4)]);
  assert.deepEqual(decorEls.map((d) => d.dataset.decorId), ["Wall", "Bar"]);
  assert.deepEqual(onGrid(decorEls[0]!), { x: 0, y: 13 });
  assert.deepEqual(onGrid(decorEls[1]!), { x: 6, y: 0 });
  // Drawn whole, not cut: 24 cells and the 23 gaps between them.
  const across = style(document.querySelector('[aria-label^="Table T2,"]')!).left / 3;
  const cell = style(document.querySelector('[aria-label^="Table T1,"]')!).width - across;
  assert.ok(Math.abs(style(decorEls[0]!).width - (23 * across + cell)) < 0.5, String(style(decorEls[0]!).width));
  // The drawing reaches the wall's row: it is on screen (or a scroll away), not lost past the edge.
  const height = parseFloat(/height: ([\d.]+)px/.exec(grid ?? "")![1]!);
  assert.ok(style(decorEls[0]!).top + style(decorEls[0]!).height <= height + 0.5, `${grid}`);
});

/** The grid's size in cells, read back from the drawing's px: its width (cells and the gaps between them) and height. */
const gridCells = (grid: string | null) => {
  const across = style(document.querySelector('[aria-label^="Table T2,"]')!).left / 3;
  const down = style(document.querySelector('[aria-label^="Table T3,"]')!).top / 3;
  const cell = style(document.querySelector('[aria-label^="Table T1,"]')!).width - across;
  const cellH = style(document.querySelector('[aria-label^="Table T1,"]')!).height - down;
  const width = parseFloat(/min-width: ([\d.]+)px/.exec(grid ?? "")![1]!);
  const height = parseFloat(/height: ([\d.]+)px/.exec(grid ?? "")![1]!);
  return { cols: Math.round((width + across - cell) / across), rows: Math.round((height + down - cellH) / down) };
};

test("a shape within the tables' reach leaves every table exactly where and as big as with no decor", async () => {
  // The tables reach column 5 and row 5; this wall ends on that very edge. No margin past a shape on the POS, so no change.
  const plain = await draw(tables, []);
  await plain.view.unmount();
  const walled = await draw(tables, [shape("Wall", 4, 3, 1, 2)]);
  assert.deepEqual(walled.boxes, plain.boxes);
  await walled.view.unmount();
  // As reported: tables in columns 10-15 and a wall beside them, at (8, 6) and 1 by 2, inside their bounding box.
  const right = [table("T1", 10, 0), table("T2", 13, 0), table("T3", 10, 3, 3, 2), table("T4", 13, 6, 3, 2)];
  const a = await draw(right, []);
  await a.view.unmount();
  const b = await draw(right, [shape("Wall", 8, 6, 1, 2)]);
  assert.deepEqual(b.boxes, a.boxes);
});

test("a shape past the tables grows the grid by exactly its overhang", async () => {
  const plain = await draw(tables, []);
  assert.deepEqual(gridCells(plain.grid), { cols: 5, rows: 5 });
  await plain.view.unmount();
  // A bar from column 6, 2 wide (to 8), and 4 tall: 3 columns past the tables, no rows.
  const bar = await draw(tables, [shape("Bar", 6, 0, 2, 4)]);
  assert.deepEqual(gridCells(bar.grid), { cols: 8, rows: 5 });
  await bar.view.unmount();
  // A wall 2 rows below the tables (to row 7) and within their columns: 2 rows, no columns.
  const wall = await draw(tables, [shape("Wall", 0, 6, 3, 1)]);
  assert.deepEqual(gridCells(wall.grid), { cols: 5, rows: 7 });
});

test("an area with no decor is drawn byte for byte as before decor", async () => {
  // The markup FloorCanvas drew for this plan before decor reached the POS (react-aria's per-render ids left out).
  const before = readFileSync(join(import.meta.dirname, "FloorScreen.no-decor.html"), "utf8").trimEnd();
  await draw(tables, []);
  assert.equal(document.body.innerHTML.replace(/ id="react-aria[^"]*"/g, ""), before);
});

test("a table over a shape covers all of it in the table's box, its rounded corners included", async () => {
  await draw(tables, [shape("Pillar", 0, 0, 2, 2), shape("Far", 10, 10, 1, 1)]);
  const t1 = document.querySelector('[aria-label^="Table T1,"]')!;
  const covers = [...document.querySelectorAll<HTMLElement>("[data-cover]")];
  // Only the table that lies over a shape gets a cover: the same box as the table, in the floor's colour.
  assert.deepEqual(covers.map((c) => c.dataset.cover), ["T1"]);
  assert.deepEqual(style(covers[0]!), style(t1));
  assert.ok(covers[0]!.classList.contains("bg-bg") && covers[0]!.classList.contains("pointer-events-none"));
  assert.equal(covers[0]!.getAttribute("aria-hidden"), "true");
  assert.ok(!/rounded/.test(covers[0]!.className), "square, so the table's rounded corners show the floor, not the shape");
  // Over the shapes, under the tables.
  const order = [...document.querySelectorAll("[data-decor-id], [data-cover], button")];
  assert.ok(order.indexOf(covers[0]!) > order.indexOf(document.querySelector('[data-decor-id="Pillar"]')!));
  assert.ok(order.indexOf(covers[0]!) < order.indexOf(t1));
});

test("a plant is drawn round", async () => {
  await draw(tables, [{ ...shape("Fern", 6, 6, 1, 1), kind: "plant" }, shape("Post", 8, 6, 1, 1)]);
  assert.ok(document.querySelector('[data-decor-id="Fern"]')!.classList.contains("rounded-full"));
  assert.ok(!document.querySelector('[data-decor-id="Post"]')!.classList.contains("rounded-full"));
});

test("an area with shapes and no tables shows them, and says it has no tables", async () => {
  const empty = await draw([], [shape("Bar", 0, 0, 4, 1)]);
  assert.equal(empty.decorEls.length, 1);
  assert.ok(document.body.textContent?.includes("No tables in this area."));
});

test("a register that sends no decor (one from before it) gives an empty list, not a failure", () => {
  assert.deepEqual(areaDecor({}, AREA), []);
  assert.deepEqual(areaDecor(undefined, AREA), []);
  assert.deepEqual(areaDecor({ decor: [shape("Bar", 0, 0, 2, 1), { ...shape("Other", 0, 0, 2, 1), area_id: "area-2" }] }, AREA).map((d) => d.id), ["Bar"]);
});

test("shapes come before the tables in the page, cannot be pressed or focused, and use the editor's fill and ink", async () => {
  const { decorEls } = await draw(tables, [shape("Bar", 0, 2, 5, 1)]);
  const el = decorEls[0]!;
  const first = document.querySelector("[data-decor-id], button");
  assert.ok(first === el, "the shape is drawn first, so the tables paint over it");
  assert.equal(el.getAttribute("aria-hidden"), "true");
  assert.ok(el.classList.contains("pointer-events-none"));
  assert.ok(el.querySelector("[tabindex], [role], button, a") === null, "nothing in it can be pressed or focused");
  assert.ok(el.classList.contains("bg-rule-strong") && el.classList.contains("text-ink-2"), el.className);
});
