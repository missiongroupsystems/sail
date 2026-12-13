import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import type { FloorDecor, FloorTable } from "../api/types";
import { FloorCanvas, areaDecor } from "./FloorScreen";

/** Decor on the POS floor: drawn behind the tables, cut to the grid the tables set, and never a reason for that grid to change. */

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

test("a shape far out on the plan leaves every table where it was, at the size it was, on the same grid", async () => {
  const before = await draw(tables, []);
  assert.equal(before.boxes.length, 3);
  await before.view.unmount();
  const after = await draw(tables, [shape("Far wall", 40, 30, 10, 1), shape("Near bar", 0, 2, 5, 1)]);
  assert.deepEqual(after.boxes, before.boxes);
  assert.equal(after.grid, before.grid, "the drawing keeps its size: nothing new to scroll to");
  // The far one is outside the grid the tables set, so it is not drawn; the near one is.
  assert.deepEqual(after.decorEls.map((d) => d.dataset.decorId), ["Near bar"]);
});

test("a shape that runs past the tables' grid is cut at its edge", async () => {
  // The tables reach column 5 and row 5; a wall from column 4, 6 long, is drawn 1 column wide.
  const cut = await draw(tables, [shape("Long wall", 4, 2, 6, 1)]);
  await cut.view.unmount();
  const one = await draw(tables, [shape("Long wall", 4, 2, 1, 1)]);
  assert.equal(cut.decorEls[0]!.getAttribute("style"), one.decorEls[0]!.getAttribute("style"));
});

test("an area with shapes and no tables shows only that it has no tables, as before decor", async () => {
  const empty = await draw([], [shape("Bar", 0, 0, 4, 1)]);
  assert.equal(empty.decorEls.length, 0);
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
