import { button, mount, press, settle, stubRegister, type Sent } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Product } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ProductSheet } from "./ProductSheet";

/** The product sheet as the back office opens it, against a stubbed register, and what its save sends. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
// Each test saves its own product: the client shares one answer between identical saves a second apart.
let opened = 0;
const product = (default_course_no: number | null, id = `p-soup-${opened}`) =>
  ({ id, brand_id: null, kind: "product", name: "Soup", kitchen_name: null, sku: "S-1", description: null, price: 500, prices_by_order_type: {}, category_id: null, tags: [], has_deposit: false, tax_class_id: null, open_price: false, modifier_group_ids: [], default_course_no, legacy_id: null, archived: false, updated_at: "2026-11-01T00:00:00.000Z" }) as unknown as Product;

async function open(stored: number | null, names: string[], { namesLate = false } = {}) {
  opened += 1;
  let release = () => {};
  const late = new Promise<void>((r) => (release = r));
  const sent: Sent[] = stubRegister((method, path, body) => {
    if (path === "/v1/merchant") return { data: { settings: { ...settings, course_names: names } } };
    if (method === "PATCH" && path === `/v1/products/p-soup-${opened}`) return { data: { ...product(stored), ...(body as object) }, warnings: [] };
    if (method === "GET") return { data: [] };
    return undefined;
  });
  if (namesLate) {
    // The merchant's names arrive only when released, after the sheet has opened.
    const stubbed = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).endsWith("/v1/merchant")) await late;
      return stubbed(input, init);
    }) as typeof fetch;
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const view = await mount(
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings)}>
          <ProductSheet state={{ mode: "edit", product: product(stored) }} onClose={() => {}} categories={[]} brands={[]} />
        </LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await settle(50);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const courseTrigger = () => [...dialog().querySelectorAll("button")].find((b) => /Course/.test(b.getAttribute("aria-labelledby") ? (b.textContent ?? "") + labelOf(b) : (b.textContent ?? "")));
  const labelOf = (b: Element) => (b.getAttribute("aria-labelledby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  const pick = async (option: string) => {
    await press(courseTrigger()!);
    const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.trim() === option);
    if (!found) throw new Error(`No option ${option}`);
    await press(found);
  };
  const save = async () => {
    await press(button("Save changes", dialog()));
    await settle(50);
    const patch = sent.filter((s) => s.method === "PATCH").at(-1);
    assert.ok(patch, "the sheet saved");
    return patch.body as Record<string, unknown>;
  };
  return { view, courseTrigger, pick, save, release, triggerText: () => courseTrigger()?.textContent?.trim() };
}

test("a stored 5 with three names, picked Mains then From its section, sends null", async () => {
  const s = await open(5, ["Starters", "Mains", "Desserts"]);
  assert.match(s.triggerText() ?? "", /From its section/, "a default beyond the list reads as unset");
  await s.pick("Mains");
  await s.pick("From its section");
  assert.equal((await s.save()).default_course_no, null);
  await s.view.unmount();
});

test("a stored 5, with the unset choice picked straight away, sends null", async () => {
  const s = await open(5, ["Starters", "Mains", "Desserts"]);
  await s.pick("From its section");
  assert.equal((await s.save()).default_course_no, null);
  await s.view.unmount();
});

test("untouched, the course is left out of the save, so the stored 5 stays", async () => {
  const s = await open(5, ["Starters", "Mains", "Desserts"]);
  assert.ok(!("default_course_no" in (await s.save())));
  await s.view.unmount();
});

test("picked, the number is sent", async () => {
  const s = await open(null, ["Starters", "Mains", "Desserts"]);
  await s.pick("Desserts");
  assert.equal((await s.save()).default_course_no, 3);
  await s.view.unmount();
});

test("courses off: no picker, and nothing about courses in the save", async () => {
  const s = await open(2, []);
  assert.equal(s.courseTrigger(), undefined);
  assert.ok(!("default_course_no" in (await s.save())));
  await s.view.unmount();
});

test("names that arrive after the sheet opens do not wipe what was typed", async () => {
  const s = await open(2, ["Starters", "Mains"], { namesLate: true });
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input[name="name"]')!;
  const { act } = await import("react");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Soup of the day");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  s.release();
  await settle(50);
  assert.equal(document.querySelector<HTMLInputElement>('[role="dialog"] input[name="name"]')!.value, "Soup of the day");
  assert.match(s.triggerText() ?? "", /Mains/, "the stored course shows once the names are in");
  const body = await s.save();
  assert.equal(body.name, "Soup of the day");
  assert.ok(!("default_course_no" in body));
  await s.view.unmount();
});

test("a course the register refuses is said under the Course picker, which takes the focus", async () => {
  const f = await open(1, ["Starters", "Mains", "Desserts"]);
  const refusal = { code: "validation", message: "There is no course 3: the courses are 1 to 2 (Starters, Mains)", remedy: "Choose a course from 1 to 2.", details: { field: "default_course_no", course_count: 2, reason: "no_such_course" } };
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    if (request.method === "PATCH") return new Response(JSON.stringify(refusal), { status: 400, headers: { "content-type": "application/json" } });
    return stubbed(input, init);
  }) as typeof fetch;
  await f.pick("Desserts");
  await press(button("Save changes", document.querySelector<HTMLElement>('[role="dialog"]')!));
  await settle(50);
  const trigger = f.courseTrigger()!;
  // The picker's own box: the nearest one around its trigger that holds a message, and no other picker.
  let field: Element | null = trigger.parentElement;
  while (field && !field.querySelector('[slot="errorMessage"]')) field = field.parentElement;
  assert.equal(field?.querySelectorAll('button[aria-haspopup="listbox"]').length, 1, "the message is in the picker's own box");
  assert.equal(field?.querySelector('[slot="errorMessage"]')?.textContent, refusal.message, "the message is under the picker");
  assert.ok(document.activeElement === trigger, `the focus is on ${document.activeElement?.outerHTML.slice(0, 120)}`);
});
