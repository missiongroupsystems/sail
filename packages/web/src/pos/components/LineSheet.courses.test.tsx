import { button, mount, press } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, OrderSnapshot, SnapshotLine } from "../api/types";
import type { LinePatch } from "../api/register";
import { LineSheet } from "./LineSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/** The line sheet's Course section, rendered: which course a line moves to, and the Undo its move leaves. */

const COURSES = [
  { course_no: 1, name: "Starters" },
  { course_no: 2, name: "Mains" },
  { course_no: 3, name: "Desserts" },
];
const menu = { products: { otah: { id: "otah", name: "Otah", modifier_groups: [] } }, modifier_groups: {}, courses: COURSES } as unknown as CompiledMenu;
const line = (over: Partial<SnapshotLine> = {}): SnapshotLine => ({ id: "line-1", product_id: "otah", name: "Otah", quantity: 1, modifiers: [], notes: null, seat_no: null, course_no: 3, status: "pending", fire_round: null, fired_at: null, amounts: { base: 900, discount: 0, net: 900, fee: 0, tax: 0, total: 900 }, taxes: [], ...over }) as unknown as SnapshotLine;
const order = (l: SnapshotLine): OrderSnapshot => ({ id: "order-1", order_no: "A-001", version: 3, order_type: "dine_in", status: "open", pax: 2, lines: [l], courses: [], totals: { tax_mode: "inclusive", taxes: [] } }) as unknown as OrderSnapshot;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;

type Patched = { lineId: string; patch: LinePatch; undo: string | null | undefined };

async function open(l: SnapshotLine) {
  const patched: Patched[] = [];
  const actions = {
    role: "manager",
    patchLine: async (lineId: string, patch: LinePatch, undo?: string | null) => {
      patched.push({ lineId, patch, undo });
      return order(l);
    },
    removeLine: async () => null,
  } as never;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <LineSheet order={order(l)} line={l} onClose={() => {}} actions={actions} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return patched;
}

const picker = () => document.querySelector<HTMLElement>('[role="group"][aria-label="Course"]');

beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
});

test("a course move saved from the line sheet leaves an Undo that names it", async () => {
  const patched = await open(line());
  assert.ok(picker(), "an unsent line has the Course picker");
  assert.deepEqual([...picker()!.querySelectorAll("button")].map((b) => b.textContent), ["No course", "Starters", "Mains", "Desserts"]);
  await press(button("Mains", picker()!));
  await press(button("Save changes"));
  assert.deepEqual(patched, [{ lineId: "line-1", patch: { course_no: 2 }, undo: "Moved Otah to Mains" }]);
});

test("a move to no course says so in its Undo", async () => {
  const patched = await open(line({ course_no: 1 }));
  await press(button("No course", picker()!));
  await press(button("Save changes"));
  assert.deepEqual(patched, [{ lineId: "line-1", patch: { course_no: null }, undo: "Moved Otah to no course" }]);
});

test("a sent line shows its course, read-only", async () => {
  await open(line({ status: "fired", fire_round: 1, fired_at: "2026-11-30T19:00:00.000Z", course_no: 1 }));
  assert.equal(picker(), null);
  const section = [...document.querySelectorAll("section")].find((s) => s.querySelector("h3")?.textContent === "Course");
  assert.equal(section?.textContent, "CourseStarters");
});
