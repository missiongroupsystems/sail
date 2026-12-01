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
const posWith = (m: CompiledMenu) => ({ station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu: m, layout: undefined, floor: undefined, tablesById: new Map(), offline: false }) as unknown as PosContextValue;

type Patched = { lineId: string; patch: LinePatch; undo: string | null | undefined };

async function open(l: SnapshotLine, m: CompiledMenu = menu) {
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
        <PosProvider value={posWith(m)}>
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

// A kueh box with a flavour counted twice ("2× Ondeh ondeh"): its count is part of the line, and a course move keeps it.
const option = (id: string, name: string) => ({ product_id: id, name, price: 0, child_group_id: null, is_default: false, sort: 0 });
const boxMenu = {
  products: { box: { id: "box", name: "Kueh box", modifier_groups: ["g"] } },
  modifier_groups: { g: { id: "g", name: "Flavours", min_select: 0, max_select: 4, max_per_modifier: 3, options: [option("ondeh", "Ondeh ondeh"), option("pandan", "Pandan")] } },
  courses: COURSES,
} as unknown as CompiledMenu;
const boxLine = () =>
  line({ product_id: "box", name: "Kueh box", course_no: 3, modifiers: [{ modifier_id: "g:ondeh", group_id: "g", product_id: "ondeh", name: "Ondeh ondeh", quantity: 2, price: 0 }] as SnapshotLine["modifiers"] });

const openBox = (l: SnapshotLine) => open(l, boxMenu);

test("a course move of a line with a choice counted twice sends only the course, and its Undo names the move", async () => {
  const patched = await openBox(boxLine());
  assert.ok(document.querySelector('[aria-label="One more Ondeh ondeh"]'), "the sheet counts the choice");
  await press(button("Mains", picker()!));
  await press(button("Save changes"));
  assert.equal(patched.length, 1);
  const { patch, undo } = patched[0]!;
  // Either no modifiers at all, or the same ones at their own count: never a reset to 1.
  assert.ok(patch.modifiers === undefined || patch.modifiers.every((m) => m.product_id !== "ondeh" || m.quantity === 2), `modifiers sent: ${JSON.stringify(patch.modifiers)}`);
  assert.deepEqual(patch, { course_no: 2 });
  assert.equal(undo, "Moved Kueh box to Mains");
});

test("a save that changes a choice's count and the course leaves no Undo that claims only the course moved", async () => {
  const patched = await openBox(boxLine());
  await press(button("One more Ondeh ondeh"));
  await press(button("Mains", picker()!));
  await press(button("Save changes"));
  assert.equal(patched.length, 1);
  const { patch, undo } = patched[0]!;
  assert.equal(patch.course_no, 2);
  assert.deepEqual(patch.modifiers, [{ group_id: "g", product_id: "ondeh", quantity: 3 }]);
  assert.equal(undo, undefined);
});

test("a save of a line with a counted choice that changes something else keeps the choice's count", async () => {
  const patched = await openBox(boxLine());
  await press(button("No course", picker()!));
  await press(button("Increase quantity"));
  await press(button("Save changes"));
  assert.equal(patched.length, 1);
  // Untouched choices are left as they are: not sent, or sent at their own count, never reset to 1.
  const sent = patched[0]!.patch.modifiers;
  assert.ok(sent === undefined || JSON.stringify(sent) === JSON.stringify([{ group_id: "g", product_id: "ondeh", quantity: 2 }]), JSON.stringify(sent));
  assert.equal(patched[0]!.undo, undefined);
});

// A saved line's choices need not come in the picker's order (a guest's line, an older line: the picker puts required
// groups first), nor within today's limits (the menu's maximum was lowered since). Untouched, they are the same choices.
const sizedMenu = {
  products: { mee: { id: "mee", name: "Mee goreng", modifier_groups: ["extras", "size"] } },
  modifier_groups: {
    extras: { id: "extras", name: "Extras", min_select: 0, max_select: 3, max_per_modifier: 2, options: [option("egg", "Egg"), option("prawn", "Prawn")] },
    size: { id: "size", name: "Size", min_select: 1, max_select: 1, max_per_modifier: 1, options: [option("small", "Small"), option("large", "Large")] },
  },
  courses: COURSES,
} as unknown as CompiledMenu;
const mod = (group_id: string, product_id: string, name: string, quantity = 1) => ({ modifier_id: `${group_id}:${product_id}`, group_id, product_id, name, quantity, price: 0 });
// Extras before Size, as the register stored them; and 3 eggs where the menu now takes at most 2.
const guestLine = (quantity = 1) => line({ product_id: "mee", name: "Mee goreng", course_no: 2, source: "guest", modifiers: [mod("extras", "egg", "Egg", quantity), mod("size", "large", "Large")] as SnapshotLine["modifiers"] });
const saveButton = () => button("Save changes");

test("a line whose saved choices come in another order is not changed by opening it: Save stays off", async () => {
  await open(guestLine(), sizedMenu);
  assert.equal(saveButton().disabled || saveButton().getAttribute("aria-disabled") === "true" || saveButton().hasAttribute("data-disabled"), true, "nothing was changed");
});

test("a course move of a line whose choices come in another order sends only the course and keeps its Undo", async () => {
  const patched = await open(guestLine(), sizedMenu);
  await press(button("Starters", picker()!));
  await press(saveButton());
  assert.deepEqual(patched, [{ lineId: "line-1", patch: { course_no: 1 }, undo: "Moved Mee goreng to Starters" }]);
});

test("a line with more of a choice than the menu now allows: a course move leaves its choices as they are", async () => {
  const moved = await open(guestLine(3), sizedMenu);
  assert.equal(saveButton().disabled || saveButton().hasAttribute("data-disabled"), true, "an untouched line is unchanged, limits or not");
  await press(button("Starters", picker()!));
  await press(saveButton());
  assert.deepEqual(moved, [{ lineId: "line-1", patch: { course_no: 1 }, undo: "Moved Mee goreng to Starters" }]);
});

test("a line with more of a choice than the menu now allows: another change does not write its choices clamped", async () => {
  const patched = await open(guestLine(3), sizedMenu);
  await press(button("Increase quantity"));
  await press(saveButton());
  assert.deepEqual(patched.map((p) => p.patch), [{ quantity: 2 }]);
});
