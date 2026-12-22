import { button, mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import { act } from "react";
import type { CheckPayment, CheckSnapshot, CompiledProduct, OrderSnapshot, SnapshotLine } from "../api/types";
import { PosProvider, type PosContextValue } from "../components/PosContext";
import { posKeys } from "../hooks/queries";
import { useApi } from "../hooks/useApi";
import { useNowActions } from "../hooks/useNowActions";
import { dropHeldWrite, forgetOwnVersions, markReadyInTurn, useOrderActions } from "../hooks/useOrderActions";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { BillScreen } from "./BillScreen";

/**
 * This station's own writes to one order never race each other: a count of bills chosen on Even (held back 250 ms) is
 * sent before a Pre-bill or a payment tapped inside that window, and each write goes with the version the one before
 * it left. A conflict whose current version this station's own write left is sent once more with that version; another
 * station's change still says so. The real screen and the real hooks, with the register stubbed at `fetch` and the
 * page's timers the test's own.
 */

const ORDER = "00000000-0000-4000-8000-0000000000f1";
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu: undefined, layout: undefined, floor: undefined, tablesById: new Map(), stationNames: new Map(), offline: false } as unknown as PosContextValue;
const totals = (total: number) => ({ tax_mode: "inclusive", tax_rounding: "per_line", subtotal: total, discount_total: 0, fee_total: 0, tax_total: 0, taxes: [], total });
const LINES = ["l-1", "l-2"].map((id, i) => ({ id, product_id: id, name: `Dish ${i + 1}`, quantity: 1, modifiers: [], notes: null, seat_no: null, course_no: null, status: "fired", source: "pos", round_id: null, amounts: { base: 1200, discount: 0, net: 1200, fee: 0, tax: 0, total: 1200 }, taxes: [], sort: i }) as unknown as SnapshotLine);
const bills = (n: number): CheckSnapshot[] =>
  Array.from({ length: n }, (_, i) => ({ id: `check-${i + 1}`, index: i + 1, label: `Bill ${i + 1}`, seat_no: null, status: "open", locked: false, allocations: LINES.map((l) => ({ line_id: l.id, share: `1/${n}`, base: Math.floor(1200 / n) })), payments: [], paid_total: 0, balance: Math.floor(2400 / n), rounding_total: 0, refunded_total: 0, totals: totals(Math.floor(2400 / n)), invoice_no: null, cancelled_invoices: [] }) as unknown as CheckSnapshot);
const order = (version: number, n: number, balance = 2400): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", order_no: "A-001", version, order_type: "dine_in", table_id: null, status: "fired", pax: 2, lines: LINES, courses: [], checks: bills(n), balance, paid_total: 0, pricing_status: "live", adjustments: [], manual_applications: [], totals: totals(2400) }) as unknown as OrderSnapshot;
const PRODUCT = { id: "p-1", name: "Kopi", tax_class_id: null, tags: [], category_id: null } as unknown as CompiledProduct;
const PAYMENT = { id: "00000000-0000-4000-8000-0000000000p1", amount: 1200, tender: "Cash", status: "recorded" } as unknown as CheckPayment;

type Call = { path: string; method: string; body: Record<string, unknown>; key: string | null; status?: number };
/**
 * The register: one order whose version every write moves on, refusing a write sent with any other version. The
 * first write it is sent waits for `release` (a slow network), so a write that does not wait its turn overtakes it.
 * `afterConflict` and `beforeOrderRead` run once, as another station writing at that moment.
 */
function stubRegister() {
  const server = { version: 1, n: 2, balance: 2400, splitRefusal: null as string | null, refuseNextSplit: null as string | null };
  const hooks: { afterConflict: (() => void) | null; beforeOrderRead: (() => void) | null } = { afterConflict: null, beforeOrderRead: null };
  const calls: Call[] = [];
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let writes = 0;
  const once = (name: keyof typeof hooks) => {
    const run = hooks[name];
    hooks[name] = null;
    run?.();
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = await req.clone().text();
    const call: Call = { path: new URL(req.url).pathname, method: req.method, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, key: req.headers.get("idempotency-key") };
    calls.push(call);
    const reply = (status: number, body: unknown) => {
      call.status = status;
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    const now = () => order(server.version, server.n, server.balance);
    // The order as it is now; anything else the screen reads (print jobs, printers, refunds) is empty.
    if (req.method === "GET") {
      if (call.path !== `/v1/orders/${ORDER}`) return reply(200, { data: [] });
      once("beforeOrderRead");
      return reply(200, { data: now() });
    }
    if (++writes === 1) await held;
    if (call.path.endsWith("/checks/split-even") && server.splitRefusal) return reply(409, { code: "state_conflict", message: server.splitRefusal });
    if (call.path.endsWith("/checks/split-even") && server.refuseNextSplit) {
      const message = server.refuseNextSplit;
      server.refuseNextSplit = null;
      return reply(409, { code: "state_conflict", message });
    }
    const expected = call.body.expected_version;
    if (typeof expected === "number" && expected !== server.version) {
      const res = reply(409, { code: "version_conflict", message: "The order was changed by someone else", details: { current_version: server.version, expected_version: expected, order_id: ORDER } });
      once("afterConflict");
      return res;
    }
    server.version += 1;
    if (call.path.endsWith("/checks/split-even")) server.n = call.body.n as number;
    const data = now();
    if (call.path.endsWith("/invoice")) return reply(200, { data: { invoice_no: "INV-1", issued_at: "2026-01-01T00:00:00Z", reused: false, pdf_url: "/x.pdf" } });
    if (call.path.endsWith("/payment-intents")) return reply(200, { data: { id: call.body.intent_id, check_id: "check-1", amount: call.body.amount, status: "pending" } });
    if (call.path.endsWith("/prebill")) return reply(200, { data, jobs: [], events: [], warnings: [] });
    if (call.path.endsWith("/payments")) return reply(200, { data, payment: { id: call.body.payment_id, status: "recorded", amount: call.body.amount, change_due: 0 }, events: [], warnings: [] });
    if (call.path.endsWith("/void")) return reply(200, { data, void: { payment_id: PAYMENT.id, status: "voided" }, events: [], warnings: [] });
    if (call.path.endsWith("/refunds")) return reply(200, { data, refund: { id: call.body.refund_id }, events: [], warnings: [] });
    return reply(200, { data, events: [], warnings: [] });
  }) as typeof fetch;
  const name = (path: string) => path.replace(`/v1/orders/${ORDER}`, "").replace(/^\/v1\/checks\/[^/]+/, "check").replace(/^\/v1\/payments\/[^/]+/, "payment");
  return { calls, release, server, hooks, writes: () => calls.filter((c) => c.method === "POST").map((c) => ({ path: name(c.path), expected: c.body.expected_version, status: c.status })) };
}

let actions!: ReturnType<typeof useOrderActions>;
let now!: ReturnType<typeof useNowActions>;
let api!: ReturnType<typeof useApi>;
function Screen({ bill = true }: { bill?: boolean }) {
  actions = useOrderActions(ORDER);
  now = useNowActions("outlet-1");
  api = useApi();
  return bill ? <BillScreen orderId={ORDER} /> : null;
}
async function render(snap: OrderSnapshot) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(posKeys.order(ORDER), snap);
  const tree = (bill: boolean) => (
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <Screen bill={bill} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
  const view = await mount(tree(true));
  // Leaving the bill: the screen goes, the hooks stay.
  return { root: view.container, qc, leave: () => view.rerender(tree(false)) };
}

/**
 * The page's timers are the test's (the 250 ms of a held count of bills, the notices' and the queries' own), so no
 * test waits on the clock: `clock(ms)` moves it on, and `until` lets promises and fetches run until a condition holds.
 */
/** A test that goes wrong fails in seconds instead of waiting on a promise that never settles. */
const LIMIT = { timeout: 20_000 };
async function withClock(body: () => Promise<void>) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await body();
  } finally {
    mock.timers.reset();
  }
}
const turn = () => act(async () => {
  mock.timers.tick(0);
  await new Promise<void>((r) => setImmediate(r));
});
const clock = (ms: number) => act(async () => mock.timers.tick(ms));
async function until(what: string, holds: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (holds()) return;
    await turn();
  }
  assert.fail(`never: ${what}`);
}
/** Every request made so far has been answered, and the page has done what it does with the answers. */
async function quiet(register: ReturnType<typeof stubRegister>) {
  await until("every request answered", () => register.calls.every((c) => c.status !== undefined));
  for (let i = 0; i < 10; i++) await turn();
}
const tap = async (el: HTMLElement) => {
  await act(async () => el.click());
  await turn();
};
const payButton = (label: string) => [...document.querySelectorAll<HTMLElement>(`[aria-label="${label}"] button, section button`)].find((b) => b.textContent?.startsWith("Pay ")) ?? button(`Pay ${label}`);

const told = () => useUiStore.getState().notices.map((n) => n.text);
const elsewhere = (texts: string[]) => texts.filter((t) => /another station|changed by someone else/.test(t));

beforeEach(() => {
  dropHeldWrite(ORDER);
  forgetOwnVersions(ORDER);
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {}, override: null });
  useNavStore.setState({ screen: { kind: "bill", orderId: ORDER, from: "floor" } } as never);
});

test("'3 bills' then Pre-bill inside the 250 ms: the split goes first, then the pre-bill with the version it left; no 409, no notice", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    await render(order(1, 2));
    await tap(button("3 bills"));
    await tap(button("Print bill"));
    // The window passes while the first write is still on its way.
    await clock(300);
    await until("the split sent", () => register.calls.some((c) => c.method === "POST"));
    register.release();
    await quiet(register);
    assert.deepEqual(register.writes(), [
      { path: "/checks/split-even", expected: 1, status: 200 },
      { path: "/prebill", expected: 2, status: 200 },
    ]);
    assert.equal(register.server.n, 3, "the tap on 3 bills was kept");
    assert.deepEqual(elsewhere(told()), []);
  }));

test("'3 bills' then a payment inside the 250 ms: the split goes first, then the payment with the version it left; no 409, no notice", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    await render(order(1, 2));
    await tap(button("3 bills"));
    let paid!: ReturnType<typeof actions.pay>;
    await act(async () => {
      paid = actions.pay(bills(2)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f2", tender_type_id: "cash", amount: 800 }, { name: "Cash", is_cash: true });
    });
    await clock(300);
    register.release();
    await quiet(register);
    assert.ok(await paid, "the payment was taken");
    assert.deepEqual(register.writes(), [
      { path: "/checks/split-even", expected: 1, status: 200 },
      { path: "check/payments", expected: 2, status: 200 },
    ]);
    assert.deepEqual(elsewhere(told()), []);
  }));

test("leaving the bill inside the 250 ms still sends the count of bills, once", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { leave } = await render(order(1, 2));
    await tap(button("3 bills"));
    await leave();
    await clock(300);
    await quiet(register);
    assert.deepEqual(register.writes().map((w) => w.path), ["/checks/split-even"]);
  }));

for (const [what, gone] of [
  ["paid", (o: OrderSnapshot) => ({ ...o, checks: o.checks.map((c, i) => (i === 0 ? { ...c, locked: true, status: "paid" } : c)) })],
  ["closed", (o: OrderSnapshot) => ({ ...o, status: "completed" })],
  ["cancelled", (o: OrderSnapshot) => ({ ...o, status: "cancelled" })],
  ["invoiced", (o: OrderSnapshot) => ({ ...o, checks: o.checks.map((c, i) => (i === 0 ? { ...c, invoice_no: "INV-1" } : c)) })],
  ["waiting on a card terminal", (o: OrderSnapshot) => o],
] as const) {
  test(`leaving the bill inside the 250 ms once the order was ${what} drops the count of bills: nothing sent, no error`, LIMIT, () =>
    withClock(async () => {
      const register = stubRegister();
      register.release();
      const { qc, leave } = await render(order(1, 2));
      await tap(button("3 bills"));
      // Heard from the register meanwhile (this station's payment, or another station's).
      qc.setQueryData(posKeys.order(ORDER), gone(order(2, 2)) as OrderSnapshot);
      if (what === "waiting on a card terminal") qc.setQueryData(posKeys.paymentIntents(ORDER), [{ id: "intent-1", order_id: ORDER, check_id: "check-1", state: "pending" }]);
      await leave();
      await clock(300);
      await quiet(register);
      assert.deepEqual(register.writes(), []);
      assert.deepEqual(told(), []);
    }));
}

test("Pay tapped inside the 250 ms opens the payment on the bills the split left, once it has landed", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    const { qc } = await render(order(1, 2));
    await tap(button("3 bills"));
    await tap(payButton("Bill 1"));
    await until("the split sent", () => register.calls.some((c) => c.method === "POST"));
    assert.equal(useNavStore.getState().screen.kind, "bill", "Pay waits for the split");
    register.release();
    await quiet(register);
    assert.deepEqual(useNavStore.getState().screen, { kind: "pay", orderId: ORDER, checkId: "check-1", from: "floor", returnTo: "bill" });
    assert.equal(qc.getQueryData<OrderSnapshot>(posKeys.order(ORDER))!.checks.find((c) => c.id === "check-1")!.balance, 800, "the amount Pay offers is a third");
  }));

test("a count of bills the register refuses stops the Pre-bill and the payment behind it: the refusal is said once, nothing else is sent", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    register.server.splitRefusal = "Bill 1 has tax invoice INV-1";
    await render(order(1, 2));
    await tap(button("3 bills"));
    await tap(button("Print bill"));
    await quiet(register);
    await tap(button("4 bills"));
    let paid!: ReturnType<typeof actions.pay>;
    await act(async () => {
      paid = actions.pay(bills(2)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f4", tender_type_id: "cash", amount: 1200 }, { name: "Cash", is_cash: true });
    });
    await quiet(register);
    assert.equal(await paid, null);
    await tap(button("5 bills"));
    await tap(payButton("Bill 1"));
    await quiet(register);
    assert.equal(useNavStore.getState().screen.kind, "bill", "Pay does not open");
    assert.deepEqual(register.writes().map((w) => w.path), ["/checks/split-even", "/checks/split-even", "/checks/split-even"]);
    // The same refusal is one notice on screen; nothing is said for the writes that waited behind it.
    assert.deepEqual(told(), ["Bill 1 has tax invoice INV-1"]);
  }));

test("a conflict whose newer version this station's own write left is sent once more with that version, with no notice", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    await act(() => actions.splitEven(3));
    // The screen still holds the version before this station's own split (a read that came back late).
    qc.setQueryData(posKeys.order(ORDER), order(1, 2));
    await tap(button("Print bill"));
    await quiet(register);
    assert.deepEqual(register.writes(), [
      { path: "/checks/split-even", expected: 1, status: 200 },
      { path: "/prebill", expected: 1, status: 409 },
      { path: "/prebill", expected: 2, status: 200 },
    ]);
    assert.deepEqual(elsewhere(told()), []);
  }));

test("the payment sent once more after its own conflict keeps its Idempotency-Key", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    await act(() => actions.splitEven(3));
    qc.setQueryData(posKeys.order(ORDER), order(1, 2));
    const id = "00000000-0000-4000-8000-0000000000f5";
    const res = await act(() => actions.pay(bills(3)[0]!, { payment_id: id, tender_type_id: "cash", amount: 800 }, { name: "Cash", is_cash: true }));
    assert.ok(res);
    const payments = register.calls.filter((c) => c.path.endsWith("/payments"));
    assert.deepEqual(payments.map((c) => ({ expected: c.body.expected_version, status: c.status, key: c.key })), [
      { expected: 1, status: 409, key: id },
      { expected: 2, status: 200, key: id },
    ]);
  }));

test("another station's write between this station's own conflict and its retry still says so, and nothing goes through", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    await act(() => actions.splitEven(3));
    qc.setQueryData(posKeys.order(ORDER), order(1, 2));
    // The payment's 409 names version 2 (this station's split); another station then moves the order to 3.
    register.hooks.afterConflict = () => {
      register.server.version = 3;
    };
    const res = await act(() => actions.pay(bills(3)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f6", tender_type_id: "cash", amount: 800 }, { name: "Cash", is_cash: true }));
    await quiet(register);
    assert.equal(res, null);
    assert.deepEqual(register.writes(), [
      { path: "/checks/split-even", expected: 1, status: 200 },
      { path: "check/payments", expected: 1, status: 409 },
      { path: "check/payments", expected: 2, status: 409 },
    ]);
    assert.deepEqual(told(), ["The order changed on another station"]);
  }));

test("another station's change still says the order changed on another station, and nothing is sent again", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    await render(order(1, 2));
    // Another station moves the order on; this station has not heard yet.
    register.server.version = 7;
    const res = await act(() => actions.pay(bills(2)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f3", tender_type_id: "cash", amount: 1200 }, { name: "Cash", is_cash: true }));
    await quiet(register);
    assert.equal(res, null);
    assert.deepEqual(register.writes(), [{ path: "check/payments", expected: 1, status: 409 }]);
    assert.deepEqual(told(), ["The order changed on another station"]);
  }));

test("the version read after issuing an invoice is not taken for this station's own: another station's change there still says so", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    // The invoice moves the order to 2; another station moves it to 3 before this station reads it again.
    register.hooks.beforeOrderRead = () => {
      register.server.version = 3;
    };
    assert.ok(await act(() => actions.issueInvoice("check-1")));
    qc.setQueryData(posKeys.order(ORDER), order(2, 2));
    useUiStore.setState({ notices: [] });
    await tap(button("Print bill"));
    await quiet(register);
    assert.deepEqual(register.writes(), [
      { path: "check/invoice", expected: undefined, status: 200 },
      { path: "/prebill", expected: 2, status: 409 },
    ]);
    assert.equal(elsewhere(told()).length, 1, "the change on another station is said");
  }));

for (const [what, write] of [
  ["Ready", (qc: QueryClient) => markReadyInTurn(api, qc, { id: ORDER, version: 1 })],
  ["Collect", () => now.collect({ id: ORDER } as never)],
  ["an add sent again without a version", () => actions.addLine({ product: PRODUCT, quantity: 1, orderType: "dine_in" })],
] as const) {
  test(`the version ${what} left is this station's own: a later conflict on it is sent once more, with no notice`, LIMIT, () =>
    withClock(async () => {
      const register = stubRegister();
      register.release();
      register.server.balance = 0;
      // For the add: another station moved the order on, so the add goes again without a version.
      if (what.startsWith("an add")) register.server.version = 5;
      const { qc } = await render(order(1, 2, 0));
      await act(async () => {
        await write(qc);
      });
      await quiet(register);
      const left = register.server.version;
      qc.setQueryData(posKeys.order(ORDER), order(1, 2, 0));
      useUiStore.setState({ notices: [] });
      await tap(button("Print bill"));
      await quiet(register);
      assert.deepEqual(register.writes().slice(-2), [
        { path: "/prebill", expected: 1, status: 409 },
        { path: "/prebill", expected: left, status: 200 },
      ]);
      assert.deepEqual(elsewhere(told()), []);
    }));
}

test("a Send after this station's own write goes once more with the version that write left, not the same stale one", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    await act(() => actions.splitEven(3));
    qc.setQueryData(posKeys.order(ORDER), order(1, 2));
    await act(() => actions.sendCourse(1, "Mains"));
    await quiet(register);
    assert.deepEqual(register.writes(), [
      { path: "/checks/split-even", expected: 1, status: 200 },
      { path: "/fire", expected: 1, status: 409 },
      { path: "/fire", expected: 2, status: 200 },
    ]);
    assert.deepEqual(elsewhere(told()), []);
  }));

for (const [what, write, path] of [
  ["a refund", () => actions.refund(bills(3)[0]!, { request: { kind: "amount", amount: 100 }, reason: "Wrong dish" } as never, 100), "check/refunds"],
  ["a void", () => actions.voidPayment(PAYMENT, "Taken twice"), "payment/void"],
  ["a terminal start", () => actions.startTerminal(bills(3)[0]!, { intent_id: "00000000-0000-4000-8000-0000000000f7", tender_type_id: "card", amount: 800 }), "check/payment-intents"],
  ["an invoice", () => actions.issueInvoice("check-1"), "check/invoice"],
  ["Ready", (qc: QueryClient) => markReadyInTurn(api, qc, { id: ORDER, version: 1 }), "/ready"],
  ["Collect", () => now.collect({ id: ORDER } as never), "/complete"],
] as const) {
  test(`${what} waits its turn behind this station's earlier write and goes with the version read then`, LIMIT, () =>
    withClock(async () => {
      const register = stubRegister();
      register.server.balance = 0;
      const { qc } = await render(order(1, 2, 0));
      let split!: Promise<unknown>;
      await act(async () => {
        split = actions.splitEven(3);
      });
      await until("the split sent", () => register.calls.some((c) => c.method === "POST"));
      let done!: Promise<unknown>;
      await act(async () => {
        done = write(qc);
      });
      for (let i = 0; i < 10; i++) await turn();
      assert.deepEqual(register.writes().map((w) => w.path), ["/checks/split-even"], `${what} waits`);
      register.release();
      await act(async () => {
        await split;
        await done;
      });
      await quiet(register);
      // An invoice sends no version; the others the version the split left.
      assert.deepEqual(register.writes(), [
        { path: "/checks/split-even", expected: 1, status: 200 },
        { path, expected: path === "check/invoice" ? undefined : 2, status: 200 },
      ]);
    }));
}

/* ---- What the cashier sees while a count of bills is on its way ---- */

const pressed = () => [...document.querySelectorAll<HTMLElement>('[aria-label="Number of bills"] button[aria-pressed="true"]')].map((b) => b.getAttribute("aria-label"));
/** Every screen the station opened, in turn. */
function screensOpened() {
  const seen: string[] = [];
  const stop = useNavStore.subscribe((s, prev) => {
    if (s.screen !== prev.screen) seen.push(s.screen.kind);
  });
  return { seen, stop };
}

for (const [what, away] of [
  ["leaving the bill", async (view: Awaited<ReturnType<typeof render>>) => view.leave()],
  ["opening another order", async () => act(async () => useNavStore.setState({ screen: { kind: "bill", orderId: "00000000-0000-4000-8000-0000000000f9", from: "floor" } }))],
] as const) {
  test(`${what} while Pay waits for the count of bills: Pay never opens`, LIMIT, () =>
    withClock(async () => {
      const register = stubRegister();
      const view = await render(order(1, 2));
      await tap(button("3 bills"));
      await tap(payButton("Bill 1"));
      await until("the split sent", () => register.calls.some((c) => c.method === "POST"));
      await away(view);
      const opened = screensOpened();
      register.release();
      await quiet(register);
      opened.stop();
      assert.deepEqual(opened.seen, [], "no Pay screen opened");
      assert.equal(register.server.n, 3, "the count of bills still went");
    }));
}

test("a second tap on Pay while it waits does nothing: the controls are busy, and Pay opens once", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    await render(order(1, 2));
    await tap(button("3 bills"));
    await tap(payButton("Bill 1"));
    await until("the split sent", () => register.calls.some((c) => c.method === "POST"));
    assert.ok(payButton("Bill 1").hasAttribute("data-disabled"), "Pay is busy");
    assert.ok(button("Print bill").hasAttribute("data-disabled"), "Print bill is busy");
    const opened = screensOpened();
    await tap(payButton("Bill 1"));
    register.release();
    await quiet(register);
    opened.stop();
    assert.deepEqual(opened.seen, ["pay"]);
    assert.deepEqual(register.writes().map((w) => w.path), ["/checks/split-even"]);
  }));

test("Pay tapped on a bill the count of bills removes says so", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.server.n = 3;
    await render(order(1, 3));
    await tap(button("2 bills"));
    const third = [...document.querySelector('[aria-label="Bill 3"]')!.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.startsWith("Pay "))!;
    await tap(third);
    register.release();
    await quiet(register);
    assert.equal(useNavStore.getState().screen.kind, "bill", "Pay does not open");
    assert.deepEqual(told(), ["Bill 3 is no longer on the order"]);
  }));

test("'3 bills' refused while '4 bills' waits behind it: 4 still goes, and the register and the chips both say 4", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.server.refuseNextSplit = "Bill 1 has tax invoice INV-1";
    await render(order(1, 2));
    await tap(button("3 bills"));
    await clock(300);
    await until("3 sent", () => register.calls.some((c) => c.method === "POST"));
    await tap(button("4 bills"));
    await clock(300);
    register.release();
    await quiet(register);
    assert.deepEqual(register.writes().map((w) => [w.path, w.status]), [
      ["/checks/split-even", 409],
      ["/checks/split-even", 200],
    ]);
    assert.equal(register.server.n, 4);
    assert.deepEqual(pressed(), ["4 bills"]);
    assert.ok(told().length <= 1, "one notice for 3 at most");
  }));

test("a refused count of bills with nothing after it: the chips go back to the register's count", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    register.server.splitRefusal = "Bill 1 has tax invoice INV-1";
    await render(order(1, 2));
    await tap(button("3 bills"));
    await clock(300);
    await quiet(register);
    assert.equal(register.server.n, 2);
    assert.deepEqual(pressed(), ["2 bills"]);
    assert.deepEqual(told(), ["Bill 1 has tax invoice INV-1"]);
  }));

test("'3 bills' refused while '4 bills' is on its way: the chips say 4 until the register answers it, never the register's 2", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.server.refuseNextSplit = "Bill 1 has tax invoice INV-1";
    await render(order(1, 2));
    // The register answers 4 only when the test lets it.
    const reply = globalThis.fetch;
    let answer4 = () => {};
    const four = new Promise<void>((r) => (answer4 = r));
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      if (req.method === "POST" && (JSON.parse(await req.clone().text()) as { n?: number }).n === 4) await four;
      return reply(req);
    }) as typeof fetch;
    await tap(button("3 bills"));
    await clock(300);
    await until("3 sent", () => register.calls.some((c) => c.method === "POST"));
    await tap(button("4 bills"));
    await clock(300);
    register.release();
    await until("3 refused", () => register.calls.some((c) => c.status === 409));
    for (let i = 0; i < 10; i++) await turn();
    assert.deepEqual(pressed(), ["4 bills"], "4 is still on its way");
    answer4();
    await quiet(register);
    assert.deepEqual(pressed(), ["4 bills"]);
  }));

/** By item: Dish 1 whole on Bill 1, Dish 2 whole on Bill 2. */
const byItem = (o: OrderSnapshot, bill1: Partial<CheckSnapshot> = {}): OrderSnapshot => ({ ...o, checks: o.checks.map((c, i) => ({ ...c, ...(i === 0 ? bill1 : {}), allocations: [{ line_id: LINES[i]!.id, share: "1", base: 1200 }] }) as CheckSnapshot) });
const lineButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[aria-label="Lines"] button')].find((b) => b.textContent?.includes(name))!;
/** The order's card payment on the terminal, as the register lists it; the page hears of it on its next turn. */
const terminal = async (qc: QueryClient, state: string) => {
  await act(async () => qc.setQueryData(posKeys.paymentIntents(ORDER), [{ id: "intent-1", order_id: ORDER, check_id: "check-1", state }]));
  await turn();
};
const saysPaid = () => document.body.textContent!.includes("is paid") || [...document.querySelectorAll("[aria-description]")].some((e) => e.getAttribute("aria-description")!.includes("is paid"));

test("an unpaid bill with a tax invoice is never called paid: its lines move as before; making the bills again says the invoice holds them", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    await render(byItem(order(1, 2), { invoice_no: "INV-1" }));
    assert.equal(saysPaid(), false);
    await tap(button("Even"));
    assert.deepEqual(told(), ["Bill 1 has tax invoice INV-1. Keep the bills as they are: the invoice records this split."]);
    assert.ok(!lineButton("Dish 1").hasAttribute("data-disabled"), "its lines can be picked");
    await tap(lineButton("Dish 1"));
    await tap(button("Bill 2, move the selected line here"));
    await quiet(register);
    assert.deepEqual(register.writes().map((w) => [w.path, w.status]), [["/checks/allocate", 200]]);
  }));

test("a card payment waiting on the terminal locks every split control: nothing is sent; once it has finished they work again", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(byItem(order(1, 2)));
    await quiet(register);
    await tap(lineButton("Dish 1"));
    await terminal(qc, "pending");
    assert.ok(lineButton("Dish 2").hasAttribute("data-disabled"), "lines cannot be picked");
    assert.ok(button("Share between bills…").hasAttribute("data-disabled"));
    assert.throws(() => button("Bill 2, move the selected line here"), "no bill takes the picked line");
    assert.equal(document.querySelector('[aria-label="Bill 2"] button[aria-pressed]'), null, "a bill's own lines cannot be picked");
    await tap(lineButton("Dish 2"));
    await tap(button("Share between bills…"));
    await quiet(register);
    assert.deepEqual(register.writes(), []);
    await terminal(qc, "approved");
    await tap(button("Bill 2, move the selected line here"));
    await quiet(register);
    assert.deepEqual(register.writes().map((w) => [w.path, w.status]), [["/checks/allocate", 200]]);
  }));

test("a card payment waiting on the terminal locks the count of bills: a tap on a chip sends nothing; once it has finished it goes", LIMIT, () =>
  withClock(async () => {
    const register = stubRegister();
    register.release();
    const { qc } = await render(order(1, 2));
    await quiet(register);
    await terminal(qc, "pending");
    assert.ok(button("3 bills").hasAttribute("data-disabled"));
    await tap(button("3 bills"));
    await clock(300);
    await quiet(register);
    assert.deepEqual(register.writes(), []);
    await terminal(qc, "approved");
    await tap(button("3 bills"));
    await clock(300);
    await quiet(register);
    assert.deepEqual(register.writes().map((w) => [w.path, w.status]), [["/checks/split-even", 200]]);
  }));

test("'Print all bills' shows only when more than one bill can print; one bill prints from its own button", LIMIT, () =>
  withClock(async () => {
    stubRegister();
    const one = await render(order(1, 1));
    const labels = () => [...one.root.querySelectorAll("button")].map((b) => b.textContent?.trim());
    assert.ok(labels().includes("Print bill"));
    assert.ok(!labels().includes("Print all bills"), "no footer button with one bill");
    await one.leave();
    const two = await render(order(1, 2));
    const all = [...two.root.querySelectorAll("button")].map((b) => b.textContent?.trim());
    assert.deepEqual(all.filter((t) => t === "Print all bills"), ["Print all bills"], `the footer button with two bills: ${all.join("|")}`);
  }));
