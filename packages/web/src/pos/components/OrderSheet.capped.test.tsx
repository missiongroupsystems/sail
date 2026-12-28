import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { CompiledMenu, OrderSnapshot, SnapshotAdjustment, SnapshotLine } from "../api/types";
import type { useOrderActions } from "../hooks/useOrderActions";
import { OrderSheet, type OrderSheetProps } from "./OrderSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/** A discount the register capped (smaller than its rule's face value) says so on its totals row; an uncapped one says nothing. */

const menu = { products: {}, modifier_groups: {}, courses: [] } as unknown as CompiledMenu;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu, layout: undefined, floor: undefined, tablesById: new Map(), offline: false } as unknown as PosContextValue;
const adj = (id: string, name: string, capped: boolean): SnapshotAdjustment => ({ id, rule_key: id, rule_version: 1, name, kind: "discount", level: "order", report_class: "discount", tax_class_id: null, total: -500, tax_total: 0, capped, frozen: false, manual_application_id: null, entered_value: null, applied_by: null, approved_by: null, reason: null, lines: [] });
const soup = { id: "l1", product_id: "p1", name: "Soup", quantity: 1, modifiers: [], notes: null, seat_no: null, course_no: null, status: "fired", source: "pos", round_id: null, fire_round: 1, fired_at: "2026-11-30T11:00:00.000Z", voided_at: null, void_reason: null, amounts: { base: 2500, discount: 0, net: 2500, fee: 0, tax: 0, total: 2500 }, taxes: [], sort: 0 } as unknown as SnapshotLine;
const order = { id: "o1", outlet_id: "outlet-1", order_no: "A-001", version: 1, order_type: "dine_in", status: "open", pax: 2, lines: [soup], courses: [], balance: 1500, paid_total: 0, pricing_status: "live", checks: [], adjustments: [adj("a1", "Staff meal", true), adj("a2", "Happy hour", false)], manual_applications: [], totals: { tax_mode: "inclusive", tax_rounding: "per_line", subtotal: 2500, discount_total: -1000, fee_total: 0, tax_total: 0, taxes: [], total: 1500 } } as unknown as OrderSnapshot;

test("a capped discount row is marked Capped; an uncapped one is not", async () => {
  const noop = () => {};
  const props: OrderSheetProps = { order, actions: {} as ReturnType<typeof useOrderActions>, rules: undefined, activeSeat: null, onSeat: noop, onLine: noop, onDiscount: noop, onBill: noop, onPay: noop, onReprintRound: noop, pendingRounds: [], onAcceptRound: noop, onRejectRound: noop, jobs: [], lateJobIds: new Set(), onReopen: noop, onRefund: noop };
  const { container } = await mount(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <OrderSheet {...props} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  const row = (name: string) => [...container.querySelectorAll<HTMLElement>("*")].filter((e) => e.textContent?.startsWith(name) && e.children.length > 0).pop()?.textContent ?? "";
  assert.match(row("Staff meal"), /Capped/);
  assert.doesNotMatch(row("Happy hour"), /Capped/);
});
