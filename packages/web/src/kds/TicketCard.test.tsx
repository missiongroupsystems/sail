import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { KitchenTicket } from "@/pos/api/types";
import { TicketCard } from "./TicketCard";

// The Done list's card as the kitchen display renders it (review U2): it says when it was bumped, in words, on screen
// and to a screen reader; its Recall is quiet; a ticket with nothing left to make is shown, not offered; no Changed.
const line = (over: Partial<KitchenTicket["lines"][number]> = {}): KitchenTicket["lines"][number] => ({ id: "l1", order_line_id: "ol1", product_id: "p1", name: "Laksa", quantity: 2, voided_quantity: 0, modifiers: [], notes: null, seat_no: null, source: "pos", ...over });
const ticket = (over: Partial<KitchenTicket> = {}): KitchenTicket =>
  ({ id: "t1", outlet_id: "o1", destination_id: "d1", destination_name: "Hot", order_id: "ord1", order_no: "P-0007", order_type: "dine_in", table_name: "4", customer_name: null, ready_by: null, pax: 2, round_no: 1, server_name: "Sam", status: "ready", changed: true, fired_at: "2026-11-29T14:20:00.000Z", started_at: null, bumped_at: "2026-11-29T14:32:00.000Z", recalled_at: null, cancelled_at: null, lines: [line()], ...over }) as KitchenTicket;
const render = (t: KitchenTicket, recall: boolean) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "GBP", currencyExponent: 2, locale: "en-GB", timeZone: "Europe/London" }}>
      <TicketCard ticket={t} now={Date.parse("2026-11-29T15:00:00.000Z")} warn={8} late={15} pending={false} onBump={() => {}} recall={recall} />
    </LocaleProvider>,
  );
const ariaLabel = (html: string) => html.match(/aria-label="([^"]*)"/)?.[1] ?? "";

test("a done ticket says it was bumped, and when, on screen and in its name", () => {
  const html = render(ticket(), true);
  assert.match(html, />Bumped 14:32</);
  assert.match(ariaLabel(html), /^Recall Table 4, 2 items, bumped 14:32$/);
});

test("Recall on a done ticket is quiet, not the primary pill", () => {
  const html = render(ticket(), true);
  const pill = html.match(/<span aria-hidden="true" class="([^"]*)">Recall<\/span>/)?.[1];
  assert.ok(pill, html);
  assert.doesNotMatch(pill, /\bbg-primary\b/);
  // The board's Bump keeps the primary pill.
  assert.match(render(ticket({ status: "new", bumped_at: null }), false), /class="[^"]*\bbg-primary\b[^"]*">Bump</);
});

test("a done ticket shows no Changed pill; the board still does", () => {
  assert.doesNotMatch(render(ticket(), true), />Changed</);
  assert.doesNotMatch(ariaLabel(render(ticket(), true)), /changed/);
  assert.match(render(ticket({ status: "new", bumped_at: null }), false), />Changed</);
});

test("a done ticket whose lines were all voided is shown but not offered for recall", () => {
  const html = render(ticket({ lines: [line({ voided_quantity: 2 })] }), true);
  assert.doesNotMatch(html, />Recall</);
  assert.match(html, /\bdisabled=""/);
  assert.match(html, />Voided</);
  assert.doesNotMatch(ariaLabel(html), /^Recall/);
});
