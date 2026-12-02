import { button, mount, press, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import { act } from "react";
import type { CheckSnapshot, OrderSnapshot, SnapshotLine } from "../api/types";
import { PosProvider, type PosContextValue } from "../components/PosContext";
import { posKeys } from "../hooks/queries";
import { useOrderActions } from "../hooks/useOrderActions";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { BillScreen } from "./BillScreen";

/**
 * This station's own writes to one order never race each other: a count of bills chosen on Even (held back 250 ms) is
 * sent before a Pre-bill or a payment tapped inside that window, and each write goes with the version the one before
 * it left. A conflict with this station's own write is read again and sent once more; another station's change still
 * says so. The real screen and the real hook, with the register stubbed at `fetch`.
 */

const ORDER = "00000000-0000-4000-8000-0000000000f1";
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu: undefined, layout: undefined, floor: undefined, tablesById: new Map(), stationNames: new Map(), offline: false } as unknown as PosContextValue;
const totals = (total: number) => ({ tax_mode: "inclusive", tax_rounding: "per_line", subtotal: total, discount_total: 0, fee_total: 0, tax_total: 0, taxes: [], total });
const LINES = ["l-1", "l-2"].map((id, i) => ({ id, product_id: id, name: `Dish ${i + 1}`, quantity: 1, modifiers: [], notes: null, seat_no: null, course_no: null, status: "fired", source: "pos", round_id: null, amounts: { base: 1200, discount: 0, net: 1200, fee: 0, tax: 0, total: 1200 }, taxes: [], sort: i }) as unknown as SnapshotLine);
const bills = (n: number): CheckSnapshot[] =>
  Array.from({ length: n }, (_, i) => ({ id: `check-${i + 1}`, index: i + 1, label: `Bill ${i + 1}`, seat_no: null, status: "open", locked: false, allocations: LINES.map((l) => ({ line_id: l.id, share: `1/${n}`, base: Math.floor(1200 / n) })), payments: [], paid_total: 0, balance: Math.floor(2400 / n), rounding_total: 0, refunded_total: 0, totals: totals(Math.floor(2400 / n)), invoice_no: null, cancelled_invoices: [] }) as unknown as CheckSnapshot);
const order = (version: number, n: number): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", order_no: "A-001", version, order_type: "dine_in", table_id: null, status: "fired", pax: 2, lines: LINES, courses: [], checks: bills(n), balance: 2400, paid_total: 0, pricing_status: "live", adjustments: [], manual_applications: [], totals: totals(2400) }) as unknown as OrderSnapshot;

type Call = { path: string; method: string; body: Record<string, unknown>; status?: number };
/**
 * The register: one order whose version every write moves on, refusing a write sent with any other version. The
 * first write it is sent waits for `release` (a slow network), so a write that does not wait its turn overtakes it.
 */
function stubRegister() {
  const server = { version: 1, n: 2 };
  const calls: Call[] = [];
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let writes = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = await req.clone().text();
    const call: Call = { path: new URL(req.url).pathname, method: req.method, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    calls.push(call);
    const reply = (status: number, body: unknown) => {
      call.status = status;
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    // The order as it is now; anything else the screen reads (print jobs, printers) is empty.
    if (req.method === "GET") return reply(200, { data: call.path === `/v1/orders/${ORDER}` ? order(server.version, server.n) : [] });
    if (++writes === 1) await held;
    const expected = call.body.expected_version;
    if (typeof expected === "number" && expected !== server.version) return reply(409, { code: "version_conflict", message: "The order was changed by someone else", details: { current_version: server.version, expected_version: expected, order_id: ORDER } });
    server.version += 1;
    if (call.path.endsWith("/checks/split-even")) server.n = call.body.n as number;
    const data = order(server.version, server.n);
    if (call.path.endsWith("/prebill")) return reply(200, { data, jobs: [], events: [], warnings: [] });
    if (call.path.endsWith("/payments")) return reply(200, { data, payment: { id: call.body.payment_id, status: "recorded", amount: call.body.amount, change_due: 0 }, events: [], warnings: [] });
    return reply(200, { data, events: [], warnings: [] });
  }) as typeof fetch;
  return { calls, release, server, writes: () => calls.filter((c) => c.method === "POST").map((c) => ({ path: c.path.replace(`/v1/orders/${ORDER}`, "").replace(/^\/v1\/checks\/[^/]+/, "check"), expected: c.body.expected_version, status: c.status })) };
}

let actions!: ReturnType<typeof useOrderActions>;
function Screen() {
  actions = useOrderActions(ORDER);
  return <BillScreen orderId={ORDER} />;
}
async function render(snap: OrderSnapshot) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(posKeys.order(ORDER), snap);
  const view = await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <Screen />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return { root: view.container, qc, unmount: view.unmount };
}

const told = () => useUiStore.getState().notices.map((n) => n.text);
const elsewhere = (texts: string[]) => texts.filter((t) => /another station|changed by someone else/.test(t));

beforeEach(() => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {}, override: null });
});

test("'3 bills' then Pre-bill inside the 250 ms: the split goes first, then the pre-bill with the version it left; no 409, no notice", async () => {
  const register = stubRegister();
  await render(order(1, 2));
  await press(button("3 bills"));
  await press(button("Pre-bill"));
  // The window passes while the first write is still on its way.
  await settle(300);
  register.release();
  await settle(50);
  assert.deepEqual(register.writes(), [
    { path: "/checks/split-even", expected: 1, status: 200 },
    { path: "/prebill", expected: 2, status: 200 },
  ]);
  assert.equal(register.server.n, 3, "the tap on 3 bills was kept");
  assert.deepEqual(elsewhere(told()), []);
});

test("'3 bills' then a payment inside the 250 ms: the split goes first, then the payment with the version it left; no 409, no notice", async () => {
  const register = stubRegister();
  await render(order(1, 2));
  await press(button("3 bills"));
  let paid!: ReturnType<typeof actions.pay>;
  await act(async () => {
    paid = actions.pay(bills(2)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f2", tender_type_id: "cash", amount: 800 }, "Cash");
  });
  await settle(300);
  register.release();
  const res = await act(() => paid);
  await settle(50);
  assert.ok(res, "the payment was taken");
  assert.deepEqual(register.writes(), [
    { path: "/checks/split-even", expected: 1, status: 200 },
    { path: "check/payments", expected: 2, status: 200 },
  ]);
  assert.deepEqual(elsewhere(told()), []);
});

test("leaving the bill inside the 250 ms still sends the count of bills, once", async () => {
  const register = stubRegister();
  register.release();
  const { unmount } = await render(order(1, 2));
  await press(button("3 bills"));
  // Pay opens the pay screen: the bill screen goes.
  await unmount();
  await settle(300);
  assert.deepEqual(register.writes().map((w) => w.path), ["/checks/split-even"]);
});

test("a conflict whose newer version this station's own write left is read again and sent once more, with no notice", async () => {
  const register = stubRegister();
  register.release();
  const { qc } = await render(order(1, 2));
  await act(() => actions.splitEven(3));
  // The screen still holds the version before this station's own split (a read that came back late).
  qc.setQueryData(posKeys.order(ORDER), order(1, 2));
  await press(button("Pre-bill"));
  await settle(50);
  assert.deepEqual(register.writes(), [
    { path: "/checks/split-even", expected: 1, status: 200 },
    { path: "/prebill", expected: 1, status: 409 },
    { path: "/prebill", expected: 2, status: 200 },
  ]);
  assert.deepEqual(elsewhere(told()), []);
});

test("another station's change still says the order changed on another station, and nothing is sent again", async () => {
  const register = stubRegister();
  register.release();
  await render(order(1, 2));
  // Another station moves the order on; this station has not heard yet.
  register.server.version = 7;
  const res = await act(() => actions.pay(bills(2)[0]!, { payment_id: "00000000-0000-4000-8000-0000000000f3", tender_type_id: "cash", amount: 1200 }, "Cash"));
  await settle(20);
  assert.equal(res, null);
  assert.deepEqual(register.writes(), [{ path: "check/payments", expected: 1, status: 409 }]);
  assert.deepEqual(told(), ["The order changed on another station"]);
});
