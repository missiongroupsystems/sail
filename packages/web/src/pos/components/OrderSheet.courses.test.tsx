import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { courseState, type OrderCourse } from "@sail/shared";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, GuestRound, OrderSnapshot, SnapshotLine } from "../api/types";
import { OrderSheet, type OrderSheetProps } from "./OrderSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/** The order sheet with courses, rendered: what sits under which header, which marks show, and the dock. */

const COURSES = [
  { course_no: 1, name: "Starters" },
  { course_no: 2, name: "Mains" },
  { course_no: 3, name: "Desserts" },
];
const menu = { products: {}, modifier_groups: {}, courses: COURSES } as unknown as CompiledMenu;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;

let sort = 0;
const line = (id: string, name: string, status: string, course_no: number | null, over: Partial<SnapshotLine> = {}): SnapshotLine =>
  ({ id, product_id: id, name, quantity: 1, modifiers: [], notes: null, seat_no: null, course_no, status, source: "pos", round_id: null, fire_round: status === "fired" ? 1 : null, fired_at: status === "fired" ? "2026-11-30T11:00:00.000Z" : null, voided_at: null, void_reason: null, amounts: { base: 500, discount: 0, net: 500, fee: 0, tax: 0, total: 500 }, taxes: [], sort: sort++, ...over }) as unknown as SnapshotLine;
const course = (course_no: number, counts: Partial<OrderCourse["counts"]>): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  return { course_no, name: COURSES[course_no - 1]!.name, state: courseState(c)!, fired_at: c.sent + c.ready ? "2026-11-30T11:00:00.000Z" : null, ready_at: null, counts: c };
};
const order = (lines: SnapshotLine[], courses: OrderCourse[] | undefined, order_type = "dine_in"): OrderSnapshot =>
  ({ id: "order-1", order_no: "A-001", version: 3, order_type, status: "open", pax: 2, lines, courses, balance: 2500, paid_total: 0, pricing_status: "live", checks: [], adjustments: [], manual_applications: [], totals: { tax_mode: "inclusive", tax_rounding: "per_line", subtotal: 2500, discount_total: 0, fee_total: 0, tax_total: 0, taxes: [], total: 2500 } }) as unknown as OrderSnapshot;
const noop = () => {};

async function render(o: OrderSnapshot, extra: Partial<OrderSheetProps> = {}) {
  const props: OrderSheetProps = { order: o, actions: {} as never, rules: undefined, activeSeat: null, onSeat: noop, onLine: noop, onDiscount: noop, onBill: noop, onPay: noop, onReprintRound: noop, pendingRounds: [], onAcceptRound: noop, onRejectRound: noop, jobs: [], lateJobIds: new Set(), onReopen: noop, onRefund: noop, ...extra };
  const view = await mount(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
      <PosProvider value={pos}>
        <OrderSheet {...props} />
      </PosProvider>
    </LocaleProvider>,
  );
  return view.container;
}

/** The sheet's list, top to bottom: headers as `# NAME`, lines by name with their marks. */
function outline(root: HTMLElement): string[] {
  const list = root.querySelector<HTMLElement>(".overflow-y-auto")!;
  const out: string[] = [];
  const walk = (el: Element) => {
    for (const child of el.children) {
      const cls = child.getAttribute("class") ?? "";
      if (/\bmin-h-14\b/.test(cls) && /\brounded-field\b/.test(cls)) {
        const name = child.querySelector(".truncate")?.textContent ?? "?";
        const marks = [/Held/.test(child.textContent ?? "") ? "Held" : null, /ready/.test(child.textContent ?? "") ? "ready" : null].filter(Boolean);
        out.push(marks.length ? `${name} (${marks.join(", ")})` : name);
      } else if (/\bmin-h-11\b/.test(cls) && /\bpt-2\b/.test(cls)) {
        const first = child.querySelector("span")!;
        out.push(`# ${(first.classList.contains("uppercase") ? first : first.querySelector(".uppercase")!).textContent}`);
      } else if (/QR order waiting/.test(child.querySelector("span")?.textContent ?? "") && /\brounded-tile\b/.test(cls)) {
        out.push("[QR order waiting]");
        walk(child);
        out.push("[/QR]");
      } else if (child.tagName === "P" && /\btext-caption\b/.test(cls)) {
        out.push(`~ ${child.textContent}`);
      } else walk(child);
    }
  };
  walk(list);
  return out;
}
const dock = (root: HTMLElement) => [...root.querySelectorAll('[role="toolbar"] button')].map((b) => b.textContent?.replace(/\s+/g, " ").trim());

test("a guest's waiting round stays in its block above the course headers, its lines by course when it spans more than one", async () => {
  const lines = [line("s1", "Popiah", "fired", 1), line("g-s", "Popiah", "held", 1, { source: "guest" }), line("g-m", "Hokkien Mee", "held", 2, { source: "guest" }), line("g-d", "Canned drink", "held", null, { source: "guest" }), line("m1", "Laksa", "pending", 2)];
  const round = { id: "r1", order_id: "order-1", line_ids: ["g-s", "g-m", "g-d"], submitted_at: "2026-11-30T11:05:00.000Z", guest_name: null, notes: null, lines: [] } as unknown as GuestRound;
  const root = await render(order(lines, [course(1, { sent: 1 }), course(2, { pending: 1 })]), { pendingRounds: [round] });
  assert.deepEqual(outline(root), ["[QR order waiting]", "Canned drink", "~ Starters", "Popiah", "~ Mains", "Hokkien Mee", "[/QR]", "# Starters", "Popiah", "# Mains", "Laksa"]);
});

test("unsent lines with no course keep the New header, held ones Held with Release all; sent ones sit above, as before", async () => {
  const lines = [line("drink-sent", "Canned drink", "fired", null), line("drink-new", "Teh", "pending", null), line("drink-held", "Kopi", "held", null), line("s1", "Popiah", "pending", 1)];
  const root = await render(order(lines, [course(1, { pending: 1 })]));
  assert.deepEqual(outline(root), ["Canned drink", "# New", "Teh", "# Held", "Kopi (Held)", "# Starters", "Popiah"]);
  assert.ok([...root.querySelectorAll("button")].some((b) => b.textContent === "Release all"));
});

test("a line added to a course already sent is marked New; Held and ready show only where they differ from the pill", async () => {
  const lines = [line("s1", "Popiah", "fired", 1), line("s2", "Satay", "pending", 1), line("m1", "Laksa", "held", 2), line("d1", "Otah", "fired", 3), line("d2", "Chendol", "held", 3)];
  const root = await render(order(lines, [course(1, { sent: 1, pending: 1 }), course(2, { held: 1 }), course(3, { ready: 1, held: 1 })]), { readyLineIds: new Set(["d1"]) });
  assert.deepEqual(outline(root), ["# Starters", "Popiah", "# New", "Satay", "# Mains", "Laksa", "# Desserts", "Otah", "Chendol (Held)"]);
});

test("a line on its way to the register shows under its course at once, the header made for it", async () => {
  const lines = [line("s1", "Popiah", "fired", 1), line("d-new", "Otah", "pending", 3, { optimistic: true } as Partial<SnapshotLine>)];
  const root = await render(order(lines, [course(1, { sent: 1 })]));
  assert.deepEqual(outline(root), ["# Starters", "Popiah", "# Desserts", "Otah"]);
});

test("the dock is the dock without courses: Hold first, one tap holds all", async () => {
  const lines = [line("s1", "Popiah", "pending", 1), line("m1", "Laksa", "pending", 2)];
  const root = await render(order(lines, [course(1, { pending: 1 }), course(2, { pending: 1 })]));
  assert.deepEqual(dock(root), ["Hold", "Discount", "Bill", "Send 2"]);
  assert.equal(root.querySelector('[aria-label="Hold, or send one course and hold the rest"]'), null);
});

test("a choice counted twice reads 2× Name on its line under its course header", async () => {
  const box = line("m1", "Kueh box", "pending", 2, { modifiers: [{ modifier_id: "g:ondeh", group_id: "g", product_id: "ondeh", name: "Ondeh ondeh", quantity: 2, price: 0 }, { modifier_id: "g:pandan", group_id: "g", product_id: "pandan", name: "Pandan", quantity: 1, price: 0 }] } as Partial<SnapshotLine>);
  const root = await render(order([line("s1", "Popiah", "fired", 1), box], [course(1, { sent: 1 }), course(2, { pending: 1 })]));
  assert.deepEqual(outline(root), ["# Starters", "Popiah", "# Mains", "Kueh box"]);
  const row = [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.querySelector(".truncate")?.textContent === "Kueh box")!;
  assert.match(row.textContent ?? "", /2× Ondeh ondeh/);
  assert.match(row.textContent ?? "", /Pandan/);
  assert.doesNotMatch(row.textContent ?? "", /1× Pandan/);
});

test("a late course is kept in view while the order fills in after it opens, until the list is touched", async () => {
  const scrolled: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute("data-course") ?? "?");
  };
  try {
    const starters = [line("s1", "Popiah", "fired", 1)];
    const courses = [course(1, { sent: 1 })];
    const late = new Set([1]);
    const props = (o: OrderSnapshot): OrderSheetProps => ({ order: o, actions: {} as never, rules: undefined, activeSeat: null, onSeat: noop, onLine: noop, onDiscount: noop, onBill: noop, onPay: noop, onReprintRound: noop, pendingRounds: [], onAcceptRound: noop, onRejectRound: noop, jobs: [], lateJobIds: new Set(), lateCourses: late, onReopen: noop, onRefund: noop });
    const sheet = (o: OrderSnapshot) => (
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <OrderSheet {...props(o)} />
        </PosProvider>
      </LocaleProvider>
    );
    const view = await mount(sheet(order(starters, courses)));
    assert.deepEqual(scrolled, ["1"], "brought into view on opening");
    // The order read afresh: drinks added on another station come above the courses and push the Starters down.
    const drinks = Array.from({ length: 12 }, (_, i) => line(`d${i}`, "Canned drink", "fired", null));
    await view.rerender(sheet(order([...drinks, ...starters], courses)));
    assert.deepEqual(scrolled, ["1", "1"], "kept in view as the order fills in");
    // Once the person touches the list, it stays where they put it.
    view.container.querySelector<HTMLElement>(".overflow-y-auto")!.dispatchEvent(new Event("pointerdown"));
    await view.rerender(sheet(order([...drinks, line("d-new", "Teh", "fired", null), ...starters], courses)));
    assert.deepEqual(scrolled, ["1", "1"]);
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});
