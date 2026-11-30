import { choose, mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ImportView } from "./ImportView";

/** The importer's column mapping when the merchant's course names arrive after a file was dropped. */

const settings = (course_names: string[]) => ({ tax_mode: "exclusive", tax_rounding: "per_line", cash_rounding_increment: 5, cash_denominations: [1000, 500], cash_variance_threshold: 500, tips_enabled: false, business_day_cutoff: "04:00", timezone: "UTC", currency: "SGD", currency_exponent: 2, locale: "en-GB", business_registration_label: "UEN", tax_registration_label: "GST Reg No", receipt_footer: null, course_names });

async function open() {
  let release: () => void = () => {};
  const merchantAnswered = new Promise<void>((r) => (release = r));
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    if (path === "/v1/merchant") {
      // The settings query is slow: the file is dropped before it resolves.
      await merchantAnswered;
      return json({ data: { id: "m-1", name: "Sample Group", settings: settings(["Starters", "Mains"]) } });
    }
    if (path === "/v1/imports") return json({ data: [] });
    return new Response(JSON.stringify({ code: "not_found", message: `Not stubbed: ${path}` }), { status: 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { id: "m-1", settings: settings([]) }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings([]) as never)}>
          <ImportView initialJobs={[]} />
        </LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  const drop = async (name: string, text: string) => {
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([text], name, { type: "text/csv" })] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(50);
  };
  return { view, drop, merchantAnswered: async () => { release(); await settle(50); } };
}

/** The column a field is mapped to, as its picker shows it; null when the field is not offered. */
const mappedTo = (field: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Column for ${field}"]`)?.textContent?.trim() ?? null;

test("a file dropped before the course names arrive gets its course column mapped when they do", async () => {
  const f = await open();
  await f.drop("products.csv", "name,price,course\nSatay,1200,Starters\n");
  assert.equal(mappedTo("name"), "name", "the file is mapped");
  assert.equal(mappedTo("course"), null, "courses not known yet: no course field");
  // A mapping the merchant changed meanwhile stays as they left it.
  await choose(document.querySelector<HTMLButtonElement>('button[aria-label="Column for price"]')!, "Not mapped");
  assert.equal(mappedTo("price"), "Not mapped");
  await f.merchantAnswered();
  assert.equal(mappedTo("course"), "course");
  assert.equal(mappedTo("price"), "Not mapped", "the re-run maps only the course column it could not offer before");
  assert.equal(mappedTo("name"), "name");
  await f.view.unmount();
});
