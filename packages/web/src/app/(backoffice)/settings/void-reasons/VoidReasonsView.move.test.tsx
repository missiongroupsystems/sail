import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { VoidReason } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { VoidReasonsView } from "./VoidReasonsView";

/** A void reason's place is changed by Move up and Move down, not a typed number; the stored numbers keep their meaning. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const reason = (id: string, name: string, sort: number) => ({ id, name, sort, for_refunds: false, archived: false }) as unknown as VoidReason;

async function open() {
  let stored = [reason("r-wrong", "Wrong item", 10), reason("r-mind", "Guest changed mind", 20), reason("r-kitchen", "Kitchen error", 30)];
  const sent = stubRegister((method, path, body) => {
    if (method === "GET" && path.startsWith("/v1/void-reasons")) return { data: stored };
    const m = /^\/v1\/void-reasons\/([^/?]+)$/.exec(path);
    if (method === "PATCH" && m) {
      stored = stored.map((r) => (r.id === m[1] ? { ...r, ...(body as object) } : r));
      return { data: stored.find((r) => r.id === m[1]) };
    }
    if (method === "POST" && path === "/v1/void-reasons") return { data: { ...reason("r-new", "New", 0), ...(body as object) } };
    return undefined;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <VoidReasonsView initialReasons={stored} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent, stored: () => stored };
}

const names = () => [...document.querySelectorAll('[role="rowheader"]')].map((c) => c.textContent?.trim());

test("Move down swaps two stored numbers, and the list shows the new order read back", async () => {
  const { view, sent, stored } = await open();
  assert.deepEqual(names(), ["Wrong item", "Guest changed mind", "Kitchen error"]);
  await press(button("Move Wrong item down"));
  await settle(50);
  assert.deepEqual(
    sent.filter((s) => s.method === "PATCH").map((s) => [s.path, s.body]),
    [
      ["/v1/void-reasons/r-mind", { sort: 10 }],
      ["/v1/void-reasons/r-wrong", { sort: 20 }],
    ],
    "the strict numbers are kept: the two rows swap",
  );
  assert.deepEqual(names(), ["Guest changed mind", "Wrong item", "Kitchen error"]);
  assert.deepEqual(stored().map((r) => [r.id, r.sort]), [["r-wrong", 20], ["r-mind", 10], ["r-kitchen", 30]]);
  assert.equal(document.querySelector('[role="dialog"]'), null, "a move does not open the sheet");
  await view.unmount();
});

test("the sheet has no Order field; a new reason goes last", async () => {
  const { view, sent } = await open();
  await press(button("Add void reason"));
  await settle(50);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.ok(![...dialog.querySelectorAll("label")].some((l) => l.textContent?.trim() === "Order"));
  const input = dialog.querySelector<HTMLInputElement>("input")!;
  const { act } = await import("react");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Spilled");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(button("Add void reason", dialog));
  await settle(50);
  const post = sent.find((s) => s.method === "POST")!;
  assert.deepEqual(post.body, { name: "Spilled", for_refunds: false, sort: 31 });
  await view.unmount();
});
