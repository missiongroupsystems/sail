import { button, mount, press } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LineRow, LocaleProvider } from "@sail/ui";
import type { CompiledMenu, CompiledProduct, KitchenTicket, OrderSnapshot, SnapshotLine } from "../api/types";
import { TicketCard } from "../../kds/TicketCard";
import { ModifierSheet } from "./Catalogue";
import { LineSheet } from "./LineSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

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
  assert.ok(document.querySelector('[role="dialog"] [role="group"][aria-label="Allergy: Peanuts"]'));
});

const LOCALE = { currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" };
const staticRow = (ui: React.ReactNode) => renderToStaticMarkup(<LocaleProvider settings={LOCALE}>{ui}</LocaleProvider>);

test("the order line shows its flags as small pills, and nothing for a line with none", () => {
  const flagged = staticRow(<LineRow quantity={1} name="Otah" allergies={["milk", "peanuts"]} amountCents={900} status="new" onPress={() => {}} />);
  assert.match(flagged, /role="group" aria-label="Allergy: Peanuts, Milk"/);
  assert.match(flagged, />Peanuts<\/span>.*>Milk<\/span>/);
  assert.match(flagged, /bg-surface-2 text-ink-2/);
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
  const group = html.match(/<span role="group" aria-label="Allergy: Peanuts, Milk"[^>]*>(.*?)<\/span><\/span>/)?.[1] ?? "";
  assert.match(group, /^<svg[^>]*lucide-triangle-alert/);
  assert.match(group, /bg-status-alert-tint text-status-alert[^>]*>Peanuts</);
  assert.equal(html.match(/data-allergy/g)?.length, 1);
});
