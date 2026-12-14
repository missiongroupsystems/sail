import { mount } from "../../../../test/dom";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { act, useState, type MutableRefObject } from "react";
import type { Table } from "@/lib/api/types";
import { FloorCanvas, type Incoming, type PlanHandle } from "./FloorCanvas";
import { PRESETS, type Box } from "./plan";

/**
 * The plan's outline and what a release saves, before the window has caught up with a fast pointer. The test DOM has no
 * layout: the plan sits at 0,0 and is drawn as in an 800 px frame (cells of 56 px from x 120 for the opening window).
 */

const lone: Table = { id: "00000000-0000-4000-8000-000000000003", outlet_id: "o", area_id: "a", name: "T1", seats: 2, shape: "square", x: 0, y: 0, w: 2, h: 2, legacy_id: null, archived: false };

function Plan({ saved, incoming, handle }: { saved: Box[]; incoming: Incoming | null; handle: MutableRefObject<PlanHandle | null> }) {
  const [tables, setTables] = useState([lone]);
  return (
    <FloorCanvas
      label="Plan"
      tables={tables}
      selected={null}
      canEdit
      onSelect={() => {}}
      onChange={(id, box) => {
        saved.push(box);
        setTables((all) => all.map((t) => (t.id === id ? { ...t, ...box } : t)));
      }}
      incoming={incoming}
      handle={handle}
      empty={null}
    />
  );
}

const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) =>
  act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1, button: 0, isPrimary: true })));
const plan = () => document.querySelector<HTMLElement>('[role="application"]')!;
const ghost = () => document.querySelector<HTMLElement>("[data-ghost]");
const at = (el: HTMLElement) => ({ x: Number(el.dataset.x), y: Number(el.dataset.y) });

test("flung far and let go before the window grows, the table is saved on the cell the outline shows, and stays there", async () => {
  const saved: Box[] = [];
  await mount(<Plan saved={saved} incoming={null} handle={{ current: null }} />);
  assert.equal(plan().dataset.view, "0,0,10,6");
  const tile = document.querySelector<HTMLElement>("[data-table-id]")!;
  // The plan's timers (its window growing, a drag's end) run on a mocked clock: run out at once, rather than waited out.
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // Held by its middle (cell 1,1), then in one move to where column 18 is drawn now, and let go at once (well inside 120 ms).
    await pointer("pointerdown", tile, 120 + 56, 16 + 56);
    await pointer("pointermove", plan(), 120 + 19 * 56, 16 + 56);
    const shown = ghost();
    assert.ok(shown, "the outline shows where it lands");
    const cell = at(shown);
    const view = plan().dataset.view;
    await pointer("pointerup", plan(), 120 + 19 * 56, 16 + 56);
    assert.equal(saved.length, 1);
    assert.deepEqual({ x: saved[0]!.x, y: saved[0]!.y }, cell, "what is saved is what the outline showed");
    await act(async () => mock.timers.tick(1000));
    assert.deepEqual(at(document.querySelector<HTMLElement>("[data-table-id]")!), cell, "the table stays on that cell");
    assert.equal(plan().dataset.view, view, "the plan does not move under it");
  } finally {
    mock.timers.reset();
  }
});

test("a preset held far past the window lands where its outline shows, never on a table", async () => {
  const handle: MutableRefObject<PlanHandle | null> = { current: null };
  const saved: Box[] = [];
  const two = PRESETS.find((p) => p.id === "square-2")!;
  const view = await mount(<Plan saved={saved} incoming={null} handle={handle} />);
  const far = { preset: two, clientX: 120 + 19 * 56, clientY: 16 + 56 };
  // The test DOM gives the plan no size: give it one, so the point is on the plan.
  plan().getBoundingClientRect = () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  await view.rerender(<Plan saved={saved} incoming={far} handle={handle} />);
  const shown = ghost();
  assert.ok(shown);
  assert.deepEqual(handle.current!.cellAt(far.clientX, far.clientY, two), at(shown), "the drop saves the outline's cell");
});
