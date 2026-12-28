import { button, mount, press, settle, stubRegister, type } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Printer } from "@/components/backoffice/register";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { PrinterSheet } from "./PrinterSheet";

/**
 * The printer sheet keeps the port and the status check in a closed Advanced. A save with a bad port opens it, so the
 * error shows, instead of a Save that seems to do nothing; the focus on Port is checked in a real browser, in
 * printing-reports-changes.spec.ts. "What prints here" says once that no box ticked means all (order types and
 * Ordered on); the tags field's placeholder says what its blank takes, all items or, on the default kitchen printer, only
 * the leftovers. No caption says blank means everything.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const printer = (over: Partial<Printer> = {}) =>
  ({ id: "p-1", outlet_id: "o-1", name: "Pass", ip: "192.168.1.50", port: 9100, paper_width: "80mm", role: "kitchen", station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], copies: 1, backup_printer_id: null, is_default_kitchen: false, supports_status: true, code_page_cjk: false, cut: true, beep: false, archived: false, ...over }) as unknown as Printer;

async function open(p: Printer) {
  const sent = stubRegister((method) => (method === "GET" ? { data: [] } : { data: p, warnings: [] }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <PrinterSheet state={{ mode: "edit", printer: p }} outletId="o-1" printers={[p]} stations={[]} canEdit onClose={() => {}} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent };
}

const advanced = () => [...document.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent?.trim() === "Advanced")!;

test("a save with a bad port opens Advanced and shows the error there; nothing is sent", async () => {
  const { view, sent } = await open(printer());
  assert.equal(advanced().open, false, "closed to start with");
  await type("Port", "70000");
  await press(button("Save changes"));
  await settle(50);
  assert.equal(advanced().open, true, "the error opens it");
  assert.match(advanced().textContent!, /Ports run from 1 to 65535/);
  assert.equal(sent.filter((s) => s.method !== "GET").length, 0, "nothing is saved");
  await view.unmount();
});

test("Advanced stays closed on a save with nothing wrong in it", async () => {
  const { view, sent } = await open(printer());
  await type("Port", "9101");
  await press(button("Save changes"));
  await settle(50);
  assert.equal(advanced().open, false);
  assert.ok(sent.some((s) => s.method === "PATCH" && (s.body as { port?: number }).port === 9101), "the save goes through");
  await view.unmount();
});

test("What prints here: one caption for the boxes; the tags field's placeholder says what blank takes", async () => {
  const one = await open(printer());
  assert.match(document.body.textContent!, /No box ticked means all\./);
  assert.ok(document.querySelector('[placeholder="All items"]'));
  assert.doesNotMatch(document.body.textContent!, /Blank means everything/);
  await one.view.unmount();
  const two = await open(printer({ is_default_kitchen: true }));
  assert.match(document.body.textContent!, /No box ticked means all\./, "order types and Ordered on still mean all when none is ticked");
  assert.doesNotMatch(document.body.textContent!, /Blank means everything/, "no caption beside the default printer's tags says blank takes everything");
  assert.ok(document.querySelector('[placeholder="Items no other printer takes"]'), "the field's placeholder says what blank takes");
  await two.view.unmount();
});
