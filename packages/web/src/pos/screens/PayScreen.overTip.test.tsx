import { button, mount, settle, stubRegister, type Sent } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import { act } from "react";
import type { CheckSnapshot, OrderSnapshot, TenderType } from "../api/types";
import { PosProvider, type PosContextValue } from "../components/PosContext";
import { posKeys } from "../hooks/queries";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { PayScreen } from "./PayScreen";

/**
 * A guest paying more than the balance on a method that takes tips: the payment is the balance and the rest is a typed
 * tip, which the register's dry run checks and figures. Cash above the balance stays cash handed over, and a merchant
 * with tips off keeps the "above the balance" refusal. The real screen and hooks, with the register stubbed at `fetch`.
 */

const ORDER = "00000000-0000-4000-8000-0000000000a1";
const CHECK = "check-1";
const BALANCE = 3357;
const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, menu: undefined, layout: undefined, floor: undefined, tablesById: new Map(), stationNames: new Map(), offline: false } as unknown as PosContextValue;
const totals = (total: number) => ({ tax_mode: "inclusive", tax_rounding: "per_line", subtotal: total, discount_total: 0, fee_total: 0, tax_total: 0, taxes: [], total });
const LINE = { id: "l-1", product_id: "p-1", name: "Dish", quantity: 1, modifiers: [], notes: null, seat_no: null, course_no: null, status: "fired", source: "pos", round_id: null, amounts: { base: BALANCE, discount: 0, net: BALANCE, fee: 0, tax: 0, total: BALANCE }, taxes: [], sort: 0 };
const bill = (balance: number) => ({ id: CHECK, index: 1, label: "Bill 1", seat_no: null, status: balance > 0 ? "open" : "paid", locked: false, allocations: [{ line_id: LINE.id, share: "1/1", base: BALANCE }], payments: [], paid_total: BALANCE - balance, balance, rounding_total: 0, refunded_total: 0, totals: totals(BALANCE), invoice_no: null, cancelled_invoices: [] }) as unknown as CheckSnapshot;
const order = (balance = BALANCE): OrderSnapshot => ({ id: ORDER, outlet_id: "outlet-1", order_no: "A-001", version: 1, order_type: "takeaway", table_id: null, status: "fired", pax: 1, lines: [LINE], courses: [], checks: [bill(balance)], balance, paid_total: BALANCE - balance, pricing_status: "live", adjustments: [], manual_applications: [], totals: totals(BALANCE) }) as unknown as OrderSnapshot;
const tenderType = (id: string, name: string, is_cash: boolean, sort: number): TenderType => ({ id, name, is_cash, opens_drawer: is_cash, is_terminal: !is_cash, requires_approval: false, requires_reference: false, provider: null, terminal_id: null, sort, archived: false });
const CARD = tenderType("card", "Card", false, 1);
const CASH = tenderType("cash", "Cash", true, 2);
/** A method that takes no tips (a voucher): neither card nor cash nor a terminal. */
const VOUCHER: TenderType = { ...tenderType("voucher", "Voucher", false, 3), is_terminal: false };
/** A method linked to a card terminal: the payment goes to the terminal instead of being recorded here. */
const LINKED: TenderType = { ...tenderType("linked", "Terminal", false, 4), provider: "stub", terminal_id: "t-1" } as TenderType;
const merchant = (tips: boolean) => ({ id: "m", name: "Test", settings: { tax_mode: "inclusive", tax_rounding: "per_line", cash_rounding_increment: 0, cash_denominations: [5000, 1000, 500], cash_variance_threshold: 500, tips_enabled: tips, currency: "SGD", currency_exponent: 2, locale: "en-SG", timezone: "Asia/Singapore", course_names: [] } });

/**
 * The register: a dry run answers with its own figures (the tip it takes and the total), a tip above `maxTip` is
 * refused with the largest it would take, and a payment answers as recorded. Every request is kept.
 */
function register({ maxTip = BALANCE, balance = BALANCE }: { maxTip?: number; balance?: number } = {}): Sent[] {
  return stubRegister((method, path, body) => {
    if (method === "GET") return path.startsWith(`/v1/orders/${ORDER}`) && !path.includes("payment-intents") ? { data: order(balance) } : { data: [] };
    if (method === "POST" && path === `/v1/checks/${CHECK}/payment-intents`) {
      const b = body as { intent_id: string; tender_type_id: string; amount: number; tip_cents?: number };
      return { data: { id: b.intent_id, check_id: CHECK, order_id: ORDER, tender_type_id: b.tender_type_id, state: "pending", amount: b.amount, tip_cents: b.tip_cents ?? 0, due_cents: b.amount + (b.tip_cents ?? 0), payment_id: null } };
    }
    if (method === "POST" && path === `/v1/checks/${CHECK}/payments`) {
      const b = body as { payment_id: string; amount: number; tendered?: number; tip_cents?: number; dry_run?: boolean };
      const tip = b.tip_cents ?? 0;
      if (tip > maxTip) return new Response(JSON.stringify({ code: "validation", message: "That tip is more than the bill", remedy: "Enter a smaller tip.", details: { tip_cents: tip, max_tip_cents: maxTip } }), { status: 400, headers: { "content-type": "application/json" } });
      const due = b.amount + tip;
      const change = b.tendered != null ? b.tendered - due : 0;
      return { data: order(balance - b.amount), payment: { id: b.dry_run ? null : b.payment_id, status: "recorded", amount: b.amount, tip_cents: tip, rounding_cents: 0, due_cents: due, change_due: change }, events: [], warnings: [] };
    }
    return undefined;
  });
}

async function render({ tips, tender = CARD, more = [], balance = BALANCE, offline = false }: { tips: boolean; tender?: TenderType; more?: TenderType[]; balance?: number; offline?: boolean }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(posKeys.order(ORDER), order(balance));
  qc.setQueryData(posKeys.tenderTypes("outlet-1"), [...(tender === CASH ? [CASH, CARD] : tender === CARD ? [CARD, CASH] : [tender, CARD, CASH]), ...more]);
  qc.setQueryData(posKeys.merchant, merchant(tips));
  qc.setQueryData(posKeys.paymentIntents(ORDER), []);
  qc.setQueryData(posKeys.shifts("outlet-1", "open"), [{ id: "sh", station_id: "st", status: "open" }]);
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={{ ...pos, offline }}>
          <PayScreen orderId={ORDER} checkId={CHECK} />
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await settle(10);
  return qc;
}

const LIMIT = { timeout: 20_000 };
async function until(what: string, holds: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (holds()) return;
    await settle(20);
  }
  assert.fail(`never: ${what}`);
}
const tap = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle(10);
};
/** Type a figure on the keypad, key by key, as staff do. */
async function key(figure: string) {
  for (const k of figure) await tap(button(k, document.querySelector('[aria-label="Amount keys"]')!));
}
/** The take button: the last button of the payment panel, whatever its verb. */
const takeButton = () => [...document.querySelectorAll<HTMLButtonElement>('section[aria-label="Payment"] button')].at(-1)!;
const panel = () => document.querySelector('section[aria-label="Payment"]')!.textContent ?? "";
const posts = (sent: Sent[], dryRun: boolean) => sent.filter((s) => s.method === "POST" && s.path.endsWith("/payments") && Boolean((s.body as { dry_run?: boolean }).dry_run) === dryRun).map((s) => s.body as Record<string, unknown>);
/** The last dry run asked for, without its idempotency key. */
const lastPreview = (sent: Sent[]) => {
  const { payment_id: _id, ...rest } = posts(sent, true).at(-1) ?? {};
  return rest;
};
const enabled = (b: HTMLButtonElement) => !b.disabled && b.getAttribute("aria-disabled") !== "true";
/** The "Paying now" figure, a button that opens the keypad on the amount: there only while it differs from the balance. */
const payingNow = () => document.querySelector<HTMLElement>('section[aria-label="Payment"] [aria-label^="Amount "]')!;
/** What is being paid: the "Paying now" figure, or the balance, the one figure on screen when they are the same. */
const payingAmount = () => payingNow()?.textContent ?? document.querySelector('section[aria-label="Payment"]')!.textContent!.match(/^Balance(\$[\d.,]+)/)![1];
const tenderButton = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Payment method"] button')].find((b) => b.textContent?.trim() === name)!;
/** The percentage tip pills pressed now (the keypad shows them on the Tip key). */
const pressedPercent = () => [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Tip"] button[aria-pressed="true"]')].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim()).filter((n) => n?.startsWith("Tip "));
const tipFieldsOf = (b: Record<string, unknown>) => Object.keys(b).filter((k) => k === "tip_cents" || k === "tip_bps");

beforeEach(() => {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null, inFlight: {}, override: null });
  useNavStore.setState({ screen: { kind: "pay", orderId: ORDER, checkId: CHECK, from: "floor" } } as never);
});

test("card, tips on: $34.00 on a $33.57 balance is the balance and a $0.43 tip, checked and recorded as the register gives it", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await key("3400");
  await until("the dry run for the balance and the tip", () => posts(sent, true).length > 0);
  assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 3357, tip_cents: 43, dry_run: true });
  await until("the register's total on the button", () => enabled(takeButton()) && /\$34\.00/.test(takeButton().textContent ?? ""));
  assert.match(panel(), /Includes a \$0\.43 tip\./);
  assert.match(takeButton().textContent ?? "", /^Charge \$34\.00 by Card/);
  assert.doesNotMatch(panel(), /above the balance/);

  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.equal(paid.amount, 3357);
  assert.equal(paid.tip_cents, 43);
  assert.equal(paid.tendered, undefined);
});

test("card, tips off: an amount above the balance is still refused and nothing is sent", LIMIT, async () => {
  const sent = register();
  await render({ tips: false });
  await key("3400");
  await settle(300);
  assert.match(panel(), /Amount above the balance\. Enter the balance or a smaller part payment\./);
  assert.equal(enabled(takeButton()), false);
  await tap(takeButton());
  await settle(300);
  assert.deepEqual(posts(sent, true), []);
  assert.deepEqual(posts(sent, false), []);
});

test("cash, tips on: an amount above the balance is cash handed over with change, never a tip", LIMIT, async () => {
  const sent = register();
  await render({ tips: true, tender: CASH });
  await key("4000");
  await until("the cash dry run", () => posts(sent, true).some((b) => b.tendered === 4000));
  assert.deepEqual(lastPreview(sent), { tender_type_id: "cash", amount: 3357, tendered: 4000, dry_run: true });
  await until("the change shown", () => /Change\s*\$/.test(panel()) && enabled(takeButton()));
  assert.match(panel(), /\$6\.43/);
  assert.doesNotMatch(panel(), /tip/i);
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.equal(paid.amount, 3357);
  assert.equal(paid.tendered, 4000);
  assert.equal(paid.tip_cents, undefined);
});

test("a tip above the register's cap is refused as a typed tip is, and nothing is recorded", LIMIT, async () => {
  const sent = register({ maxTip: 500 });
  await render({ tips: true });
  await key("3900");
  await until("the dry run with the excess as the tip", () => posts(sent, true).some((b) => b.tip_cents === 543));
  await until("the refusal shown", () => /That tip is more than the bill\. Enter a smaller tip\./.test(panel()));
  assert.equal(enabled(takeButton()), false);
  // The keypad goes to the tip, as for a refused typed tip.
  await until("the tip key chosen", () => button("Type the tip").getAttribute("aria-pressed") === "true");
  // The register gave no tip figure, so a screen reader hears none beside the refusal.
  assert.equal(payingNow().getAttribute("aria-label"), "Amount $39.00, tap to edit");
  await tap(takeButton());
  await settle(300);
  assert.deepEqual(posts(sent, false), []);
});

test("back to the full balance, the tip that came from the amount goes", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  await tap(button("Full balance"));
  await until("the balance alone on the button", () => enabled(takeButton()) && /\$33\.57/.test(takeButton().textContent ?? ""));
  assert.doesNotMatch(panel(), /tip/i);
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.equal(paid.amount, 3357);
  assert.equal(paid.tip_cents, undefined);
});

test("a percentage picked first is replaced by the excess of an amount typed above the balance", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await tap(button("Type the tip"));
  await tap(button("Tip 15%"));
  await until("the percentage's dry run", () => posts(sent, true).some((b) => b.tip_bps === 1500));
  await tap(button("Type the amount"));
  await key("3400");
  await until("the dry run with the excess as the tip", () => posts(sent, true).some((b) => b.tip_cents === 43));
  assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 3357, tip_cents: 43, dry_run: true });
  await until("the register's total on the button", () => enabled(takeButton()) && /\$34\.00/.test(takeButton().textContent ?? ""));
});

test("card $34.00 then cash: the amount goes back to the balance, with no tip and no cash handed over that never was", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  await tap(tenderButton("Cash"));
  await until("the cash dry run for the balance", () => posts(sent, true).some((b) => b.tender_type_id === "cash"));
  await settle(300);
  assert.equal(payingAmount(), "$33.57");
  assert.deepEqual(lastPreview(sent), { tender_type_id: "cash", amount: 3357, dry_run: true });
  await until("the take button", () => enabled(takeButton()));
  assert.match(takeButton().textContent ?? "", /\$33\.57/);
  assert.doesNotMatch(panel(), /\$34\.00/);
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.equal(paid.amount, 3357);
  assert.equal(paid.tendered, undefined);
  assert.equal(paid.tip_cents, undefined);
});

test("card $34.00 then a method without tips: the balance, and no refusal left from the old amount", LIMIT, async () => {
  const sent = register();
  await render({ tips: true, more: [VOUCHER] });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  await tap(tenderButton("Voucher"));
  await settle(300);
  assert.equal(payingAmount(), "$33.57");
  assert.doesNotMatch(panel(), /above the balance/);
  assert.equal(enabled(takeButton()), true);
  assert.match(takeButton().textContent ?? "", /\$33\.57/);
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.deepEqual([paid.tender_type_id, paid.amount, paid.tip_cents], ["voucher", 3357, undefined]);
});

test("15% picked, an amount above the balance on a method without tips, back to card: one tip, never a pressed percentage beside it", LIMIT, async () => {
  const sent = register();
  await render({ tips: true, more: [VOUCHER] });
  await tap(button("Type the tip"));
  await tap(button("Tip 15%"));
  await until("the percentage's dry run", () => posts(sent, true).some((b) => b.tip_bps === 1500));
  await tap(tenderButton("Voucher"));
  await key("3400");
  await until("the refusal on the voucher", () => /above the balance/.test(panel()));
  await tap(tenderButton("Card"));
  await settle(300);
  assert.equal(payingAmount(), "$33.57");
  await tap(button("Type the tip"));
  assert.deepEqual(pressedPercent(), []);
  // Typed again on the card, the excess is the one tip sent, and no percentage shows beside it.
  await tap(button("Type the amount"));
  await key("3400");
  await until("the dry run with the excess as the tip", () => lastPreview(sent).tip_cents === 43);
  assert.deepEqual(tipFieldsOf(lastPreview(sent)), ["tip_cents"]);
  await tap(button("Type the tip"));
  assert.deepEqual(pressedPercent(), []);
});

test("card $34.00, cash with 15% or a typed tip, back to card: the tip sent is the one shown, never the old excess", LIMIT, async () => {
  for (const pick of ["15%", "typed"] as const) {
    const sent = register();
    await render({ tips: true });
    await key("3400");
    await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
    await tap(tenderButton("Cash"));
    await tap(button("Type the tip"));
    if (pick === "15%") await tap(button("Tip 15%"));
    else await key("100");
    await tap(tenderButton("Card"));
    await until("the card dry run", () => lastPreview(sent).tender_type_id === "card");
    await settle(300);
    const last = lastPreview(sent);
    assert.equal(last.amount, 3357, pick);
    assert.deepEqual(tipFieldsOf(last), [pick === "15%" ? "tip_bps" : "tip_cents"], pick);
    if (pick === "typed") assert.equal(last.tip_cents, 100);
    assert.equal(payingAmount(), "$33.57", pick);
    await tap(button("Type the tip"));
    assert.deepEqual(pressedPercent(), pick === "15%" ? ["Tip 15%"] : [], pick);
    document.body.innerHTML = "";
  }
});

test("the balance changes elsewhere while $34.00 is typed: the amount goes back to the new balance, with no tip", LIMIT, async () => {
  for (const next of [2000, 3500]) {
    const sent = register();
    const qc = await render({ tips: true });
    await key("3400");
    await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
    const before = posts(sent, true).length;
    await act(async () => qc.setQueryData(posKeys.order(ORDER), order(next)));
    await settle(300);
    assert.equal(payingAmount(), `$${(next / 100).toFixed(2)}`, String(next));
    assert.ok(posts(sent, true).slice(before).every((b) => b.tip_cents === undefined && b.tip_bps === undefined), String(next));
    await until("the take button", () => enabled(takeButton()));
    await tap(takeButton());
    await until("the payment recorded", () => posts(sent, false).length === 1);
    const paid = posts(sent, false)[0]!;
    assert.deepEqual([paid.amount, paid.tip_cents], [next, undefined], String(next));
    document.body.innerHTML = "";
  }
});

test("card, tips off: a part payment left above a balance that went down elsewhere is refused, as before, and nothing is sent", LIMIT, async () => {
  const sent = register();
  const qc = await render({ tips: false });
  await key("2000");
  await until("the part payment's dry run", () => lastPreview(sent).amount === 2000);
  const before = posts(sent, true).length;
  await act(async () => qc.setQueryData(posKeys.order(ORDER), order(1857)));
  await settle(300);
  assert.equal(payingAmount(), "$20.00");
  assert.match(panel(), /Amount above the balance\. Enter the balance or a smaller part payment\./);
  assert.equal(enabled(takeButton()), false);
  await tap(takeButton());
  await settle(300);
  assert.equal(posts(sent, true).length, before);
  assert.deepEqual(posts(sent, false), []);
});

test("exactly 30% above the balance is a tip; one cent more is refused, and nothing is sent", LIMIT, async () => {
  {
    const sent = register({ balance: 1000 });
    await render({ tips: true, balance: 1000 });
    await key("1300");
    await until("the dry run with the excess as the tip", () => lastPreview(sent).tip_cents === 300);
    assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 1000, tip_cents: 300, dry_run: true });
    await until("the register's total on the button", () => enabled(takeButton()) && /\$13\.00/.test(takeButton().textContent ?? ""));
    await tap(takeButton());
    await until("the payment recorded", () => posts(sent, false).length === 1);
    const paid = posts(sent, false)[0]!;
    assert.deepEqual([paid.amount, paid.tip_cents], [1000, 300]);
    document.body.innerHTML = "";
  }
  {
    const sent = register({ balance: 1000 });
    await render({ tips: true, balance: 1000 });
    await key("1301");
    await settle(300);
    assert.match(panel(), /Amount above the balance\. Enter the balance or a smaller part payment\./);
    assert.equal(enabled(takeButton()), false);
    await tap(takeButton());
    await settle(300);
    assert.deepEqual(posts(sent, true), []);
    assert.deepEqual(posts(sent, false), []);
  }
});

test("an excess up to 30% of the balance is a tip; one cent more is refused as a slip, and nothing is sent", LIMIT, async () => {
  // 30% of $33.57 is $10.071: $10.07 is the largest excess read as a tip.
  {
    const sent = register();
    await render({ tips: true });
    await key("4364");
    await until("the dry run with the excess as the tip", () => posts(sent, true).some((b) => b.tip_cents === 1007));
    assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 3357, tip_cents: 1007, dry_run: true });
    document.body.innerHTML = "";
  }
  {
    const sent = register();
    await render({ tips: true });
    await key("4365");
    await settle(300);
    assert.match(panel(), /Amount above the balance\. Enter the balance or a smaller part payment\./);
    assert.equal(enabled(takeButton()), false);
    await tap(takeButton());
    await settle(300);
    assert.deepEqual(posts(sent, true), []);
    assert.deepEqual(posts(sent, false), []);
  }
});

test("the balance is the one total until another amount is typed", LIMIT, async () => {
  register();
  await render({ tips: true });
  assert.equal(payingNow(), null);
  assert.equal(panel().match(/Balance/g)?.length, 1);
  await key("2000");
  assert.equal(payingNow().textContent, "$20.00");
});

test("offline, a tap on the greyed Charge says payments are paused, and nothing is sent", LIMIT, async () => {
  const sent = register();
  await render({ tips: true, offline: true });
  assert.equal(enabled(takeButton()), false);
  // A browser gives a tap on a disabled button to what is around it (`pointer-events-none`), as here.
  await act(async () => void takeButton().parentElement!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  assert.deepEqual(useUiStore.getState().notices.map((n) => [n.text, n.remedy]), [["Offline", "Payments are paused until you are back online."]]);
  // Back online, the notice goes at once: it is no longer true, and it sits over the pay screen.
  await act(async () => useConnectionStore.setState({ status: "offline" }));
  assert.equal(useUiStore.getState().notices.length, 1);
  await act(async () => useConnectionStore.setState({ status: "online" }));
  assert.deepEqual(useUiStore.getState().notices, []);
  assert.deepEqual(posts(sent, false), []);
});

test("the Paying now figure names the tip in it to a screen reader", LIMIT, async () => {
  register();
  await render({ tips: true });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  assert.equal(payingNow().getAttribute("aria-label"), "Amount $34.00, including a $0.43 tip, tap to edit");
  assert.equal(payingAmount(), "$34.00");
});

test("a terminal method: the balance goes to the terminal with the register's tip", LIMIT, async () => {
  const sent = register();
  await render({ tips: true, tender: LINKED });
  await key("3400");
  await until("the dry run with the excess as the tip", () => lastPreview(sent).tip_cents === 43);
  assert.deepEqual(lastPreview(sent), { tender_type_id: "linked", amount: 3357, tip_cents: 43, dry_run: true });
  await until("the register's total on the button", () => enabled(takeButton()) && /\$34\.00/.test(takeButton().textContent ?? ""));
  await tap(takeButton());
  await until("the terminal asked", () => sent.some((s) => s.method === "POST" && s.path.endsWith("/payment-intents")));
  const asked = sent.find((s) => s.method === "POST" && s.path.endsWith("/payment-intents"))!.body as Record<string, unknown>;
  assert.equal(asked.amount, 3357);
  assert.equal(asked.tip_cents, 43);
  assert.deepEqual(posts(sent, false), []);
});

test("lowered below the balance after an amount above it: a part payment, with no tip", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  await tap(button("Type the amount"));
  await key("3000");
  await until("the part payment's dry run", () => lastPreview(sent).amount === 3000);
  assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 3000, dry_run: true });
  await until("the take button", () => enabled(takeButton()) && /\$30\.00/.test(takeButton().textContent ?? ""));
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.deepEqual([paid.amount, paid.tip_cents], [3000, undefined]);
});

test("a tip typed with the Tip key after an amount above the balance: the amount goes back to the balance", LIMIT, async () => {
  const sent = register();
  await render({ tips: true });
  await key("3400");
  await until("the tip shown", () => /Includes a \$0\.43 tip/.test(panel()));
  await tap(button("Type the tip"));
  await key("100");
  await until("the typed tip's dry run", () => lastPreview(sent).tip_cents === 100);
  assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 3357, tip_cents: 100, dry_run: true });
  assert.equal(payingAmount(), "$33.57");
  await until("the register's total on the button", () => enabled(takeButton()) && /\$34\.57/.test(takeButton().textContent ?? ""));
  await tap(takeButton());
  await until("the payment recorded", () => posts(sent, false).length === 1);
  const paid = posts(sent, false)[0]!;
  assert.deepEqual([paid.amount, paid.tip_cents], [3357, 100]);
});

const nothingTipped = (sent: Sent[]) => [...posts(sent, true), ...posts(sent, false)].every((b) => tipFieldsOf(b).length === 0);
const ABOVE = /Amount above the balance\. Enter the balance or a smaller part payment\./;

test("card, tips on: a part payment left above a balance that went down elsewhere is refused, never turned into a tip", LIMIT, async () => {
  const sent = register();
  const qc = await render({ tips: true });
  await key("2000");
  await until("the part payment's dry run", () => lastPreview(sent).amount === 2000);
  await until("the take button", () => enabled(takeButton()));
  assert.match(panel(), /Take the payment first, then tap Charge\./);
  await act(async () => qc.setQueryData(posKeys.order(ORDER), order(1857)));
  await settle(300);
  assert.equal(payingAmount(), "$20.00");
  assert.match(panel(), ABOVE);
  // The refusal is the one line: no "Take the payment …" beside it.
  assert.doesNotMatch(panel(), /Take the payment|Includes a/);
  assert.equal(enabled(takeButton()), false);
  await tap(takeButton());
  await settle(300);
  assert.ok(nothingTipped(sent));
  assert.deepEqual(posts(sent, false), []);
});

test("card, tips on: $50.00 refused on $33.57 stays refused when the balance rises to $40.00, until the amount is typed again", LIMIT, async () => {
  const sent = register();
  const qc = await render({ tips: true });
  await key("5000");
  await settle(300);
  assert.match(panel(), ABOVE);
  await act(async () => qc.setQueryData(posKeys.order(ORDER), order(4000)));
  await settle(300);
  assert.equal(payingAmount(), "$50.00");
  assert.match(panel(), ABOVE);
  assert.equal(enabled(takeButton()), false);
  await tap(takeButton());
  await settle(300);
  assert.deepEqual(posts(sent, true), []);
  assert.deepEqual(posts(sent, false), []);
  // Typed again against the balance on screen, the excess is the tip.
  await tap(button("Type the amount"));
  await key("4100");
  await until("the dry run with the excess as the tip", () => lastPreview(sent).tip_cents === 100);
  assert.deepEqual(lastPreview(sent), { tender_type_id: "card", amount: 4000, tip_cents: 100, dry_run: true });
});

test("card, 15% picked, a part payment left above a balance that went down: refused, no pressed percentage, nothing tipped sent", LIMIT, async () => {
  const sent = register();
  const qc = await render({ tips: true });
  await tap(button("Type the tip"));
  await tap(button("Tip 15%"));
  await until("the percentage's dry run", () => posts(sent, true).some((b) => b.tip_bps === 1500));
  await tap(button("Type the amount"));
  await key("2000");
  await until("the part payment's dry run with the percentage", () => lastPreview(sent).amount === 2000 && lastPreview(sent).tip_bps === 1500);
  const before = posts(sent, true).length;
  await act(async () => qc.setQueryData(posKeys.order(ORDER), order(1857)));
  await settle(300);
  assert.match(panel(), ABOVE);
  await tap(button("Type the tip"));
  assert.deepEqual(pressedPercent(), []);
  assert.match(panel(), ABOVE);
  await tap(takeButton());
  await settle(300);
  assert.equal(posts(sent, true).length, before);
  assert.deepEqual(posts(sent, false), []);
});

test("card: $34.00 refused with tips off stays refused when tips are switched on, until the amount is typed again", LIMIT, async () => {
  const sent = register();
  const qc = await render({ tips: false });
  await key("3400");
  await settle(300);
  assert.match(panel(), ABOVE);
  await act(async () => qc.setQueryData(posKeys.merchant, merchant(true)));
  await settle(300);
  assert.equal(payingAmount(), "$34.00");
  assert.match(panel(), ABOVE);
  assert.equal(enabled(takeButton()), false);
  await tap(takeButton());
  await settle(300);
  assert.deepEqual(posts(sent, true), []);
  assert.deepEqual(posts(sent, false), []);
  await tap(button("Type the amount"));
  await key("3400");
  await until("the dry run with the excess as the tip", () => lastPreview(sent).tip_cents === 43);
});
