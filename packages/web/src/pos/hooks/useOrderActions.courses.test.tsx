import { settle, mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { OrderSnapshot } from "../api/types";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { posKeys } from "./queries";
import { useOrderActions } from "./useOrderActions";

/**
 * The order's course writes through the real hook and the real register client, with the register stubbed at `fetch`:
 * what goes on the wire, in which order, under which key and version, and what the screen is told.
 */

const ORDER = "00000000-0000-4000-8000-0000000000c1";
const snap = (version: number): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", version, order_type: "dine_in", status: "open", lines: [], courses: [] }) as unknown as OrderSnapshot;

type Call = { path: string; body: Record<string, unknown>; key: string | null };
type Reply = { status: number; body: unknown } | "network";
const ok = (version: number): Reply => ({ status: 200, body: { data: snap(version), warnings: [] } });
const refused = (status: number, code: string, message = "The register's words", details?: Record<string, unknown>): Reply => ({ status, body: { code, message, details } });

/** The register: each request gets the next reply from `replies` once `gate` lets it through. */
function stubRegister(replies: (call: Call, n: number) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = await req.clone().text();
    const call: Call = { path: new URL(req.url).pathname, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, key: req.headers.get("idempotency-key") };
    calls.push(call);
    const reply = await replies(call, calls.length - 1);
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

let actions!: ReturnType<typeof useOrderActions>;
function Probe() {
  actions = useOrderActions(ORDER);
  return null;
}

async function mountActions(version = 1) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(posKeys.order(ORDER), snap(version));
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Probe />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return qc;
}

const notices = () => useUiStore.getState().notices.map((n) => ({ text: n.text, tone: n.tone }));
const remedies = () => useUiStore.getState().notices.map((n) => ({ text: n.text, remedy: n.remedy }));
const fires = (calls: Call[]) => calls.filter((c) => c.path.endsWith("/fire"));

beforeEach(() => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {} });
});

test("two different sends in flight both reach the register, in the order they were tapped", async () => {
  await mountActions();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let version = 1;
  const calls = stubRegister(async () => {
    await gate;
    return ok(++version);
  });
  // Send on Starters, then Send on Mains, then the dock's Send, all before the register answers the first.
  const starters = actions.sendCourse(1, "Starters");
  const mains = actions.sendCourse(2, "Mains");
  const all = actions.send();
  await settle(20);
  release();
  await Promise.all([starters, mains, all]);
  assert.deepEqual(
    fires(calls).map((c) => c.body),
    [{ expected_version: 1, course_no: 1 }, { expected_version: 2, course_no: 2 }, { expected_version: 3 }],
  );
  // Each request is its own, under its own key.
  assert.equal(new Set(fires(calls).map((c) => c.key)).size, 3);
});

test("an identical double tap sends once; Send and 'Send and hold the rest' on one course are not identical", async () => {
  await mountActions();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let version = 1;
  const calls = stubRegister(async () => {
    await gate;
    return ok(++version);
  });
  const first = actions.sendCourse(1, "Starters");
  const again = actions.sendCourse(1, "Starters");
  const holdRest = actions.sendCourse(1, "Starters", { holdLater: true });
  assert.equal(first, again, "the second identical tap joins the first");
  await settle(20);
  release();
  await Promise.all([first, again, holdRest]);
  assert.deepEqual(
    fires(calls).map((c) => c.body),
    [{ expected_version: 1, course_no: 1 }, { expected_version: 2, course_no: 1, hold_later: true }],
  );
  // The dock's double tap still joins.
  const a = actions.send();
  const b = actions.send();
  assert.equal(a, b);
  await a;
});

test("a course send replayed after reconnect, refused for a version its own queued add moved on, goes again without a version under a new key and blames no one", async () => {
  await mountActions(4);
  // The first send's reply is lost (and the client's own second ask too); back online, the identical replay meets the
  // version this station's own add moved on; then the send goes without a version.
  const calls = stubRegister((_c, n) => (n < 2 ? "network" : n === 2 ? refused(409, "version_conflict", "The order has changed") : ok(6)));
  const res = await actions.sendCourse(1, "Starters");
  assert.ok(res, "the send landed");
  const sent = fires(calls);
  assert.equal(sent.length, 4);
  // The replay is the identical request: same key, same version.
  assert.deepEqual(sent[2], { ...sent[0], path: sent[0]!.path });
  assert.equal(sent[2]!.body.expected_version, 4);
  // The retry after the conflict has no version and a key of its own.
  assert.deepEqual(sent[3]!.body, { course_no: 1 });
  assert.notEqual(sent[3]!.key, sent[0]!.key);
  assert.equal(notices().some((n) => /another station/.test(n.text)), false, JSON.stringify(notices()));
  assert.equal(notices().some((n) => n.tone === "alert"), false, JSON.stringify(notices()));
  assert.ok(notices().some((n) => n.text === "Starters sent to the kitchen"));
});

test("'still being processed' on a retry is not an error: it asks again, the same request under the same key, until the answer comes", async () => {
  await mountActions(2);
  const calls = stubRegister((_c, n) => (n < 2 ? "network" : n === 2 ? refused(409, "state_conflict", "A request with this Idempotency-Key is still being processed") : ok(3)));
  const res = await actions.sendCourse(2, "Mains", { holdLater: true });
  assert.ok(res, "the send's own answer came back");
  const sent = fires(calls);
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map((c) => c.key)).size, 1, "every ask is the identical request under one key");
  assert.equal(new Set(sent.map((c) => JSON.stringify(c.body))).size, 1);
  assert.equal(notices().some((n) => n.tone === "alert"), false, JSON.stringify(notices()));
});

test("a hold replayed after reconnect that meets a version conflict is dropped without blaming another station", async () => {
  await mountActions(2);
  const calls = stubRegister((_c, n) => (n < 2 ? "network" : refused(409, "version_conflict", "The order has changed")));
  const res = await actions.holdCourse(3, "Desserts");
  assert.equal(res, null);
  assert.equal(calls.length, 3, "a hold is not sent again without its version");
  assert.equal(notices().some((n) => /another station/.test(n.text)), false, JSON.stringify(notices()));
  assert.ok(notices().some((n) => n.text === "The order changed while offline"), JSON.stringify(notices()));
});

test("the Undo of a course move sends the course back and nothing else, so a choice counted twice keeps its count", async () => {
  const LINE = "00000000-0000-4000-8000-0000000000d1";
  const boxed = (version: number, course_no: number) =>
    ({ ...snap(version), lines: [{ id: LINE, product_id: "box", name: "Kueh box", quantity: 1, status: "pending", course_no, seat_no: null, notes: null, modifiers: [{ modifier_id: "g:ondeh", group_id: "g", product_id: "ondeh", name: "Ondeh ondeh", quantity: 2, price: 0 }] }] }) as unknown as OrderSnapshot;
  const qc = await mountActions();
  qc.setQueryData(posKeys.order(ORDER), boxed(1, 3));
  const calls = stubRegister((call) => ({ status: 200, body: { data: boxed(Number(call.body.expected_version) + 1, Number(call.body.course_no)), warnings: [] } }));
  await actions.patchLine(LINE, { course_no: 2 }, "Moved Kueh box to Mains");
  const undo = useUiStore.getState().undo;
  assert.equal(undo?.label, "Moved Kueh box to Mains");
  await undo!.undo();
  await settle();
  const patches = calls.filter((c) => c.path.endsWith(`/lines/${LINE}`)).map((c) => c.body);
  assert.deepEqual(patches, [{ expected_version: 1, course_no: 2 }, { expected_version: 2, course_no: 3 }]);
});

test("Undo of a course move after another device sent the course: the POS's words for a sent item, the order read again, no Undo left", async () => {
  const qc = await mountActions(3);
  qc.setQueryData(posKeys.order(ORDER), { ...snap(3), lines: [{ id: "l-soup", name: "Soup", status: "pending", course_no: 1, quantity: 1, seat_no: null, notes: null }] } as unknown as OrderSnapshot);
  const calls = stubRegister((c) => {
    if (c.path.endsWith("/l-soup") && c.body.course_no === 2) return { status: 200, body: { data: { ...snap(4), lines: [{ id: "l-soup", name: "Soup", status: "pending", course_no: 2, quantity: 1 }] }, warnings: [] } };
    if (c.path.endsWith("/l-soup")) return refused(409, "state_conflict", "A sent line cannot be changed", { allowed_transitions: ["lines.void (Manager approval)"], reason: "line_sent" });
    return ok(5);
  });
  await actions.patchLine("l-soup", { course_no: 2 }, "Moved Soup to Mains");
  const undo = useUiStore.getState().undo;
  assert.ok(undo);
  await undo!.undo();
  await settle(10);
  assert.deepEqual(notices().filter((n) => n.tone === "alert"), [], "not the register's raw words in red");
  assert.ok(remedies().some((n) => n.text === "That item was sent meanwhile" && n.remedy === "A sent item keeps its course."), JSON.stringify(remedies()));
  assert.equal(useUiStore.getState().undo, null, "no Undo is left to press again");
  assert.equal(qc.getQueryState(posKeys.order(ORDER))?.isInvalidated, true, "the order is read again");
  assert.equal(calls.filter((c) => c.path.endsWith("/l-soup")).length, 2);
});

const sentRefusal = () => refused(409, "state_conflict", "A sent line cannot be changed", { allowed_transitions: ["lines.void (Manager approval)"], reason: "line_sent" });

test("a quantity save refused as sent: the POS's words for a sent line, never the course sentence, and the order read again", async () => {
  const qc = await mountActions(3);
  qc.setQueryData(posKeys.order(ORDER), { ...snap(3), lines: [{ id: "l-soup", name: "Soup", status: "pending", course_no: 1, quantity: 1, seat_no: null, notes: null }] } as unknown as OrderSnapshot);
  stubRegister(() => sentRefusal());
  await actions.patchLine("l-soup", { quantity: 2 });
  await settle(10);
  assert.deepEqual(remedies(), [{ text: "That item was sent meanwhile", remedy: "A sent line cannot be changed. Lower the quantity to void part of it." }]);
  assert.equal(qc.getQueryState(posKeys.order(ORDER))?.isInvalidated, true, "the order is read again");
});

test("a course move refused as sent says a sent item keeps its course", async () => {
  const qc = await mountActions(3);
  qc.setQueryData(posKeys.order(ORDER), { ...snap(3), lines: [{ id: "l-soup", name: "Soup", status: "pending", course_no: 1, quantity: 1, seat_no: null, notes: null }] } as unknown as OrderSnapshot);
  stubRegister(() => sentRefusal());
  await actions.patchLine("l-soup", { course_no: 2 }, "Moved Soup to Mains");
  await settle(10);
  assert.deepEqual(remedies(), [{ text: "That item was sent meanwhile", remedy: "A sent item keeps its course." }]);
  assert.equal(qc.getQueryState(posKeys.order(ORDER))?.isInvalidated, true, "the order is read again");
});

test("a group's Fire all sends its lines as line_ids; a second tap while it is on the wire joins it, with no error", async () => {
  const qc = await mountActions();
  qc.setQueryData(posKeys.order(ORDER), { ...snap(1), lines: [{ id: "kopi", status: "held" }, { id: "teh", status: "held" }, { id: "laksa", status: "held", course_no: 2 }] } as unknown as OrderSnapshot);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let n = 0;
  const calls = stubRegister(async () => {
    await gate;
    return n++ === 0 ? ok(2) : refused(409, "state_conflict", "Nothing to send");
  });
  const first = actions.fireHeld(new Set(), { ids: ["kopi", "teh"] });
  const second = actions.fireHeld(new Set(), { ids: ["teh", "kopi"] });
  release();
  await Promise.all([first, second]);
  await settle();
  assert.deepEqual(fires(calls).map((c) => c.body), [{ line_ids: ["kopi", "teh"], expected_version: 1 }]);
  assert.deepEqual(notices(), [{ text: "Sent to the kitchen", tone: "success" }]);
});
