import { settle, mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CompiledProduct, OrderSnapshot, SnapshotLine } from "../api/types";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { applySnapshot, posKeys } from "./queries";
import { useOrderActions } from "./useOrderActions";

/**
 * Tapping the same item again raises the quantity of its line ("5 × Kopi"), through the real hook and the real register
 * client, with the register stubbed at `fetch`: the screen shows the raised quantity at once and never counts a tap
 * twice, the add asks the register to merge, and Undo takes off what the tap added from the line it joined.
 */

const ORDER = "00000000-0000-4000-8000-0000000000e1";
const KOPI = "00000000-0000-4000-8000-00000000000a";
const LINE = "00000000-0000-4000-8000-0000000000f1";
const kopi = { id: KOPI, name: "Kopi", kitchen_name: null, sku: null, tax_class_id: "tax", tags: [], category_id: null } as unknown as CompiledProduct;
const line = (id: string, quantity: number, more: Partial<SnapshotLine> = {}) => ({ id, product_id: KOPI, name: "Kopi", quantity, status: "pending", seat_no: null, notes: null, modifiers: [], open_price: null, round_id: null, added_by: "Mia", amounts: { base: 180 * quantity }, ...more }) as unknown as SnapshotLine;
const snap = (version: number, lines: SnapshotLine[]): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", version, order_type: "takeaway", status: "open", pricing_status: "live", lines }) as unknown as OrderSnapshot;

type Call = { path: string; body: Record<string, unknown> };
type Reply = { status: number; body: unknown };

function stubRegister(replies: (call: Call, n: number) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const text = await req.clone().text();
    const call: Call = { path: new URL(req.url).pathname, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    calls.push(call);
    const reply = await replies(call, calls.length - 1);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

let actions!: ReturnType<typeof useOrderActions>;
function Probe() {
  actions = useOrderActions(ORDER);
  return null;
}

async function mountActions(start: OrderSnapshot) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(posKeys.order(ORDER), start);
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Probe />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return qc;
}

const shown = (qc: QueryClient) => (qc.getQueryData<OrderSnapshot>(posKeys.order(ORDER))?.lines ?? []).filter((l) => l.status !== "voided").map((l) => [l.id, l.quantity]);
const adds = (calls: Call[]) => calls.filter((c) => c.path.endsWith("/lines"));

beforeEach(() => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {} });
});

test("the same item again shows on its line at once, lands there once, and Undo lowers that line by the tap", async () => {
  const qc = await mountActions(snap(1, [line(LINE, 1)]));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls = stubRegister(async (c) => {
    if (c.path.endsWith("/lines")) {
      await gate;
      const tap = (c.body.lines as { line_id: string }[])[0]!.line_id;
      return { status: 200, body: { data: snap(2, [line(LINE, 2)]), events: [], warnings: [], merged: { [tap]: LINE } } };
    }
    return { status: 200, body: { data: snap(3, [line(LINE, 1)]), events: [], warnings: [] } };
  });
  const added = actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway" });
  await settle(5);
  assert.deepEqual(shown(qc), [[LINE, 2]], "the tap raises the line on screen at once, with no line of its own");
  release();
  await added;
  assert.deepEqual(shown(qc), [[LINE, 2]], "the register's answer is not counted on top of the tap");
  assert.equal(adds(calls)[0]!.body.merge, true, "the POS asks the register to merge");
  await useUiStore.getState().undo!.undo();
  await settle();
  const undo = calls.find((c) => c.path.endsWith("/void"))!;
  assert.equal(undo.path, `/v1/orders/${ORDER}/lines/${LINE}/void`, "Undo goes to the line the tap joined");
  assert.equal(undo.body.quantity, 1, "and takes off only what the tap added");
});

test("fast taps of one item make one line on screen that counts every tap, and the register's lines replace it without doubling", async () => {
  const qc = await mountActions(snap(1, []));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let first: string | null = null;
  let total = 0;
  const calls = stubRegister(async (c) => {
    await gate;
    const lines = c.body.lines as { line_id: string; quantity: number }[];
    first ??= lines[0]!.line_id;
    total += lines.reduce((n, l) => n + l.quantity, 0);
    const merged = Object.fromEntries(lines.filter((l) => l.line_id !== first).map((l) => [l.line_id, first!]));
    return { status: 200, body: { data: snap(1 + adds(calls).length, [line(first, total)]), events: [], warnings: [], merged } };
  });
  const taps = Array.from({ length: 6 }, () => actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway" }));
  await settle(5);
  assert.equal(shown(qc).length, 1, "one line, not one per tap");
  assert.equal(shown(qc)[0]![1], 6);
  release();
  await Promise.all(taps);
  await settle(5);
  assert.deepEqual(shown(qc), [[first, 6]]);
  assert.equal(adds(calls).length < 6, true, "taps that waited went together");
});

test("a different note, choice or a sent line is not the same item: the tap shows as a line of its own", async () => {
  const sent = line(LINE, 1, { status: "fired" } as Partial<SnapshotLine>);
  const noted = line("00000000-0000-4000-8000-0000000000f2", 1, { notes: "Less sweet" });
  const qc = await mountActions(snap(1, [sent, noted]));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  stubRegister(async () => {
    await gate;
    return { status: 200, body: { data: snap(2, [sent, noted]), events: [], warnings: [] } };
  });
  const taps = [actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway" }), actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway", modifiers: [{ group_id: "g", product_id: "m", name: "Oat milk", price: 0 }] })];
  await settle(5);
  const lines = shown(qc);
  assert.equal(lines.length, 4, "the plain tap and the tap with a choice are lines of their own");
  assert.deepEqual(lines.slice(0, 2), [
    [LINE, 1],
    [noted.id, 1],
  ]);
  release();
  await Promise.all(taps);
});

test("a refused tap takes its raise off the line again", async () => {
  const qc = await mountActions(snap(1, [line(LINE, 2)]));
  stubRegister(() => ({ status: 422, body: { code: "unavailable", message: "Kopi: only 0 left today" } }));
  const res = await actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway" });
  assert.equal(res, null);
  assert.deepEqual(shown(qc), [[LINE, 2]]);
  assert.equal(useUiStore.getState().undo, null);
});

/** One tap on `start` while the register holds its answer; `end` lets it refuse, so the tap leaves the screen again. */
async function heldTap(start: OrderSnapshot, modifiers?: { group_id: string; product_id: string; name: string; price: number }[]) {
  const qc = await mountActions(start);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  stubRegister(async () => {
    await gate;
    return { status: 422, body: { code: "unavailable", message: "Kopi: only 0 left today" } };
  });
  const tap = actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway", modifiers });
  await settle(5);
  const lines = shown(qc);
  release();
  await tap;
  return lines;
}

test("a tap is not guessed onto a line another person added, a line named by a comp on chosen lines, a line of a split order, or choices at another price", async () => {
  const theirs = line("00000000-0000-4000-8000-0000000000f3", 1, { added_by: "Sam" });
  const comped = line("00000000-0000-4000-8000-0000000000f4", 1);
  const start = { ...snap(1, [theirs, comped]), manual_applications: [{ id: "a1", rule_key: "seed:comp", entered_value: null, line_ids: [comped.id], applied_by: "Mia", reason: null }] } as OrderSnapshot;
  const a = await heldTap(start);
  assert.deepEqual(a.slice(0, 2), [
    [theirs.id, 1],
    [comped.id, 1],
  ]);
  assert.equal(a.length, 3, "the tap shows as a line of its own");

  const b = await heldTap({ ...snap(1, [line(LINE, 1)]), checks: [{ id: "c1" }, { id: "c2" }] } as unknown as OrderSnapshot);
  assert.deepEqual(b[0], [LINE, 1], "a line of a split order is not raised");
  assert.equal(b.length, 2);

  const oat = { group_id: "g", product_id: "m", name: "Oat milk", quantity: 1, price: 50, modifier_id: "g:m" };
  const c = await heldTap(snap(1, [line(LINE, 1, { modifiers: [oat] })]), [{ group_id: "g", product_id: "m", name: "Oat milk", price: 80 }]);
  assert.deepEqual(c[0], [LINE, 1], "the same choice at another price is not raised");
  assert.equal(c.length, 2);

  const d = await heldTap(snap(1, [line(LINE, 1, { modifiers: [oat] })]), [{ group_id: "g", product_id: "m", name: "Oat milk", price: 50 }]);
  assert.deepEqual(d, [[LINE, 2]], "the same choice at the same price is");
});

test("a snapshot that already counts a sent tap's raise, arriving before the tap's reply, is not raised again", async () => {
  const qc = await mountActions(snap(1, [line(LINE, 1)]));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  stubRegister(async (c) => {
    await gate;
    const tap = (c.body.lines as { line_id: string }[])[0]!.line_id;
    return { status: 200, body: { data: snap(2, [line(LINE, 2)]), events: [], warnings: [], merged: { [tap]: LINE } } };
  });
  const added = actions.addLine({ product: kopi, quantity: 1, orderType: "takeaway" });
  await settle(5);
  assert.deepEqual(shown(qc), [[LINE, 2]]);
  // The register's event stream (or a refetch) brings the order with the tap counted before the add's own reply.
  applySnapshot(qc, snap(2, [line(LINE, 2)]));
  assert.deepEqual(shown(qc), [[LINE, 2]], "the tap is counted once");
  release();
  await added;
  assert.deepEqual(shown(qc), [[LINE, 2]]);
});
