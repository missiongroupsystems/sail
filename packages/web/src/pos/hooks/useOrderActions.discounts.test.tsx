import { settle, mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CheckSnapshot, OrderSnapshot } from "../api/types";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { posKeys } from "./queries";
import { useOrderActions } from "./useOrderActions";

/**
 * Removing a manual discount whose rule allows no override, signed in below the rule's role: no PIN sheet the register
 * would then refuse, nothing sent, and the same quiet reason applying it gives.
 */

const ORDER = "00000000-0000-4000-8000-0000000000e1";
const APPLICATION = "00000000-0000-4000-8000-0000000000e2";
const snap = (version: number): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", version, order_type: "dine_in", status: "open", lines: [], courses: [] }) as unknown as OrderSnapshot;

let actions!: ReturnType<typeof useOrderActions>;
function Probe() {
  actions = useOrderActions(ORDER);
  return null;
}

let sent: string[] = [];
beforeEach(async () => {
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    sent.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ data: snap(2), warnings: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Sam", role: "server" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {}, override: null });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(posKeys.order(ORDER), snap(1));
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Probe />
      </LocaleProvider>
    </QueryClientProvider>,
  );
});

const managerOnly = { name: "Manager only", min_role: "manager" as const, override_allowed: false };

test("removing a rule no override can stand in for: no PIN sheet, nothing sent, and who must be signed in", async () => {
  const res = actions.removeDiscount(APPLICATION, managerOnly);
  await settle(10);
  assert.equal(useUiStore.getState().override, null, "no approval sheet");
  assert.equal(await res, null);
  assert.deepEqual(sent, []);
  const n = useUiStore.getState().notices;
  assert.deepEqual(n.map((x) => ({ text: x.text, remedy: x.remedy })), [{ text: "Manager only needs a Manager or above signed in", remedy: "Switch user to remove it." }]);
});

test("removing a rule an override can stand in for still asks for the approval", async () => {
  void actions.removeDiscount(APPLICATION, { ...managerOnly, override_allowed: true });
  await settle(10);
  assert.equal(useUiStore.getState().override?.title, "Remove Manager only");
  useUiStore.getState().settleOverride(null);
});

test("a Server's payment asks for the role the method needs: a Cashier, or a Manager where the method needs approval", async () => {
  const check = { id: "c1", label: "Bill 1", balance: 1000 } as unknown as CheckSnapshot;
  const input = { payment_id: "00000000-0000-4000-8000-0000000000e3", tender_type_id: "t1", amount: 1000 };
  for (const [requires_approval, role] of [[false, "cashier"], [true, "manager"]] as const) {
    void actions.pay(check, input, { name: "House account", is_cash: false, requires_approval });
    await settle(10);
    assert.equal(useUiStore.getState().override?.minRole, role);
    useUiStore.getState().settleOverride(null);
    await settle(10);
  }
  assert.deepEqual(sent, []);
});
