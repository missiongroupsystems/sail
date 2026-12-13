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

test("decor is drawn before the tables, so they paint over it; the selected piece is raised above every other", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor first={pillar.id} />);
  const order = [...plan().querySelectorAll<HTMLElement>("[data-table-id]")].map((el) => el.dataset.tableId);
  assert.deepEqual(order, [pillar.id, big.id]);
  assert.ok(tile(pillar.id).classList.contains("z-[5]"), "the selected shape is raised");
  assert.ok(!tile(big.id).className.match(/\bz-/), "the table is not");
});

test("a shape wholly under a table: a press on the selected table where the shape lies selects the shape, which can then be moved", async () => {
  const log = fresh();
  await mount(<Plan log={log} tables={[big]} decor={[pillar]} canEdit canEditDecor />);
  // The first press selects the table, as ever.
  await pointer("pointerdown", tile(big.id), 1.5, 1.5);
  await pointer("pointerup", plan(), 1.5, 1.5);
  assert.deepEqual(log.selected.filter(Boolean), [big.id]);
  // Pressed again where the pillar lies under it: the pillar, now on top.
  await pointer("pointerdown", tile(big.id), 1.5, 1.5);
  await pointer("pointerup", plan(), 1.5, 1.5);
  assert.equal(log.selected.at(-1), pillar.id);
  assert.ok(tile(pillar.id).classList.contains("z-[5]"));
  assert.deepEqual(log.saved, [], "the table did not move");
  // The pillar is in hand now: dragged out from under the table.
  await drag(pillar.id, 1.5, 1.5, 4, 3);
  assert.deepEqual(log.saved, [{ id: pillar.id, box: { x: 5, y: 4, w: 1, h: 1 } }]);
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
