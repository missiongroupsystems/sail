import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, CompiledProduct, OrderSnapshot, SnapshotLine } from "../api/types";
import { needsChoices } from "../lib/menu";
import { ModifierSheet, OpenPriceSheet } from "./Catalogue";
import { LineSheet } from "./LineSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/**
 * Staff see a dish's allergens on the sheet they add it from (its choices, or its open price) and on its line's sheet, in
 * one "Contains" line; nothing for a dish with none. The dish has a required choice, so its choices sheet really opens.
 */

const product = (allergens: string[]) => ({ id: "otah", name: "Otah", description: "Grilled in banana leaf", price: 900, prices_by_order_type: {}, allergens, modifier_groups: ["g"], open_price: false }) as unknown as CompiledProduct;
const option = { product_id: "extra", name: "Extra sambal", price: 0, child_group_id: null, is_default: false, sort: 0 };
const menuOf = (p: CompiledProduct) => ({ products: { otah: p }, modifier_groups: { g: { id: "g", name: "Sides", min_select: 1, max_select: 1, max_per_modifier: 1, options: [option] } }, courses: [] }) as unknown as CompiledMenu;
const line = { id: "line-1", product_id: "otah", name: "Otah", quantity: 1, modifiers: [], notes: null, seat_no: null, status: "fired", fire_round: 1, fired_at: "2026-11-30T19:00:00.000Z", amounts: { base: 900, discount: 0, net: 900, fee: 0, tax: 0, total: 900 }, taxes: [] } as unknown as SnapshotLine;
const order = { id: "order-1", order_no: "A-001", version: 3, order_type: "takeaway", status: "open", pax: null, lines: [line], courses: [], totals: { tax_mode: "inclusive", taxes: [] } } as unknown as OrderSnapshot;

async function render(p: CompiledProduct, which: "add" | "open-price" | "line") {
  const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu: menuOf(p), layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>{which === "add" ? <ModifierSheet product={p} orderType="takeaway" onClose={() => {}} onAdd={async () => {}} /> : which === "open-price" ? <OpenPriceSheet product={p} onClose={() => {}} onAdd={async () => {}} /> : <LineSheet order={order} line={line} onClose={() => {}} actions={{ role: "manager" } as never} />}</PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return document.querySelector('[role="dialog"]')?.textContent ?? "";
}

beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
});

test("the dish needs a choice, so tapping its tile opens the choices sheet", () => {
  assert.equal(needsChoices(menuOf(product([])), product([])), true);
});

for (const which of ["add", "open-price", "line"] as const) {
  const sheet = which === "add" ? "the choices sheet" : which === "open-price" ? "the open-price sheet" : "a line's sheet";
  test(`${sheet} says what the dish contains`, async () => {
    const text = await render(product(["milk", "fish"]), which);
    assert.match(text, /Contains: Fish, Milk/);
  });
  test(`${sheet} says nothing of allergens for a dish with none`, async () => {
    const text = await render(product([]), which);
    assert.match(text, /Otah/);
    assert.doesNotMatch(text, /Contains/);
  });
}
