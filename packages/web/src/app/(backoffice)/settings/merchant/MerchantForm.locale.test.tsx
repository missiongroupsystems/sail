import { button, mount, press, settle, type } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Merchant } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { MerchantForm } from "./MerchantForm";

/** The Merchant settings form against a stubbed register: which language it lets through. */

const merchant = (course_names: string[], locale = "en-GB"): Merchant =>
  ({
    id: "m-1",
    name: "Sample Group",
    settings: { tax_mode: "exclusive", tax_rounding: "per_line", cash_rounding_increment: 5, cash_denominations: [1000, 500], cash_variance_threshold: 500, tips_enabled: false, business_day_cutoff: "04:00", timezone: "UTC", currency: "SGD", currency_exponent: 2, locale, business_registration_label: "UEN", tax_registration_label: "GST Reg No", receipt_footer: null, course_names },
  }) as unknown as Merchant;

type Answer = { status: number; body: unknown };
async function open(start: Merchant, answer: (body: Record<string, unknown>) => Answer) {
  const sent: Record<string, unknown>[] = [];
  let current = start;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (request.method === "PATCH") {
      const body = JSON.parse(await request.text()) as Record<string, unknown>;
      sent.push(body);
      const a = answer(body);
      if (a.status === 200) current = a.body as Merchant;
      return json(a.status, a.status === 200 ? { data: a.body } : a.body);
    }
    return json(200, { data: current });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: start, scope: {}, brands: [] } as unknown as Session;
  const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(start.settings)}>
            <MerchantForm initialMerchant={start} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(20);
  const save = async () => {
    await press(button("Save changes"));
    await settle(50);
  };
  return { view, sent, save };
}

const LABEL = "Language and number format";
const ok = (body: Record<string, unknown>): Answer => ({ status: 200, body: merchant([], (body.locale as string | undefined) ?? "en-GB") });

test("a language half typed is refused, not saved as another language's code", async () => {
  const f = await open(merchant([]), ok);
  await type(LABEL, "mal");
  await f.save();
  assert.equal(f.sent.length, 0, "not sent");
  assert.ok(document.body.textContent?.includes("Choose from the list"));
  await type(LABEL, "ms-MY");
  await f.save();
  assert.equal(f.sent[0]?.locale, "ms-MY");
  await f.view.unmount();
});

test("a stored language with no place stays, and does not block a save of something else", async () => {
  const f = await open(merchant([], "en"), ok);
  await type("Name", "Sample Group Two");
  await f.save();
  assert.equal(f.sent.length, 1, "sent");
  await f.view.unmount();
});
