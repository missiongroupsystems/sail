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

/** The Merchant settings form against a stubbed register: what its save sends about courses, and what it shows. */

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
const ok = (names: string[]) => (body: Record<string, unknown>): Answer => ({ status: 200, body: merchant((body.course_names as string[] | undefined) ?? names) });

test("a save that leaves the courses as they were does not send them", async () => {
  const f = await open(merchant(["Starters", "Mains"]), ok(["Starters", "Mains"]));
  await type("Receipt footer", "Thank you");
  await f.save();
  assert.equal(f.sent.length, 1);
  assert.ok(!("course_names" in f.sent[0]!), JSON.stringify(f.sent[0]));
  await f.view.unmount();
});

test("a list that changed is sent, trimmed, and an emptied list is sent as courses off", async () => {
  const f = await open(merchant([]), ok([]));
  await press(button("Add course"));
  await type("Course 1", " Starters ");
  await f.save();
  assert.deepEqual(f.sent.at(-1)!.course_names, ["Starters"]);
  await press(button("Remove Starters"));
  await f.save();
  assert.deepEqual(f.sent.at(-1)!.course_names, []);
  await f.view.unmount();
});

test("the register's refusal stays beside the list until the list changes", async () => {
  const refusal = { code: "state_conflict", message: "Course 3 (Desserts) is still on unsent lines of 1 open order", remedy: "Send those lines or move them to course 2 or lower first, or keep course 3 in the list.", details: { allowed_transitions: ["send those lines", "move them to another course"], field: "course_names", reason: "course_in_use" } };
  const f = await open(merchant(["Starters", "Mains", "Desserts"]), () => ({ status: 409, body: refusal }));
  await press(button("Remove Desserts"));
  await f.save();
  const said = () => [...document.querySelectorAll('[role="alert"]')].some((a) => a.textContent?.includes("Course 3 (Desserts) is still on unsent lines"));
  assert.ok(said(), document.body.textContent ?? "");
  await type("Course 2", "Main courses");
  assert.ok(!said(), "the refusal was about the list as it was sent");
  await f.view.unmount();
});

/* Each save below sends a different list: the client shares the answer of a word-for-word repeat within a second. */

/** Where a save's error is said: beside the Courses list (before Add course), or at the foot (after the receipt fields). */
function whereSaid(text: string): "list" | "foot" | null {
  const alert = [...document.querySelectorAll('[role="alert"]')].find((a) => a.textContent?.includes(text));
  if (!alert) return null;
  const addCourse = button("Add course");
  return addCourse.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_PRECEDING ? "list" : "foot";
}

test("the register's refusal of a shorter list is said beside the list", async () => {
  const refusal = { code: "state_conflict", message: "Course 3 (Desserts) is still on unsent lines of 1 open order", details: { allowed_transitions: ["send those lines", "move them to another course"], field: "course_names", reason: "course_in_use" } };
  const f = await open(merchant(["Starters", "Mains", "Desserts"]), () => ({ status: 409, body: refusal }));
  await press(button("Remove Desserts"));
  await f.save();
  assert.equal(whereSaid("Course 3 (Desserts) is still on unsent lines"), "list");
  await f.view.unmount();
});

test("the register's other refusal of a shorter list, a course on a QR order waiting for staff, is said beside the list too", async () => {
  const refusal = { code: "state_conflict", message: "Course 4 (Cheese) is on a QR order waiting for staff", remedy: "Accept or reject the waiting QR order first, or keep course 4 in the list.", details: { allowed_transitions: ["rounds.accept", "rounds.reject"], field: "course_names", reason: "course_on_waiting_round" } };
  const f = await open(merchant(["Starters", "Mains", "Desserts", "Cheese"]), () => ({ status: 409, body: refusal }));
  await press(button("Remove Cheese"));
  await f.save();
  assert.equal(whereSaid("Course 4 (Cheese) is on a QR order waiting for staff"), "list");
  await f.view.unmount();
});

test("a refusal that names the course list is said beside the list", async () => {
  const named = { code: "validation", message: "The course name Sides is listed twice", details: { field: "course_names" } };
  const f = await open(merchant(["Starters"]), () => ({ status: 400, body: named }));
  await press(button("Add course"));
  await type("Course 2", "Sides");
  await f.save();
  assert.equal(whereSaid("The course name Sides is listed twice"), "list");
  await f.view.unmount();
});

test("a save that sent the list and failed for another reason is said at the foot, with the form's other errors", async () => {
  const f = await open(merchant(["Starters"]), () => ({ status: 500, body: { code: "internal", message: "The register failed" } }));
  await press(button("Add course"));
  await type("Course 2", "Desserts");
  await f.save();
  assert.equal(f.sent.length, 1, "the list was sent");
  assert.equal(whereSaid("The register failed"), "foot", "a 500 is not about the list");
  await f.view.unmount();
});

test("two names that are one in the merchant's language are refused before the save", async () => {
  const f = await open(merchant(["İçecek"], "tr-TR"), ok(["İçecek"]));
  await press(button("Add course"));
  await type("Course 2", "içecek");
  await f.save();
  assert.equal(f.sent.length, 0, "not sent");
  assert.ok(document.body.textContent?.includes("The course name içecek is listed twice"));
  await f.view.unmount();
});
