import { mount } from "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, useState } from "react";
import type { Decor, Table } from "@/lib/api/types";
import { FloorCanvas } from "./FloorCanvas";
import type { Box } from "./plan";

/**
 * Decor on the editor's plan: behind the tables, the selected piece above everything, a shape wholly under a table still
 * in reach, and its moves gated by its own right. The test DOM has no layout: the opening window (0,0,10,6) is drawn in
 * cells of 56 px from 16,16 (no frame width: the drawing starts at the padding).
 */

const big: Table = { id: "00000000-0000-4000-8000-00000000000a", outlet_id: "o", area_id: "a", name: "T1", seats: 8, shape: "rect", x: 0, y: 0, w: 4, h: 4, legacy_id: null, archived: false };
const far: Table = { ...big, id: "00000000-0000-4000-8000-00000000000b", name: "T2", x: 6, y: 0, w: 2, h: 2 };
const pillar: Decor = { id: "00000000-0000-4000-8000-00000000000c", outlet_id: "o", area_id: "a", kind: "pillar", label: null, x: 1, y: 1, w: 1, h: 1, archived: false };
const wall: Decor = { ...pillar, id: "00000000-0000-4000-8000-00000000000d", kind: "wall", x: 0, y: 5, w: 3, h: 1 };

type Log = { selected: (string | null)[]; saved: { id: string; box: Box }[] };

function Plan({ log, tables, decor, canEdit, canEditDecor, first = null }: { log: Log; tables: Table[]; decor: Decor[]; canEdit: boolean; canEditDecor: boolean; first?: string | null }) {
  const [selected, setSelected] = useState<string | null>(first);
  return (
    <FloorCanvas
      label="Plan"
      tables={tables}
      decor={decor}
      selected={selected}
      canEdit={canEdit}
      canEditDecor={canEditDecor}
      onSelect={(id) => {
        log.selected.push(id);
        setSelected(id);
      }}
      onChange={(id, box) => log.saved.push({ id, box })}
      incoming={null}
      handle={{ current: null }}
      empty={null}
    />
  );
}

const pointer = (type: string, target: EventTarget, cx: number, cy: number) =>
  act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 16 + cx * 56, clientY: 16 + cy * 56, pointerId: 1, button: 0, isPrimary: true })));
const plan = () => document.querySelector<HTMLElement>('[role="application"]')!;
const tile = (id: string) => document.querySelector<HTMLElement>(`[data-table-id="${id}"]`)!;
/** Press a piece at cell point (cx, cy), drag it by (dx, dy) cells and let go. */
async function drag(id: string, cx: number, cy: number, dx: number, dy: number) {
  await pointer("pointerdown", tile(id), cx, cy);
  await pointer("pointermove", plan(), cx + dx, cy + dy);
  await pointer("pointerup", plan(), cx + dx, cy + dy);
}
const key = (id: string, k: string) => act(() => void tile(id).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
const fresh = (): Log => ({ selected: [], saved: [] });

const twin: Decor = { ...pillar, id: "00000000-0000-4000-8000-00000000000e", kind: "wall", x: 0, y: 0, w: 4, h: 4 };
/** Press at cell point (cx, cy) and let go there. */
async function tap(id: string, cx: number, cy: number) {
  await pointer("pointerdown", tile(id), cx, cy);
  await pointer("pointerup", plan(), cx, cy);
}
/** The selection as it went, a piece pressed again while selected counted once. */
const steps = (log: Log) => log.selected.filter((id, i, all) => id && id !== all[i - 1]);
const raised = () => [...plan().querySelectorAll<HTMLElement>("[data-table-id]")].filter((el) => el.classList.contains("z-[5]")).map((el) => el.dataset.tableId);

test("tables come before decor in keyboard order, and are drawn in a layer above it; the selected piece is raised above every other", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor />);
  const order = [...plan().querySelectorAll<HTMLElement>("[data-table-id]")].map((el) => el.dataset.tableId);
  assert.deepEqual(order, [big.id, pillar.id], "the order of focus");
  // Paint does not follow the page here: the table's own layer puts it over the shape drawn after it.
  assert.ok(tile(big.id).classList.contains("z-[1]"), tile(big.id).className);
  assert.ok(!tile(pillar.id).className.match(/(^|\s)z-/), "decor has no layer of its own (it comes up only while it has the keyboard focus)");
  await tap(big.id, 1.5, 1.5);
  await tap(big.id, 1.5, 1.5);
  assert.deepEqual(raised(), [pillar.id], "the selected shape is raised over the table");
});

test("a shape wholly under a table: a press let go on the selected table where the shape lies selects the shape, which can then be moved", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor />);
  // The first press selects the table, as ever.
  await tap(big.id, 1.5, 1.5);
  assert.deepEqual(log.selected.filter(Boolean), [big.id]);
  // Pressed again where the pillar lies under it: the pillar, now on top.
  await tap(big.id, 1.5, 1.5);
  assert.equal(log.selected.at(-1), pillar.id);
  assert.ok(tile(pillar.id).classList.contains("z-[5]"));
  assert.deepEqual(log.saved, [], "the table did not move");
  // The pillar is in hand now: dragged out from under the table.
  await drag(pillar.id, 1.5, 1.5, 4, 3);
  assert.deepEqual(log.saved, [{ id: pillar.id, box: { x: 5, y: 4, w: 1, h: 1 } }]);
});

test("presses in place cycle through every piece stacked at the point, round to the top again", async () => {
  const log = fresh();
  // A wall the same size as the table, and a pillar on both.
  await mount(<Plan log={log} tables={[big]} decor={[twin, pillar]} canEdit canEditDecor />);
  await tap(big.id, 1.5, 1.5);
  await tap(big.id, 1.5, 1.5);
  await tap(pillar.id, 1.5, 1.5);
  await tap(twin.id, 1.5, 1.5);
  // Top first: the table, the shape drawn last (the pillar), the wall, then the table again.
  assert.deepEqual(steps(log), [big.id, pillar.id, twin.id, big.id]);
  // Away from the pillar only the table and the wall are there.
  await tap(big.id, 3.5, 3.5);
  await tap(twin.id, 3.5, 3.5);
  assert.deepEqual(steps(log).slice(-3), [big.id, twin.id, big.id]);
  assert.deepEqual(log.saved, [], "nothing moved");
});

test("a press on a selected table over a wall of its size that travels past the slop drags the table, and keeps it selected", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={big.id} />);
  await drag(big.id, 1.5, 1.5, 2, 1);
  assert.deepEqual(log.saved, [{ id: big.id, box: { x: 2, y: 1, w: 4, h: 4 } }]);
  assert.deepEqual(log.selected.filter(Boolean), [big.id], "the wall was not selected");
  // A few pixels of travel are still a press in place: the wall.
  await pointer("pointerdown", tile(big.id), 1.5, 1.5);
  await pointer("pointermove", plan(), 1.5 + 2 / 56, 1.5);
  await pointer("pointerup", plan(), 1.5 + 2 / 56, 1.5);
  assert.equal(log.selected.at(-1), twin.id);
  assert.equal(log.saved.length, 1);
});

test("the selected wall over a table of its size is dragged by a press that travels", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={twin.id} />);
  await drag(twin.id, 2.5, 2.5, 0, 3);
  assert.deepEqual(log.saved, [{ id: twin.id, box: { x: 0, y: 3, w: 4, h: 4 } }]);
  assert.deepEqual(log.selected.filter(Boolean), [twin.id]);
});

test("the selected wall the size of the table under it gives the table back on a press in place", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={twin.id} />);
  await tap(twin.id, 2.5, 2.5);
  assert.equal(log.selected.at(-1), big.id);
  assert.deepEqual(log.saved, []);
});

test("a role that may not move pieces still reaches a stacked shape with a press", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit={false} canEditDecor={false} first={big.id} />);
  await tap(big.id, 1.5, 1.5);
  assert.equal(log.selected.at(-1), twin.id);
  await tap(twin.id, 1.5, 1.5);
  assert.equal(log.selected.at(-1), big.id);
});

test("a press on the selected table away from any shape under it still moves the table", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor first={big.id} />);
  await drag(big.id, 3.5, 3.5, 1, 1);
  assert.deepEqual(log.saved, [{ id: big.id, box: { x: 1, y: 1, w: 4, h: 4 } }]);
});

test("with the right to change tables but not decor, a shape cannot be dragged, resized or nudged; a table still can", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[far]} decor={[wall]} canEdit canEditDecor={false} first={wall.id} />);
  assert.ok(!tile(wall.id).querySelector("[data-resize]"), "no resize handle on the shape");
  await drag(wall.id, 1.5, 5.5, 2, -2);
  await key(wall.id, "ArrowRight");
  assert.deepEqual(log.saved, []);
  await drag(far.id, 6.5, 0.5, 1, 1);
  assert.deepEqual(log.saved, [{ id: far.id, box: { x: 7, y: 1, w: 2, h: 2 } }]);
});

test("with the right to change decor but not tables, a shape is dragged, resized and nudged; a table is not", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[far]} decor={[wall]} canEdit={false} canEditDecor first={wall.id} />);
  assert.ok(tile(wall.id).querySelector("[data-resize]") !== null, "the shape has its resize handle");
  await drag(far.id, 6.5, 0.5, 1, 1);
  await key(far.id, "ArrowRight");
  assert.equal(log.saved.length, 0);
  await drag(wall.id, 1.5, 5.5, 2, -2);
  await key(wall.id, "ArrowRight");
  assert.deepEqual(log.saved.map((s) => s.id), [wall.id, wall.id]);
  assert.deepEqual(log.saved[0]!.box, { x: 2, y: 3, w: 3, h: 1 });
});

test("a plant is drawn round on the plan, every other shape square", async () => {
  const log = fresh();
  const plant: Decor = { ...pillar, id: "00000000-0000-4000-8000-00000000000f", kind: "plant", x: 8, y: 4 };
  await mount(<Plan log={log} tables={[far]} decor={[wall, plant]} canEdit canEditDecor />);
  assert.ok(tile(plant.id).classList.contains("rounded-full"));
  assert.equal(tile(plant.id).getAttribute("aria-label"), "Plant");
  assert.ok(!tile(wall.id).classList.contains("rounded-full"));
});

/** A pointer event at cell point (cx, cy) moved by (px, py) pixels, of this kind of pointer and button. */
const at = (type: string, target: EventTarget, cx: number, cy: number, o: { px?: number; py?: number; pointerType?: string; button?: number } = {}) =>
  act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 16 + cx * 56 + (o.px ?? 0), clientY: 16 + cy * 56 + (o.py ?? 0), pointerId: 1, button: o.button ?? 0, isPrimary: true, pointerType: o.pointerType ?? "mouse" })));

test("a fingertip that drifts 8 px is still a press in place: it reaches the shape under the selected table", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={big.id} />);
  await at("pointerdown", tile(big.id), 1.5, 1.5, { pointerType: "touch" });
  await at("pointermove", plan(), 1.5, 1.5, { px: 6, py: 5, pointerType: "touch" });
  await at("pointerup", plan(), 1.5, 1.5, { px: 6, py: 5, pointerType: "touch" });
  assert.equal(log.selected.at(-1), twin.id);
  assert.deepEqual(log.saved, []);
  // A pen too.
  await at("pointerdown", tile(twin.id), 1.5, 1.5, { pointerType: "pen" });
  await at("pointermove", plan(), 1.5, 1.5, { px: 8, pointerType: "pen" });
  await at("pointerup", plan(), 1.5, 1.5, { px: 8, pointerType: "pen" });
  assert.equal(log.selected.at(-1), big.id);
});

test("a mouse that travels 8 px drags: the selection stays", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={big.id} />);
  await at("pointerdown", tile(big.id), 1.5, 1.5);
  await at("pointermove", plan(), 1.5, 1.5, { px: 8 });
  await at("pointerup", plan(), 1.5, 1.5, { px: 8 });
  assert.deepEqual(log.selected.filter(Boolean), [big.id], "the wall was not selected");
});

test("a press that goes out past the slop and comes back is a drag, not a press in place", async () => {
  for (const pointerType of ["mouse", "touch"]) {
    const log = fresh();
    const { unmount } = await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={big.id} />);
    await at("pointerdown", tile(big.id), 1.5, 1.5, { pointerType });
    await at("pointermove", plan(), 1.5, 1.5, { px: 30, pointerType });
    await at("pointermove", plan(), 1.5, 1.5, { px: 2, pointerType });
    await at("pointerup", plan(), 1.5, 1.5, { px: 2, pointerType });
    assert.deepEqual(log.selected.filter(Boolean), [big.id], `${pointerType}: the wall was not selected`);
    await unmount();
  }
});

test("a right-click on the selected table does nothing: no cycle on press or on release", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit canEditDecor first={big.id} />);
  await at("pointerdown", tile(big.id), 1.5, 1.5, { button: 2 });
  await at("pointerup", plan(), 1.5, 1.5, { button: 2 });
  assert.deepEqual(log.selected.filter(Boolean).filter((id) => id !== big.id), []);
  assert.deepEqual(log.saved, []);
});

test("a role that may only read cycles on release, not on press", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[twin]} canEdit={false} canEditDecor={false} first={big.id} />);
  await at("pointerdown", tile(big.id), 1.5, 1.5, { pointerType: "touch" });
  assert.deepEqual(log.selected.filter(Boolean).filter((id) => id !== big.id), [], "nothing else selected on the press");
  await at("pointerup", plan(), 1.5, 1.5, { px: 5, pointerType: "touch" });
  assert.equal(log.selected.at(-1), twin.id);
});

test("a shape reached by keyboard has its ring drawn above the tables, the selected one included, while the shape stays behind them", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor first={big.id} />);
  // The test DOM applies no :focus-visible, so read the layers from the classes: the ring's, shown only then, against the
  // tables' own. The shape takes none, so a press on a table over it reaches the table (the browser test presses there).
  const layer = (el: HTMLElement, prefix = "") => Math.max(0, ...el.className.split(/\s+/).flatMap((c) => (c.startsWith(`${prefix}z-[`) && !c.slice(prefix.length).includes(":") ? [Number(c.slice(prefix.length + 3, -1))] : [])));
  const ring = tile(pillar.id).querySelector<HTMLElement>("[data-focus-ring]")!;
  assert.ok(layer(ring) > layer(tile(big.id)), `ring at ${layer(ring)}, the selected table at ${layer(tile(big.id))}`);
  assert.ok(ring.classList.contains("hidden") && ring.classList.contains("group-focus-visible:block"), "shown only while the shape has the keyboard focus");
  assert.ok(ring.classList.contains("pointer-events-none"), "the ring takes no press");
  assert.equal(layer(tile(pillar.id)), 0, "the shape is not raised");
  assert.equal(layer(tile(pillar.id), "focus-visible:"), 0, "nor while it has the focus");
  assert.equal(layer(tile(big.id), "focus-visible:"), 0, "a table keeps its own layer when focused");
});
