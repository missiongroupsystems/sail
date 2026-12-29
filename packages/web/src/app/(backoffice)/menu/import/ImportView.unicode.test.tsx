import { button, mount, press, settle, stubRegister } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ImportView } from "./ImportView";

/** The import page before a file is chosen, a file that is not UTF-8, what blocks a mapping, and renames in a report. */

const settings = { tax_mode: "exclusive", tax_rounding: "per_line", cash_rounding_increment: 5, cash_denominations: [1000, 500], cash_variance_threshold: 500, tips_enabled: false, business_day_cutoff: "04:00", timezone: "UTC", currency: "SGD", currency_exponent: 2, locale: "en-GB", business_registration_label: "UEN", tax_registration_label: "GST Reg No", receipt_footer: null, course_names: [] };

const report = { entities: { products: { creates: 1, updates: 2, unchanged: 0, rejected: [] } }, warnings: [], renamed_products: [{ row: 2, old_name: "Iced lemon tea", new_name: "Beef noodle 牛肉麵" }] };
const job = { id: "11111111-1111-4111-8111-111111111111", status: "dry_run_complete", dry_run: true, mapping: { files: [] }, file_names: ["products.csv"], report, error: null as string | null, error_code: null as string | null, created_by: null, created_at: "2026-01-01T00:00:00Z", finished_at: "2026-01-01T00:00:01Z" };

/** `dryRuns`: the jobs successive dry runs queue, in turn (the last one again after that); `more`: other answers. */
async function open(dryRuns: (typeof job)[] = [job], more: (method: string, path: string) => unknown = () => undefined) {
  let queued = 0;
  const sent = stubRegister((method, path) => {
    const other = more(method, path);
    if (other !== undefined) return other;
    if (path === "/v1/merchant") return { data: { id: "m-1", name: "Sample Group", settings } };
    if (method === "GET" && path === "/v1/imports") return { data: [], next_cursor: null };
    if (method === "POST" && path === "/v1/imports") return { data: { ...dryRuns[Math.min(queued++, dryRuns.length - 1)]!, report: null, status: "queued" }, events: [], warnings: [] };
    const found = dryRuns.find((j) => path === `/v1/imports/${j.id}`);
    if (found) return { data: found };
    return undefined;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { id: "m-1", settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings as never)}>
          <ImportView initialJobs={[]} />
        </LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  const drop = async (name: string, bytes: BlobPart) => {
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([bytes], name, { type: "text/csv" })] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(50);
  };
  return { view, drop, sent };
}

/** Wait until `ready` holds (each request answers after a few turns of the event loop), at most two seconds. */
async function until(ready: () => boolean) {
  for (let waited = 0; !ready() && waited < 2000; waited += 10) await settle(10);
}
const mappedTo = (field: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Column for ${field}"]`)?.textContent?.trim() ?? null;
const dryRunButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Check "))!;

test("before a file is chosen, each entity's required columns and a template to download", async () => {
  const f = await open();
  const products = [...document.querySelectorAll("dt")].find((d) => d.textContent === "Products")!;
  assert.equal(products.nextElementSibling!.textContent, "Name, Price");
  const customers = [...document.querySelectorAll("dt")].find((d) => d.textContent === "Customers")!;
  assert.equal(customers.nextElementSibling!.textContent, "Name, Mobile or old system ID");
  const link = document.querySelector<HTMLAnchorElement>('a[aria-label="Download products template"]')!;
  assert.equal(link.getAttribute("download"), "products.csv");
  const csv = decodeURIComponent(link.getAttribute("href")!.replace(/^data:text\/csv;charset=utf-8,/, ""));
  assert.ok(csv.startsWith("\uFEFFname,price,sku,legacy_id,sail_id,"), csv);
  // Once a file is chosen the list steps aside.
  await f.drop("products.csv", "name,price\nLaksa,16.00\n");
  assert.equal(document.querySelector('a[aria-label="Download products template"]'), null);
  await f.view.unmount();
});

test("a file that is not UTF-8 is refused with one message, never read with replacement characters", async () => {
  const f = await open();
  // "Crème,9.00" saved as Windows-1252.
  await f.drop("products.csv", new Uint8Array([...new TextEncoder().encode("name,price\nCr"), 0xe8, ...new TextEncoder().encode("me,9.00\n")]));
  assert.match(document.body.textContent!, /products\.csv is not UTF-8\. Save as CSV UTF-8 and choose again\./);
  assert.equal(mappedTo("Name"), null, "the file is not added");
  assert.equal(dryRunButton(), undefined);
  // A UTF-8 file with accented and Chinese names reads as written.
  await f.drop("products.csv", "\uFEFFNámé,Price\nCrème brûlée,9.00\n牛肉麵,12.00\n");
  assert.doesNotMatch(document.body.textContent!, /not UTF-8/);
  assert.equal(mappedTo("Name"), "Námé");
  assert.match(document.body.textContent!, /2 rows · 2 columns/);
  await f.view.unmount();
});

test("a products file mapping only name and price can run; a customers file without a mobile or an old system ID cannot", async () => {
  const f = await open();
  await f.drop("products.csv", "name,price\nLaksa,16.00\n");
  assert.equal(dryRunButton().disabled, false);
  await f.drop("customers.csv", "name,email\nAh Meng,a@example.com\n");
  assert.match(document.body.textContent!, /customers\.csv: map "Mobile" or "Old system ID"\./);
  assert.equal(dryRunButton().disabled, true);
  await f.view.unmount();
});

test("a dry run that would rename products lists them and asks for one tick before Apply", async () => {
  const f = await open();
  await f.drop("products.csv", "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\n");
  await press(dryRunButton());
  await settle(50);
  const list = document.querySelector('ul[aria-label="Renamed products"]')!;
  assert.match(list.textContent!, /Row 2.*Iced lemon tea.*Beef noodle 牛肉麵/);
  const apply = button("Import 3 changes");
  assert.equal(apply.disabled, true);
  await press(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  assert.equal(button("Import 3 changes").disabled, false);
  await press(button("Import 3 changes"));
  const applied = f.sent.find((s) => s.method === "POST" && s.path === `/v1/imports/${job.id}/apply`);
  assert.deepEqual(applied?.body, { confirm_renames: true }, "the tick goes to the server, which refuses renames without it");
  await f.view.unmount();
});

test("an import the server refuses over renames says so in the page's words and offers the check again", async () => {
  // Its own id: an identical apply of the test above, sent within a second, would share that one's answer (lib/api.ts).
  const twoFiles = { ...job, id: "55555555-5555-4555-8555-555555555555", file_names: ["a.csv", "b.csv"], report: { ...report, renamed_products: [{ file: "a.csv", row: 2, old_name: "Iced lemon tea", new_name: "Teh" }, { file: "b.csv", row: 2, old_name: "Kopi", new_name: "Kopi O" }] } };
  const refused = { ...twoFiles, id: "33333333-3333-4333-8333-333333333333", status: "failed", dry_run: false, report: { ...twoFiles.report, entities: { products: { creates: 0, updates: 0, unchanged: 0, rejected: [] } } }, refused_renames: [{ file: "b.csv", row: 3, old_name: "Kopi O", new_name: "Kopi" }, { file: "a.csv", row: 2, old_name: "Teh", new_name: "Beef noodle 牛肉麵" }], error: 'Nothing was applied: the import would rename a product the dry run did not list, so a product changed since the dry run (b.csv row 3: "Kopi O" → "Kopi"; a.csv row 2: "Teh" → "Beef noodle 牛肉麵"). Run a dry run again, check the renames, tick to confirm them and apply.', error_code: "renames_not_confirmed" };
  const f = await open([twoFiles, { ...twoFiles, id: "44444444-4444-4444-8444-444444444444" }], (method, path) => {
    if (method === "POST" && path === `/v1/imports/${twoFiles.id}/apply`) return { data: { ...refused, status: "queued", report: null, error: null }, events: [], warnings: [] };
    if (path === `/v1/imports/${refused.id}`) return { data: refused };
    return undefined;
  });
  await f.drop("products.csv", "sku,name,price\n0001,Teh,4.00\n");
  await press(dryRunButton());
  await settle(50);
  // Two products files: each rename says which file its row is in.
  const rows = [...document.querySelectorAll('ul[aria-label="Renamed products"] li')].map((li) => li.textContent);
  assert.deepEqual(rows, ["a.csv · Row 2Iced lemon tea→Teh", "b.csv · Row 2Kopi→Kopi O"]);
  await press(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await press(button("Import 3 changes"));
  const refusal = () => [...document.querySelectorAll('[role="alert"]')].find((a) => a.textContent!.includes("Nothing was imported"));
  await until(() => !!refusal());
  const alert = refusal()!;
  assert.ok(alert, "the refusal is shown");
  assert.match(alert.textContent!, /^Nothing was imported\. The products this would rename have changed since you checked\.$/);
  const refusedRows = [...document.querySelectorAll('ul[aria-label="Would rename"] li')].map((li) => li.textContent);
  assert.deepEqual(refusedRows, ["b.csv · Row 3Kopi O→Kopi", "a.csv · Row 2Teh→Beef noodle 牛肉麵"], "the server's renames are listed, a non-Latin name intact");
  assert.doesNotMatch(document.body.textContent!, /dry run|apply/i, "the server's words for the steps are not shown");
  assert.doesNotMatch(document.body.textContent!, /Fix the export or the mapping/);
  const posts = () => f.sent.filter((s) => s.method === "POST" && s.path === "/v1/imports").length;
  const before = posts();
  // Over a second after the first dry run, as a person reads the message (the client shares the answer of an identical
  // request within a second, lib/api.ts).
  await settle(1100);
  // The dry run is held until the button has been pressed twice: the second press finds it disabled.
  const real = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && String(input instanceof Request ? input.url : input).endsWith("/v1/imports")) await held;
    return real(input, init);
  }) as typeof fetch;
  await press(button("Check again"));
  assert.equal(button("Check again").disabled, true, "disabled while the dry run is queued");
  await press(button("Check again"));
  release();
  globalThis.fetch = real;
  await until(() => posts() > before && !refusal() && document.body.textContent!.includes("Import 3 changes"));
  assert.equal(posts(), before + 1, "a new dry run of the same files is queued");
  assert.equal(refusal(), undefined, "its report takes the refusal's place");
  assert.ok(button("Import 3 changes"));
  await f.view.unmount();
});

test("a refusal is told by its code: the same words without it offer no dry run again", async () => {
  const failed = { ...job, id: "66666666-6666-4666-8666-666666666666", status: "failed", dry_run: false, error: "Nothing was applied: the import would rename a product and the renames were not confirmed (products.csv row 2: \"Iced lemon tea\" → \"Beef noodle 牛肉麵\"). Run a dry run, check the renames, tick to confirm them and apply." };
  const f = await open([failed]);
  await f.drop("products.csv", "sku,name,price\n0001,Beef noodle 牛肉麵,12.00\n");
  await press(dryRunButton());
  await until(() => /Nothing was applied/.test(document.body.textContent!));
  assert.match(document.body.textContent!, /Fix the export or the mapping/);
  assert.equal([...document.querySelectorAll("button")].find((b) => b.textContent === "Check again"), undefined);
  await f.view.unmount();
});

test("renames from a report with no file names, on the same row of two files, are each listed once", async () => {
  const twoRows = { ...job, id: "77777777-7777-4777-8777-777777777777", report: { ...report, renamed_products: [{ row: 2, old_name: "Iced lemon tea", new_name: "Teh" }, { row: 2, old_name: "Kopi", new_name: "Kopi O" }] } };
  const errors: string[] = [];
  const logged = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  try {
    const f = await open([twoRows]);
    await f.drop("products.csv", "sku,name,price\n0001,Teh,4.10\n");
    await press(dryRunButton());
    await until(() => !!document.querySelector('ul[aria-label="Renamed products"]'));
    const rows = [...document.querySelectorAll('ul[aria-label="Renamed products"] li')].map((li) => li.textContent);
    assert.deepEqual(rows, ["Row 2Iced lemon tea→Teh", "Row 2Kopi→Kopi O"]);
    await f.view.unmount();
  } finally {
    console.error = logged;
  }
  assert.deepEqual(errors.filter((e) => /same key/.test(e)), []);
});

test("the rename tick is cleared for a new dry run", async () => {
  const second = { ...job, id: "22222222-2222-4222-8222-222222222222" };
  const f = await open([job, second]);
  await f.drop("products.csv", "sku,name,price\n0001,Beef noodle 牛肉麵,12.50\n");
  await press(dryRunButton());
  await settle(50);
  await press(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  assert.equal(button("Import 3 changes").disabled, false);
  // The file is changed and run again.
  await f.drop("products.csv", "sku,name,price\n0001,Beef noodle 牛肉麵,13.00\n");
  await press(dryRunButton());
  await settle(50);
  assert.ok(f.sent.some((s) => s.method === "GET" && s.path === `/v1/imports/${second.id}`), "the second dry run's report is shown");
  assert.equal(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, false);
  assert.equal(button("Import 3 changes").disabled, true);
  await f.view.unmount();
});

test("a refused file drops an earlier file of the same name, so the old copy cannot run", async () => {
  const f = await open();
  await f.drop("products.csv", "name,price\nLaksa,16.00\n");
  assert.equal(mappedTo("Name"), "name");
  assert.equal(dryRunButton().disabled, false);
  // The same name chosen again, now saved as Windows-1252.
  await f.drop("products.csv", new Uint8Array([...new TextEncoder().encode("name,price\nCr"), 0xe8, ...new TextEncoder().encode("me,9.00\n")]));
  assert.match(document.body.textContent!, /products\.csv is not UTF-8\./);
  assert.equal(mappedTo("Name"), null, "the earlier products.csv is gone");
  assert.equal(dryRunButton(), undefined);
  await f.view.unmount();
});
