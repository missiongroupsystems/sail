import { mount, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSessionStore } from "../state/session";
import { useMerchant } from "./queries";
import { onMerchantEvent } from "./useOutletStream";

/**
 * The kitchen's late minutes reach the POS as soon as they are saved: a settings save sends each outlet
 * `merchant.settings_updated`, and the station reads the merchant's settings again (they are otherwise kept ten
 * minutes), so the order screen and the Floor judge Late on the new value.
 */

let late = 15;
let reads = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(input, init);
  if (new URL(req.url).pathname.endsWith("/merchant")) reads++;
  return new Response(JSON.stringify({ data: { id: "m", name: "M", settings: { kitchen_late_minutes: late } } }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

let shown: number | undefined;
function Probe() {
  shown = useMerchant().data?.settings.kitchen_late_minutes;
  return null;
}

test("merchant.settings_updated on the outlet's stream reads the settings again: a new late minutes shows at once", async () => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <Probe />
    </QueryClientProvider>,
  );
  await settle(20);
  assert.equal(shown, 15);
  late = 25;
  onMerchantEvent(qc, { type: "merchant.settings_updated", aggregate: { kind: "merchant", id: "m", version: 0 } } as never);
  await settle(20);
  assert.equal(shown, 25);
  assert.equal(reads, 2);
  // Another merchant event (new course names) leaves the settings alone.
  onMerchantEvent(qc, { type: "menu.updated", aggregate: { kind: "merchant", id: "m", version: 0 } } as never);
  await settle(20);
  assert.equal(reads, 2);
});
