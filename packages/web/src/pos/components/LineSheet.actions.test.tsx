import { button, mount, press } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, OrderSnapshot, SnapshotLine } from "../api/types";
import { LineSheet } from "./LineSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/** The line sheet's footer: Remove on an unsent line (one tap, no reason), Void on a sent one (a reason), Fire on a held one. */

const menu = { products: { otah: { id: "otah", name: "Otah", modifier_groups: [] } }, modifier_groups: {}, courses: [] } as unknown as CompiledMenu;
const line = (over: Partial<SnapshotLine> = {}): SnapshotLine => ({ id: "line-1", product_id: "otah", name: "Otah", quantity: 1, modifiers: [], notes: null, seat_no: null, status: "pending", fire_round: null, fired_at: null, amounts: { base: 900, discount: 0, net: 900, fee: 0, tax: 0, total: 900 }, taxes: [], ...over }) as unknown as SnapshotLine;
const order = (l: SnapshotLine): OrderSnapshot => ({ id: "order-1", order_no: "A-001", version: 3, order_type: "takeaway", status: "open", pax: null, lines: [l], courses: [], totals: { tax_mode: "inclusive", taxes: [] } }) as unknown as OrderSnapshot;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;

async function open(l: SnapshotLine) {
  const calls: unknown[][] = [];
  let closed = false;
  const actions = {
    role: "manager",
    patchLine: async (...args: unknown[]) => (calls.push(["patchLine", ...args]), order(l)),
    removeLine: async (...args: unknown[]) => (calls.push(["removeLine", ...args]), order(l)),
    fireHeld: async (...args: unknown[]) => (calls.push(["fireHeld", ...args]), order(l)),
  } as never;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <LineSheet order={order(l)} line={l} onClose={() => (closed = true)} actions={actions} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return { calls, closed: () => closed };
}

beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
});

test("Remove item on a line not sent removes it in one tap, with no reason", async () => {
  const s = await open(line());
  await press(button("Remove item"));
  assert.deepEqual(s.calls, [["removeLine", line(), undefined, undefined]]);
  assert.equal(s.closed(), true);
  assert.equal(document.body.textContent?.includes("Reason for"), false);
});

test("Void item on a sent line still asks for a reason first", async () => {
  const s = await open(line({ status: "fired", fire_round: 1, fired_at: "2026-11-30T19:00:00.000Z" }));
  await press(button("Void item"));
  assert.deepEqual(s.calls, []);
  assert.ok(document.body.textContent?.includes("Reason for voiding it"));
});

test("a held line offers Fire, which sends that line to the kitchen", async () => {
  const s = await open(line({ status: "held" }));
  assert.throws(() => button("Release"));
  await press(button("Send now"));
  assert.equal(s.calls.length, 1);
  const [name, waiting, only] = s.calls[0]!;
  assert.equal(name, "fireHeld");
  assert.equal((waiting as Set<string>).size, 0);
  assert.deepEqual(only, { id: "line-1", name: "Otah" });
});

test("a pending line offers Hold for later", async () => {
  const s = await open(line());
  await press(button("Hold for later"));
  assert.deepEqual(s.calls, [["patchLine", "line-1", { hold: true }, "Held Otah"]]);
});
