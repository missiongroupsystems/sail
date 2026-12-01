import { mount, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { courseState, type OrderCourse } from "@sail/shared";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, CompiledProduct, OrderSnapshot, SnapshotLine } from "../api/types";
import { posKeys } from "../hooks/queries";
import { useOrderActions } from "../hooks/useOrderActions";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { OrderSheet, type OrderSheetProps } from "./OrderSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/**
 * A line that joins a held course starts held (the register's rule): the sheet shows it under the course, held, from the
 * tap to the register's answer, never as a New line the dock would send alone. The real hook and the real sheet, with
 * the register stubbed at `fetch`.
 */

const ORDER = "00000000-0000-4000-8000-0000000000d1";
const COURSES = [
  { course_no: 1, name: "Starters" },
  { course_no: 2, name: "Mains" },
  { course_no: 3, name: "Desserts" },
];
const menu = { products: {}, modifier_groups: {}, courses: COURSES } as unknown as CompiledMenu;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;
const steak = { id: "p-steak", name: "Steak", kitchen_name: null, sku: null, tax_class_id: "tc", tags: [], category_id: null, default_course_no: 2 } as unknown as CompiledProduct;

let sort = 0;
const line = (id: string, name: string, status: string, course_no: number | null): SnapshotLine =>
  ({ id, product_id: id, name, quantity: 1, modifiers: [], notes: null, seat_no: null, course_no, status, source: "pos", round_id: null, fire_round: status === "fired" ? 1 : null, fired_at: status === "fired" ? "2026-11-30T11:00:00.000Z" : null, voided_at: null, void_reason: null, amounts: { base: 500, discount: 0, net: 500, fee: 0, tax: 0, total: 500 }, taxes: [], sort: sort++ }) as unknown as SnapshotLine;
const course = (course_no: number, counts: Partial<OrderCourse["counts"]>): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  return { course_no, name: COURSES[course_no - 1]!.name, state: courseState(c)!, fired_at: c.sent + c.ready ? "2026-11-30T11:00:00.000Z" : null, ready_at: null, counts: c };
};
const order = (version: number, lines: SnapshotLine[], courses: OrderCourse[]): OrderSnapshot =>
  ({ id: ORDER, outlet_id: "outlet-1", order_no: "A-001", version, order_type: "dine_in", status: "fired", pax: 2, lines, courses, balance: 2500, paid_total: 0, pricing_status: "live", checks: [], adjustments: [], manual_applications: [], totals: { tax_mode: "inclusive", tax_rounding: "per_line", subtotal: 2500, discount_total: 0, fee_total: 0, tax_total: 0, taxes: [], total: 2500 } }) as unknown as OrderSnapshot;

// Starters sent, Mains and Desserts held (orders.fire with hold_later).
const soup = line("l-soup", "Soup", "fired", 1);
const steak1 = line("l-steak", "Steak", "held", 2);
const cake = line("l-cake", "Cake", "held", 3);
const start = () => order(3, [soup, steak1, cake], [course(1, { sent: 1 }), course(2, { held: 1 }), course(3, { held: 1 })]);

type Call = { path: string; method: string; body: Record<string, unknown> };
function stubRegister(reply: (c: Call) => Promise<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = await req.clone().text();
    const call = { path: new URL(req.url).pathname, method: req.method, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    calls.push(call);
    const r = await reply(call);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

let actions!: ReturnType<typeof useOrderActions>;
const noop = () => {};
function Sheet() {
  actions = useOrderActions(ORDER);
  const { data } = useQuery({ queryKey: posKeys.order(ORDER), queryFn: () => new Promise<OrderSnapshot>(() => {}), enabled: false });
  if (!data) return null;
  const props: OrderSheetProps = { order: data, actions, rules: undefined, activeSeat: null, onSeat: noop, onLine: noop, onDiscount: noop, onBill: noop, onPay: noop, onReprintRound: noop, pendingRounds: [], onAcceptRound: noop, onRejectRound: noop, jobs: [], lateJobIds: new Set(), onReopen: noop, onRefund: noop };
  return <OrderSheet {...props} />;
}
async function render(snap: OrderSnapshot) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(posKeys.order(ORDER), snap);
  const view = await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <Sheet />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return { root: view.container, qc };
}

/** What the sheet says about one course: its header's words (name, pill, "N held") and the names of its lines. */
const courseView = (root: HTMLElement, n: number) => {
  const group = root.querySelector<HTMLElement>(`[data-course="${n}"]`)!;
  return group.textContent ?? "";
};
const linesUnder = (root: HTMLElement, n: number) => [...(root.querySelector<HTMLElement>(`[data-course="${n}"]`)?.parentElement?.querySelectorAll<HTMLElement>(".truncate") ?? [])].map((e) => e.textContent);
const dock = (root: HTMLElement) => [...root.querySelectorAll('[role="toolbar"] button')].map((b) => b.textContent?.replace(/\s+/g, " ").trim());
const cached = (qc: QueryClient) => qc.getQueryData<OrderSnapshot>(posKeys.order(ORDER))!;

beforeEach(() => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {} });
});

test("a main added while Mains are held shows held under Mains from the tap, the dock offers no Send, and the request leaves hold to the register", async () => {
  const { root, qc } = await render(start());
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls = stubRegister(async (c) => {
    await gate;
    const added = { ...line(String(c.body.lines && (c.body.lines as { line_id: string }[])[0]!.line_id), "Steak", "held", 2) };
    return { status: 200, body: { data: order(4, [soup, steak1, added, cake], [course(1, { sent: 1 }), course(2, { held: 2 }), course(3, { held: 1 })]), warnings: [] } };
  });
  const before = dock(root);
  const adding = actions.addLine({ product: steak, quantity: 1, orderType: "dine_in" });
  await settle(10);
  // On the wire: held from the start, under Mains, which still reads Held.
  const optimistic = cached(qc).lines.find((l) => l.optimistic);
  assert.equal(optimistic?.status, "held");
  assert.match(courseView(root, 2), /Held/);
  assert.doesNotMatch(courseView(root, 2), /Not sent/);
  release();
  await adding;
  await settle(10);
  const body = calls.find((c) => c.path.endsWith("/lines"))!.body as { lines: Record<string, unknown>[] };
  assert.equal("hold" in body.lines[0]!, false, "the register decides: a line that joins a held course starts held");
  assert.match(courseView(root, 2), /Held/);
  assert.deepEqual(linesUnder(root, 2).filter((n) => n === "Steak").length, 2);
  // Nothing new to send: the dock is the dock of a held-only order.
  assert.deepEqual(dock(root), before);
  assert.equal(dock(root).some((t) => /^Send \d/.test(t ?? "")), false);
});

test("a main added while no course is held goes as before: pending, and the dock offers Send 1", async () => {
  const { root, qc } = await render(order(3, [soup, line("l-steak2", "Steak", "pending", 2)], [course(1, { sent: 1 }), course(2, { pending: 1 })]));
  stubRegister(async (c) => ({ status: 200, body: { data: order(4, [soup, line("l-steak2", "Steak", "pending", 2), line(String((c.body.lines as { line_id: string }[])[0]!.line_id), "Steak", "pending", 2)], [course(1, { sent: 1 }), course(2, { pending: 2 })]), warnings: [] } }));
  const adding = actions.addLine({ product: steak, quantity: 1, orderType: "dine_in" });
  assert.equal(cached(qc).lines.find((l) => l.optimistic)?.status, "pending");
  await adding;
  await settle(10);
  assert.ok(dock(root).includes("Send 2"), JSON.stringify(dock(root)));
});

test("Undo of a move into a held course puts the line back as it was: in its course, pending", async () => {
  const soup2 = line("l-soup2", "Soup", "pending", 1);
  await render(order(3, [soup, steak1, soup2, cake], [course(1, { sent: 1, pending: 1 }), course(2, { held: 1 }), course(3, { held: 1 })]));
  const calls = stubRegister(async (c) => {
    const moved = c.body.course_no === 2;
    return { status: 200, body: { data: order(4, [soup, steak1, { ...soup2, course_no: moved ? 2 : 1, status: moved ? "held" : "pending" } as SnapshotLine, cake], [course(1, { sent: 1, pending: moved ? 0 : 1 }), course(2, { held: moved ? 2 : 1 }), course(3, { held: 1 })]), warnings: [] } };
  });
  await actions.patchLine(soup2.id, { course_no: 2 }, "Moved Soup to Mains");
  const undo = useUiStore.getState().undo;
  assert.ok(undo, "the move offers Undo");
  await undo!.undo();
  const revert = calls.filter((c) => c.method === "PATCH")[1]!.body;
  assert.deepEqual({ course_no: revert.course_no, hold: revert.hold }, { course_no: 1, hold: false });
});
