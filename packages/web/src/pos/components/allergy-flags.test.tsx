import { button, mount, press } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LineRow, LocaleProvider, NowRail } from "@sail/ui";
import { ALLERGEN_CODES, allergenNames } from "@sail/shared";
import type { CompiledMenu, CompiledProduct, GuestRound, KitchenTicket, OrderSnapshot, SnapshotLine } from "../api/types";
import { roundPreview } from "../screens/FloorScreen";
import { TicketCard } from "../../kds/TicketCard";
import { ModifierSheet } from "./Catalogue";
import { LineSheet } from "./LineSheet";
import { PosProvider, type PosContextValue } from "./PosContext";
import { QUICK_NOTES } from "./QuickNotes";

/**
 * A guest's allergy flagged on a line: the add sheet and an unsent line's sheet offer the 14 allergen pills under
 * "Allergy", none chosen; the order line shows the flags as small pills, and nothing when it has none; a sent line's
 * sheet reads them; the kitchen display shows them in the alert tone, led by the warning sign.
 */

const option = { product_id: "extra", name: "Extra sambal", price: 0, child_group_id: null, is_default: false, sort: 0 };
const product = { id: "otah", name: "Otah", description: null, price: 900, prices_by_order_type: {}, allergens: [], modifier_groups: ["g"], open_price: false } as unknown as CompiledProduct;
const menu = { products: { otah: product }, modifier_groups: { g: { id: "g", name: "Sides", min_select: 0, max_select: 1, max_per_modifier: 1, options: [option] } }, courses: [] } as unknown as CompiledMenu;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;
const line = (over: Partial<SnapshotLine> = {}): SnapshotLine => ({ id: "line-1", product_id: "otah", name: "Otah", quantity: 1, modifiers: [], notes: null, allergy_flags: [], seat_no: null, status: "pending", fire_round: null, fired_at: null, amounts: { base: 900, discount: 0, net: 900, fee: 0, tax: 0, total: 900 }, taxes: [], ...over }) as unknown as SnapshotLine;
const order = (l: SnapshotLine): OrderSnapshot => ({ id: "order-1", order_no: "A-001", version: 3, order_type: "takeaway", status: "open", pax: null, lines: [l], courses: [], totals: { tax_mode: "inclusive", taxes: [] } }) as unknown as OrderSnapshot;

async function mountIn(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>{ui}</PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
const pills = () => document.querySelector<HTMLElement>('[role="dialog"] [role="toolbar"][aria-labelledby]');
const pressed = () => [...(pills()?.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]') ?? [])].map((b) => b.textContent);

beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
});

test("the add sheet offers the allergen pills under Allergy, none chosen; two taps and Add send them", async () => {
  const added: unknown[] = [];
  await mountIn(<ModifierSheet product={product} orderType="takeaway" onClose={() => {}} onAdd={async (input) => void added.push(input)} />);
  const group = pills();
  assert.ok(group, "a pill group");
  assert.equal(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent, "Allergy");
  assert.equal(group.querySelectorAll("button").length, 14);
  assert.deepEqual(pressed(), []);
  await press(button("Peanuts", group));
  await press(button("Milk", group));
  assert.deepEqual(pressed(), ["Peanuts", "Milk"]);
  await press(button("Add Otah"));
  assert.deepEqual((added[0] as { allergyFlags: string[] }).allergyFlags, ["peanuts", "milk"]);
});

test("adding with no pill tapped sends no flags", async () => {
  const added: unknown[] = [];
  await mountIn(<ModifierSheet product={product} orderType="takeaway" onClose={() => {}} onAdd={async (input) => void added.push(input)} />);
  await press(button("Add Otah"));
  assert.deepEqual((added[0] as { allergyFlags: string[] }).allergyFlags, []);
});

test("an unsent line's sheet shows its flags chosen and saves a change as the sorted codes", async () => {
  const calls: unknown[][] = [];
  const l = line({ allergy_flags: ["milk"] });
  const actions = { role: "manager", patchLine: async (...args: unknown[]) => (calls.push(args), order(l)) } as never;
  await mountIn(<LineSheet order={order(l)} line={l} onClose={() => {}} actions={actions} />);
  assert.deepEqual(pressed(), ["Milk"]);
  assert.equal(button("Save changes").disabled, true);
  await press(button("Sesame", pills()!));
  await press(button("Gluten", pills()!));
  await press(button("Save changes"));
  assert.deepEqual(calls[0]?.[1], { allergy_flags: ["gluten", "milk", "sesame"] });
});

test("a sent line's sheet reads its flags and offers no pills to change them", async () => {
  const l = line({ status: "fired", fire_round: 1, fired_at: "2026-11-30T19:00:00.000Z", allergy_flags: ["peanuts"] });
  await mountIn(<LineSheet order={order(l)} line={l} onClose={() => {}} actions={{ role: "manager" } as never} />);
  assert.equal(pills(), null);
  const group = document.querySelector('[role="dialog"] [role="group"][aria-label="Allergy: Peanuts"]');
  assert.ok(group);
  // In the alert tone, led by the warning sign, as on the order line.
  assert.ok(group.firstElementChild?.matches("svg.lucide-triangle-alert"), group.innerHTML);
  assert.match(group.querySelector("span[aria-hidden]")?.className ?? "", /bg-status-alert-tint text-status-alert/);
});

const LOCALE = { currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" };
const staticRow = (ui: React.ReactNode) => renderToStaticMarkup(<LocaleProvider settings={LOCALE}>{ui}</LocaleProvider>);

test("a snapshot refetched mid-edit (a new object for the same line) keeps the pills just tapped; another line resets them", async () => {
  const l = line({ allergy_flags: ["milk"] });
  const actions = { role: "manager", patchLine: async () => order(l) } as never;
  const sheet = (x: SnapshotLine) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
      <LocaleProvider settings={LOCALE}>
        <PosProvider value={pos}>
          <LineSheet order={order(x)} line={x} onClose={() => {}} actions={actions} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
  const { rerender } = await mount(sheet(l));
  await press(button("Peanuts", pills()!));
  assert.deepEqual(pressed(), ["Peanuts", "Milk"]);
  await rerender(sheet({ ...l, amounts: { ...l.amounts } } as SnapshotLine));
  assert.deepEqual(pressed(), ["Peanuts", "Milk"]);
  await rerender(sheet(line({ id: "line-2", allergy_flags: ["soy"] })));
  assert.deepEqual(pressed(), ["Soy"]);
});

const refetchable = (calls: unknown[][]) => {
  const actions = { role: "manager", patchLine: async (...args: unknown[]) => (calls.push(args), order(line())) } as never;
  return (x: SnapshotLine) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
      <LocaleProvider settings={LOCALE}>
        <PosProvider value={pos}>
          <LineSheet order={order(x)} line={x} onClose={() => {}} actions={actions} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
};

test("another till adds a flag to the open line: the sheet shows it, and saving a note alone does not take it off", async () => {
  const calls: unknown[][] = [];
  const sheet = refetchable(calls);
  const l = line({ allergy_flags: ["milk"] });
  const { rerender } = await mount(sheet(l));
  await rerender(sheet({ ...l, allergy_flags: ["milk", "sesame"] } as SnapshotLine));
  assert.deepEqual(pressed(), ["Milk", "Sesame"]);
  await press(button(QUICK_NOTES[0]!));
  await press(button("Save changes"));
  assert.deepEqual(calls[0]?.[1], { notes: QUICK_NOTES[0] });
});

test("another till changes the open line's note: the sheet shows it, and saving a flag alone does not put the old note back", async () => {
  const calls: unknown[][] = [];
  const sheet = refetchable(calls);
  const l = line({ allergy_flags: ["milk"] });
  const { rerender } = await mount(sheet(l));
  await rerender(sheet({ ...l, notes: QUICK_NOTES[0] } as SnapshotLine));
  assert.equal(button(QUICK_NOTES[0]!).getAttribute("aria-pressed"), "true");
  await press(button("Peanuts", pills()!));
  await press(button("Save changes"));
  assert.deepEqual(calls[0]?.[1], { allergy_flags: ["peanuts", "milk"] });
});

test("the quick notes no longer offer an allergy note: the Allergy pills say it", () => {
  assert.ok(!QUICK_NOTES.some((n) => /allerg/i.test(n)), QUICK_NOTES.join(", "));
});

test("the order line shows its flags as small pills, and nothing for a line with none", () => {
  const flagged = staticRow(<LineRow quantity={1} name="Otah" allergies={["milk", "peanuts"]} amountCents={900} status="new" onPress={() => {}} />);
  assert.match(flagged, /role="group" aria-label="Allergy: Peanuts, Milk"/);
  assert.match(flagged, />Peanuts<\/span>.*>Milk<\/span>/);
  // In the alert tone, led by the warning sign, as on the kitchen display; small.
  const group = flagged.match(/<span role="group" aria-label="Allergy: Peanuts, Milk"[^>]*>(.*?)<\/span><\/span>/)?.[1] ?? "";
  assert.match(group, /^<svg[^>]*lucide-triangle-alert/);
  assert.match(group, /text-\[11\.5px\][^"]*bg-status-alert-tint text-status-alert[^>]*>Peanuts</);
  // The row's own name says it too: the button's label replaces what is inside it.
  assert.match(flagged, /aria-label="1 Otah, allergy: Peanuts, Milk"/);
  const plain = staticRow(<LineRow quantity={1} name="Otah" allergies={[]} amountCents={900} status="new" />);
  assert.doesNotMatch(plain, /Allergy|data-allergy/);
});

test("the kitchen display shows the flags in the alert tone, led by the warning sign; a line with none shows nothing", () => {
  const kline = (over: Partial<KitchenTicket["lines"][number]>): KitchenTicket["lines"][number] => ({ id: "l1", order_line_id: "ol1", product_id: "p1", name: "Laksa", quantity: 1, voided_quantity: 0, modifiers: [], notes: null, allergy_flags: [], seat_no: null, source: "pos", ...over });
  const ticket = { id: "t1", outlet_id: "o1", destination_id: "d1", destination_name: "Hot", order_id: "ord1", order_no: "P-0007", order_type: "dine_in", table_name: "4", customer_name: null, ready_by: null, pax: 2, round_no: 1, server_name: "Sam", status: "new", changed: false, fired_at: "2026-11-29T14:20:00.000Z", started_at: null, bumped_at: null, recalled_at: null, cancelled_at: null, lines: [kline({ allergy_flags: ["peanuts", "milk"] }), kline({ id: "l2", name: "Kopi" })] } as unknown as KitchenTicket;
  const html = renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
      <TicketCard ticket={ticket} now={Date.parse("2026-11-29T14:22:00.000Z")} warn={8} late={15} pending={false} onBump={() => {}} />
    </LocaleProvider>,
  );
  // One chip that says the word: "Allergy · Peanuts, Milk", led by the warning sign inside it.
  const group = html.match(/<span role="group" aria-label="Allergy: Peanuts, Milk"[^>]*>(.*?)<\/span><\/span><\/span>/)?.[1] ?? "";
  assert.match(group, /^<span aria-hidden="true" class="[^"]*bg-status-alert-tint text-status-alert"><svg[^>]*lucide-triangle-alert/);
  assert.equal(group.replace(/<[^>]+>/g, ""), "Allergy · Peanuts, Milk");
  assert.equal(html.match(/data-allergy/g)?.length, 1);
});

const kline = (over: Partial<KitchenTicket["lines"][number]>): KitchenTicket["lines"][number] => ({ id: "l1", order_line_id: "ol1", product_id: "p1", name: "Laksa", quantity: 1, voided_quantity: 0, modifiers: [], notes: null, allergy_flags: [], seat_no: null, source: "pos", ...over });
const kticket = (lines: KitchenTicket["lines"]) => ({ id: "t1", outlet_id: "o1", destination_id: "d1", destination_name: "Hot", order_id: "ord1", order_no: "P-0007", order_type: "dine_in", table_name: "4", customer_name: null, ready_by: null, pax: 2, round_no: 1, server_name: "Sam", status: "new", changed: false, fired_at: "2026-11-29T14:20:00.000Z", started_at: null, bumped_at: null, recalled_at: null, cancelled_at: null, lines }) as unknown as KitchenTicket;
const card = (t: KitchenTicket) => staticRow(<TicketCard ticket={t} now={Date.parse("2026-11-29T14:22:00.000Z")} warn={8} late={15} pending={false} onBump={() => {}} />);
const pillClasses = (html: string) => [...html.matchAll(/<span aria-hidden="true" class="([^"]*bg-status-alert-tint[^"]*)">(.*?)<\/span><\/span>/g)].map((m) => ({ cls: m[1]!, text: m[2]!.replace(/<[^>]+>/g, "") }));

test("on the kitchen display the flags chip is legible, and grows on a wide screen as the line text does", () => {
  const html = card(kticket([kline({ allergy_flags: ["peanuts"], modifiers: ["Less spicy"] })]));
  const [pill] = pillClasses(html);
  assert.ok(pill, html);
  assert.match(pill.cls, /\btext-\[14\.5px\]/);
  assert.match(pill.cls, /min-\[1600px\]:text-\[17px\]/);
  assert.doesNotMatch(pill.cls, /text-\[11\.5px\]/);
  // A modifier is full ink at about the dish's size.
  assert.match(html, /class="[^"]*\btext-\[16px\][^"]*min-\[1600px\]:text-\[19px\][^"]*text-ink">Less spicy</);
});

test("the ticket's name says each flagged line's allergies, so a screen reader hears them; a voided line's are left out", () => {
  const html = card(kticket([kline({ allergy_flags: ["peanuts", "milk"] }), kline({ id: "l2", name: "Kopi" }), kline({ id: "l3", name: "Otah", allergy_flags: ["fish"], voided_quantity: 1 })]));
  const label = html.match(/aria-label="([^"]*)"/)?.[1] ?? "";
  assert.match(label, /^Bump Table 4, 2 items, Laksa, allergy: Peanuts, Milk$/);
});

test("a kitchen line with all 14 flags shows every one, wrapping", () => {
  const html = card(kticket([kline({ allergy_flags: [...ALLERGEN_CODES] })]));
  assert.deepEqual(pillClasses(html).map((p) => p.text), [`Allergy · ${allergenNames([...ALLERGEN_CODES]).join(", ")}`]);
  assert.match(pillClasses(html)[0]!.cls, /\bmax-w-full\b/);
  assert.match(html, /<span class="min-w-0 break-words"><span class="font-semibold">Allergy<\/span>/);
  assert.match(html.match(/aria-label="([^"]*)"/)?.[1] ?? "", /Laksa, allergy: Gluten, .*, Molluscs$/);
});

const gline = (name: string, over: Partial<GuestRound["lines"][number]> = {}) => ({ id: name, product_id: "p", name, quantity: 1, modifiers: [], notes: null, allergy_flags: [], status: "held", ...over }) as GuestRound["lines"][number];

test("a waiting QR order on the Now rail: flagged lines come first so each flag sits under its dish; the +N more row carries none", () => {
  const preview = roundPreview([gline("A"), gline("B"), gline("C"), gline("D"), gline("E", { allergy_flags: ["peanuts"], notes: "No ice" }), gline("F", { notes: "Hot" })]);
  assert.deepEqual(preview.map((l) => [l.text, l.allergies ?? null, l.note ?? null]), [
    ["1 E", ["peanuts"], "No ice"],
    ["1 A", [], null],
    ["1 B", [], null],
    ["1 C", [], null],
    ["+2 more", null, "F: Hot"],
  ]);
  // More flagged lines than four: every one of them is shown.
  const many = roundPreview(["A", "B", "C", "D", "E", "F"].map((n) => gline(n, { allergy_flags: ["milk"] })));
  assert.deepEqual(many.map((l) => l.text), ["1 A", "1 B", "1 C", "1 D", "1 E", "1 F"]);
  // None flagged: as before, in the order taken.
  assert.deepEqual(roundPreview(["A", "B", "C", "D", "E"].map((n) => gline(n))).map((l) => l.text), ["1 A", "1 B", "1 C", "1 D", "+1 more"]);
});

test("the Now rail shows a QR order's flags in the alert tone, led by the warning sign", () => {
  const html = staticRow(<NowRail items={[{ id: "r", title: "Table 4 · QR order", lines: [{ text: "1 Laksa", allergies: ["peanuts"] }] }]} />);
  const group = html.match(/<span role="group" aria-label="Allergy: Peanuts"[^>]*>(.*?)<\/span><\/span>/)?.[1] ?? "";
  assert.match(group, /^<svg[^>]*lucide-triangle-alert/);
  assert.match(group, /bg-status-alert-tint text-status-alert">Peanuts$/);
});
