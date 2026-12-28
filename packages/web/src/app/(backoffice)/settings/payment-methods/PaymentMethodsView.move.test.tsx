import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { TenderType } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { PaymentMethodsView } from "./PaymentMethodsView";

/** A payment method's place is changed by Move up and Move down, not a typed number; a move is stored by the register. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC", cash_rounding_increment: 0 };
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const tender = (id: string, name: string, sort: number) => ({ id, name, sort, archived: false, is_cash: false, opens_drawer: false, is_terminal: false, requires_approval: false, requires_reference: false }) as unknown as TenderType;

async function open(role = "admin") {
  // The register as it behaves: a place counted from 0 moves the method there and renumbers the live ones 0..n-1.
  let stored = [tender("t-cash", "Cash", 0), tender("t-card", "Card", 5), tender("t-voucher", "Voucher", 9)];
  const sent = stubRegister((method, path, body) => {
    if (method === "GET" && path.startsWith("/v1/tender-types")) return { data: stored };
    const m = /^\/v1\/tender-types\/([^/?]+)$/.exec(path);
    if (method === "PATCH" && m) {
      const place = (body as { sort?: number }).sort;
      if (place !== undefined) {
        const order = stored.slice().sort((a, b) => a.sort - b.sort);
        const moved = order.splice(order.findIndex((t) => t.id === m[1]), 1)[0]!;
        order.splice(place, 0, moved);
        stored = order.map((t, i) => ({ ...t, sort: i }));
      }
      return { data: stored.find((t) => t.id === m[1]) };
    }
    return undefined;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <PaymentMethodsView initialTenders={stored} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent };
}

const names = () => [...document.querySelectorAll('[role="rowheader"]')].map((c) => c.textContent?.trim());
const places = () => [...document.querySelectorAll('[role="row"]')].slice(1).map((r) => r.querySelector('[role="gridcell"], td')?.textContent?.trim());

test("Move up sends the new place once, the register stores it, and the list reads 1..n in the new order", async () => {
  const { view, sent } = await open();
  assert.deepEqual(names(), ["Cash", "Card", "Voucher"]);
  assert.equal(button("Move Cash up").disabled, true, "the first cannot go higher");
  assert.equal(button("Move Voucher down").disabled, true, "the last cannot go lower");
  await press(button("Move Voucher up"));
  await settle(50);
  const patches = sent.filter((s) => s.method === "PATCH");
  assert.deepEqual(patches.map((s) => [s.path, s.body]), [["/v1/tender-types/t-voucher", { sort: 1 }]]);
  assert.deepEqual(names(), ["Cash", "Voucher", "Card"], "read back from the register");
  assert.deepEqual(places(), ["1", "2", "3"]);
  assert.equal(document.querySelector('[role="dialog"]'), null, "a move does not open the sheet");
  await view.unmount();
});

test("the sheet has no Order field, and saving it sends no place", async () => {
  const { view, sent } = await open();
  const row = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.querySelector('[role="rowheader"]')?.textContent?.trim() === "Card")!;
  await press(row);
  await settle(50);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.ok(dialog, "the sheet opened");
  assert.ok(![...dialog.querySelectorAll("label")].some((l) => l.textContent?.trim() === "Order"));
  await press(button("Save changes", dialog));
  await settle(50);
  const patch = sent.find((s) => s.method === "PATCH")!;
  assert.equal("sort" in (patch.body as object), false);
  await view.unmount();
});

test("a role that cannot change payment methods sees no Move buttons", async () => {
  const { view } = await open("cashier");
  assert.equal([...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label")?.startsWith("Move ")), false);
  await view.unmount();
});
