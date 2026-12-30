/**
 * Register payloads the POS reads. The OpenAPI document types the order,
 * floor and menu snapshots as open records (`{[k]: unknown}`), so these mirror
 * the server's own TypeScript types (services/orders.ts, services/menu.ts,
 * routes/orders.ts). Amounts are integer cents and are only ever displayed.
 */

import type { MenuCourse, OrderCourse } from "@sail/shared";
import type { operations } from "@/lib/api/schema";

export type Role = "server" | "cashier" | "manager" | "finance" | "admin";
export type OrderType = "dine_in" | "takeaway" | "pickup" | "delivery";
export type OrderStatus = "open" | "fired" | "ready" | "out_for_delivery" | "completed" | "cancelled";
export type LineStatus = "pending" | "held" | "fired" | "voided";
export type AccessLevel = "everyone" | "cashier" | "manager" | "admin";

export type Station = {
  id: string;
  outlet_id: string;
  name: string;
  brand_id: string | null;
  layout_id: string | null;
  pay_before_firing: boolean;
  seats_enabled: boolean;
  home: "floor" | "takeaway";
  receipt_printer_id: string | null;
  text_size: string;
  /** Seconds without a touch before the station locks; 0 locks after each order; null follows the register's limit. */
  auto_lock_seconds: number | null;
  /** `display`: a kitchen display (the /kds screen); `customer`: a customer display (/customer). Neither is a POS. */
  kind: "pos" | "display" | "customer";
  display_destination_ids: string[];
  /** The POS station a customer display shows. */
  shows_station_id: string | null;
  paired: boolean;
  device_label: string | null;
  archived: boolean;
};

export type Staff = { id: string; name: string; initials: string | null; role: Role };

export type SessionStart = { session_token: string; staff: Staff; station: Station; expires_in_seconds: number };

export type Outlet = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  hours: Record<string, unknown[][]>;
  service_theme_from: string | null;
};

/** The merchant settings the station reads: currency, zone and locale for every figure, and the cash it counts. */
export type MerchantSettings = {
  tax_mode: "inclusive" | "exclusive";
  currency: string;
  /** Decimal places of the currency's minor unit (JPY 0, EUR 2, KWD 3). */
  currency_exponent: number;
  timezone: string;
  /** BCP 47. */
  locale: string;
  cash_rounding_increment: number | null;
  /** Notes and coins in minor units, largest first; may be empty. */
  cash_denominations: number[];
  /** Closing a shift more than this many minor units out needs a reason. */
  cash_variance_threshold: number;
  /** The pay screen offers a tip. */
  tips_enabled: boolean;
  /** Kitchen display: a ticket's elapsed time turns amber, then red, after these many minutes. */
  kitchen_warn_minutes: number;
  kitchen_late_minutes: number;
};
export type Merchant = { id: string; name: string; settings: MerchantSettings; /** The server suggests Singapore addresses (addresses.search). */ address_lookup: boolean };

export type ChannelLink = { id: string; channel: "pos" | "scan_to_order"; outlet_id: string; brand_id: string; menu_id: string; enabled: boolean };

export type CompiledProduct = {
  id: string;
  name: string;
  kitchen_name: string | null;
  sku: string | null;
  description: string | null;
  price: number;
  prices_by_order_type: Partial<Record<OrderType, number>>;
  category_id: string | null;
  parent_category_id: string | null;
  tags: string[];
  /** Allergen codes from the shared list, in its order. */
  allergens: string[];
  /** The course a new line of it takes on a dine-in order (its own, else its menu section's); absent while courses are off. */
  default_course_no?: number | null;
  has_deposit: boolean;
  tax_class_id: string;
  open_price: boolean;
  modifier_groups: string[];
  available_now: boolean;
  unavailable_reason: string | null;
  sold_out: boolean;
  sold_out_until: string | null;
  cap_remaining: number | null;
  /** The product's photo: where to fetch it and its size in pixels. Null when it has none. */
  /** `small_url`: the photo's small copy, which the POS buttons show; null or absent (a photo saved before small copies, or by a client that sent none) and they show the photo itself. */
  image?: { url: string; width: number; height: number; small_url?: string | null } | null;
};

export type CompiledOption = { product_id: string; name: string; price: number; child_group_id: string | null; is_default: boolean; sort: number };
export type CompiledGroup = { id: string; name: string; min_select: number; max_select: number | null; max_per_modifier: number; options: CompiledOption[] };

export type CompiledMenu = {
  channel_link: { id: string; channel: string; outlet_id: string; brand_id: string; menu_id: string };
  brand: { id: string; name: string; accent_color: string | null; logo_url: string | null };
  outlet: { id: string; name: string; phone: string | null };
  menu: { id: string; name: string; sections: { id: string; name: string; parent_id: string | null; sort: number; available_now: boolean; items: { product_id: string; sort: number }[] }[] };
  products: Record<string, CompiledProduct>;
  modifier_groups: Record<string, CompiledGroup>;
  compiled_at: string;
  version: string;
  /** The merchant's courses in serving order; absent while courses are off. */
  courses?: MenuCourse[];
};

export type ProductTile = { id: string; label: string; color: string; access_level: AccessLevel; kind: "product"; product_id: string };
export type FolderTile = { id: string; label: string; color: string; access_level: AccessLevel; kind: "folder"; tiles: ProductTile[] };
export type LayoutTile = ProductTile | FolderTile;
export type LayoutPage = { id: string; name: string; tiles: LayoutTile[] };
/** `show_photos`: the buttons show each product's photo (off by default; absent on the menu's own buttons and older copies). */
export type Layout = { id: string; brand_id: string; name: string; pages: LayoutPage[]; version: number; show_photos?: boolean };

export type TableStatus = "free" | "seated" | "sent" | "bill_requested" | "paid";
export type FloorTable = {
  id: string;
  area_id: string;
  name: string;
  seats: number;
  shape: string;
  x: number;
  y: number;
  w: number;
  h: number;
  status: TableStatus;
  order: { id: string; order_no: string; status: OrderStatus; pax: number | null; opened_at: string; elapsed_seconds: number; total: number; version: number; pending_rounds: number } | null;
  requests_waiting: number;
};
export type FloorDecor = { id: string; area_id: string; kind: "wall" | "bar" | "counter" | "pillar" | "plant"; label: string | null; x: number; y: number; w: number; h: number };
export type FloorSnapshot = {
  outlet_id: string;
  as_of: string;
  business_date: string;
  /** The clock's business day when it was closed early, with when; null otherwise (the register's word, not this device's). */
  day_closed?: { business_date: string; closed_at: string } | null;
  /** The business day to close: the night before the clock's day while it is open and was traded (just after the cutoff), else the clock's. */
  day_to_close?: string;
  /** The night's close while the clock's day has no trading yet: the panel shows it instead of offering the empty day. */
  prior_day_closed?: { business_date: string; closed_at: string } | null;
  areas: { id: string; name: string; sort: number }[];
  tables: FloorTable[];
  /** Shapes (walls, the bar, plants) drawn behind the tables; absent from a register before decor. */
  decor?: FloorDecor[];
  open_orders: number;
  other_orders: { id: string; order_no: string; order_type: OrderType; status: OrderStatus; ready_by: string | null; customer_ref: { name?: string; mobile?: string } | null; total: number; /** Nothing left on the bill and nothing ever paid: cancelled, never collected. Absent from an older register. */ empty?: boolean }[];
};

/** One tax component: `name` is the whole printed label ("VAT 20%"). `taxable` excludes tax in both modes. */
export type TaxBreakdown = { name: string; bps: number; taxable: number; amount: number };
export type TaxAmount = { name: string; bps: number; amount: number };

export type LineAmounts = { base: number; discount: number; net: number; fee: number; tax: number; total: number };
export type SnapshotModifier = { modifier_id: string; product_id: string; name: string; quantity: number; price: number; group_id: string };
export type SnapshotLine = {
  id: string;
  product_id: string;
  name: string;
  kitchen_name: string | null;
  sku: string | null;
  quantity: number;
  unit_price: number;
  /** One item with its options, as the register adds them. */
  unit_amount?: number;
  open_price: number | null;
  modifiers: SnapshotModifier[];
  notes: string | null;
  /** A guest's allergies flagged on the line (allergen codes, sorted). Empty or absent: none. */
  allergy_flags?: string[];
  seat_no: number | null;
  source: string;
  round_id: string | null;
  status: LineStatus;
  /** While the merchant has courses: the line's course, null for none (always null on an order that is not dine-in). */
  course_no?: number | null;
  fire_round: number | null;
  fired_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  amounts: LineAmounts;
  /** amounts.tax by component. */
  taxes: TaxBreakdown[];
  tax_class_id: string;
  tags: string[];
  category_id: string | null;
  sort: number;
  added_by: string | null;
  /** The staff id of who added the line (`added_by` is their name). */
  added_by_id?: string | null;
  /** The line_ids an add with `merge` put on this line: a tap listed here is already counted in its quantity. */
  merged_line_ids?: string[];
  created_at: string;
  /** Client only: the line is on its way to the register and has no amounts yet. */
  optimistic?: boolean;
  /** Client only: the line as the register has it, before this station's adds on the wire raised its quantity. */
  unraised?: SnapshotLine;
};
export type SnapshotAdjustment = {
  id: string;
  rule_key: string;
  rule_version: number;
  name: string;
  kind: "fee" | "discount" | string;
  level: string;
  report_class: string;
  /** Fees only: the class the fee is taxed at, null when untaxed. */
  tax_class_id: string | null;
  total: number;
  tax_total: number;
  capped: boolean;
  frozen: boolean;
  manual_application_id: string | null;
  entered_value: number | null;
  applied_by: string | null;
  approved_by: string | null;
  reason: string | null;
  lines: { line_id: string; amount: number; tax_amount: number }[];
};
export type OrderSnapshot = {
  id: string;
  order_no: string;
  outlet_id: string;
  brand_id: string;
  channel_link_id: string;
  channel: string;
  order_type: OrderType;
  status: OrderStatus;
  version: number;
  table_id: string | null;
  pax: number | null;
  customer_id: string | null;
  customer_ref: { name?: string; mobile?: string } | null;
  delivery_address: string | null;
  delivery_notes: string | null;
  ready_by: string | null;
  notes: string | null;
  station_id: string | null;
  opened_by: { id: string | null; name: string | null };
  business_date: string;
  opened_at: string;
  first_fired_at: string | null;
  ready_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  bill_requested_at: string | null;
  round_count: number;
  pricing_status: "live" | "frozen";
  totals: { tax_mode: "inclusive" | "exclusive"; tax_rounding: "per_line" | "per_rate"; subtotal: number; discount_total: number; fee_total: number; tax_total: number; taxes: TaxBreakdown[]; total: number };
  lines: SnapshotLine[];
  /** While the merchant has courses: a dine-in order's courses with at least one counted line, as the register works them out (`[]` on any other order type). */
  courses?: OrderCourse[];
  adjustments: SnapshotAdjustment[];
  manual_applications: { id: string; rule_key: string; entered_value: number | null; line_ids: string[] | null; applied_by: string | null; approved_by?: string | null; reason: string | null }[];
  checks: CheckSnapshot[];
  paid_total: number;
  balance: number;
};

export type MutationEvent = { id: string; seq: number; type: string; occurredAt: string; businessDate: string };
export type MutationResult = { data: OrderSnapshot; events: MutationEvent[]; warnings: string[] };

export type OutletEvent = {
  id: string;
  seq: number;
  outlet_id: string | null;
  business_date: string;
  occurred_at: string;
  type: string;
  aggregate: { kind: string; id: string; version: number };
  operation_id: string;
  actor: { principal_type?: string; principal_id?: string; role?: string | null; name?: string; station_id?: string };
  approval: Record<string, unknown> | null;
  reason: Record<string, unknown> | null;
  causation_id: string | null;
  correlation_id: string;
  payload?: unknown;
};
export type EventsPage = { data: OutletEvent[]; latest_seq: number; has_more: boolean };

/** Kitchen display tickets (routes/kitchen.ts), typed by the spec. */
export type KitchenTicketsPage = operations["kitchen_tickets.list"]["responses"][200]["content"]["application/json"];
export type KitchenTicket = KitchenTicketsPage["data"][number];
export type KitchenTicketLine = KitchenTicket["lines"][number];
export type AllDayItem = operations["kitchen_tickets.all_day"]["responses"][200]["content"]["application/json"]["data"][number];

/** A pricing rule body (shared PricingRuleSchema) as the register lists it; only the fields the POS shows. */
export type ManualRule = {
  rule_key: string;
  name: string;
  kind: "fee" | "discount";
  calc: "percent" | "fixed_per_order" | "fixed_per_unit";
  value: { type: "fixed"; amount: number } | { type: "open"; min: number; max: number };
  level: "line" | "order";
  min_role: Role;
  override_allowed: boolean;
  reason_required: boolean;
  report_class: string;
};

export type VoidReason = { id: string; name: string; for_refunds: boolean; sort: number; archived: boolean };
export type Customer = { id: string; name: string; mobile: string | null; email: string | null; group_ids: string[]; archived: boolean };
export type OverrideGrant = { override_id: string; action: string; target_id: string; args: Record<string, unknown>; approver: { id: string; name: string | null; role: string }; expires_at: string };

type GrantBody = operations["overrides.grant"]["requestBody"]["content"]["application/json"];
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** What a manager approves: the action, its target and the arguments shown to them, which the protected request repeats exactly. */
export type OverrideSubject = DistributiveOmit<GrantBody, "approver_pin" | "outlet_id">;
/** Permission keys the POS asks managers to approve (shared PERMISSIONS). */
export type OverrideAction = OverrideSubject["action"];

/* ---- v0.7 bills, payments, refunds --------------------- */

export type CheckStatus = "open" | "paid" | "partially_refunded" | "refunded";
export type CheckPayment = {
  id: string;
  tender_type_id: string;
  tender: string;
  is_cash: boolean;
  amount: number;
  rounding_cents: number;
  tendered: number | null;
  change_cents: number;
  tip_cents: number;
  reference: string | null;
  status: string;
  recorded_by: string | null;
  created_at: string;
  /** Why a `reversed` payment was reversed: a reopen of the paid order or a void; null while recorded. */
  reversal?: "reopen" | "void" | null;
  reversed_at?: string | null;
};
/** One line's part of a bill: `share` is "1" or a fraction such as "1/3". */
/** `refunded_quantity`: units of the line already refunded from this bill (registers before tips went back with refunds leave it out). */
export type CheckAllocation = { line_id: string; share: string; base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number; refunded_quantity?: number };
export type CheckSnapshot = {
  id: string;
  index: number;
  label: string;
  status: CheckStatus;
  seat_no: number | null;
  totals: { subtotal: number; discount_total: number; fee_total: number; tax_total: number; taxes: TaxAmount[]; total: number };
  paid_total: number;
  rounding_total: number;
  /** Tips on the bill's recorded payments, from the register. */
  tip_total: number;
  /** What the guest was charged on the bill: amounts, cash rounding and tips, from the register. */
  charged_total: number;
  refunded_total: number;
  balance: number;
  locked: boolean;
  invoice_no: string | null;
  /** Invoices of this bill cancelled by a credit note (a reopen or a void reversed its payment): the bill stays on a re-split. */
  cancelled_invoices?: { id: string; invoice_no: string; credit_note_no: string }[];
  /** Set when the bill's tax carries rounding so the bills add up to the order's tax; the printed bill says the same. */
  tax_note?: string | null;
  allocations: CheckAllocation[];
  payments: CheckPayment[];
};

/** `provider` set: payments are sent to that provider's terminal (`terminal_id`) instead of recorded by hand. */
export type TenderType = { id: string; name: string; is_cash: boolean; opens_drawer: boolean; is_terminal: boolean; requires_approval: boolean; requires_reference: boolean; provider: string | null; terminal_id: string | null; sort: number; archived: boolean };

/** A payment sent to a terminal. The register decides its state; the POS only shows it. */
export type PaymentIntent = {
  id: string;
  order_id: string;
  check_id: string;
  tender_type_id: string;
  amount: number;
  tip_cents: number;
  /** What the terminal asks for: the amount and the tip, from the register. */
  due_cents: number;
  state: "pending" | "approved" | "declined" | "cancelled" | "expired";
  outcome_reason: string | null;
  payment_id: string | null;
  void_requested_at: string | null;
  provider_voided_at: string | null;
  created_at: string;
};

/** The register's figures for one payment (or a dry run): rounding and change are never computed on the iPad. */
export type PaymentFigures = Partial<CheckPayment> & { change_due: number; /** What the guest hands over for this tender: amount, cash rounding and tip. */ due_cents?: number };
export type PaymentResult = MutationResult & { payment: PaymentFigures };

export type RefundRequest = { kind: "full" } | { kind: "lines"; lines: { line_id: string; quantity: number }[] } | { kind: "amount"; amount: number };
export type RefundLineResult = { line_id: string; quantity: number; base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number; adjustments: Record<string, { amount: number; tax: number }> };
/** `amount` is the bill's share given back to this payment; `tip_cents` its tip given back on top (a whole-bill refund only). */
export type RefundTenderResult = { payment_id: string; tender: string; is_cash: boolean; amount: number; rounding_cents: number; tip_cents?: number };
export type RefundablePayment = { payment_id: string; tender: string; is_cash: boolean; amount: number; refunded: number; tip?: number; refunded_tip?: number };
export type RefundQuote = {
  lines: RefundLineResult[];
  totals: { base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number };
  tenders: RefundTenderResult[];
  /** Tips given back on top of `totals.total`. */
  tip?: number;
  /** Cash handed back: cash amounts, rounding and tips. */
  cash_out: number;
  /** Everything handed back on every payment: the total, cash rounding and tips. */
  given_back?: number;
  check_id: string;
  remaining_after: { total: number };
  payments: RefundablePayment[];
};
export type Refund = {
  id: string;
  order_id: string;
  check_id: string;
  kind: string;
  reason: string;
  refunded_by: string | null;
  approved_by: string | null;
  business_date: string;
  totals: { base: number; discount: number; fee: number; tax: number; taxes: TaxAmount[]; total: number };
  refund_receipt_no: string | null;
  credit_note_no: string | null;
  created_at: string;
};
export type RefundResult = MutationResult & { refund: Refund & { quote: RefundQuote } };

export type ReceiptChannel = "qr" | "link" | "email" | "sms";
export type ReceiptSend = { token: string; url: string; delivery_status: string };
export type Invoice = { invoice_no: string; issued_at: string; reused: boolean; pdf_url: string };
export type CreatedJob = { id: string; printer_id: string; printer_name: string; kind: string; copy_no: number; copies: number };

/* ---- v0.6 shifts and reports --------------------------------- */

export type Shift = {
  id: string;
  outlet_id: string;
  station_id: string | null;
  name: string | null;
  status: "open" | "closed";
  business_date: string;
  opened_by: string | null;
  /** Who opened it (staff id; null when not a person). Below Manager, only the opener may close it. */
  opened_by_id?: string | null;
  opened_at: string;
  float_cents: number;
  float_counts: Record<string, number> | null;
  closed_by: string | null;
  closed_at: string | null;
  counted_cash_cents: number | null;
  expected_cash_cents: number | null;
  variance_cents: number | null;
  variance_reason: string | null;
  summary: unknown;
};
export type ZReport = {
  scope: { outlet_id: string; station_id: string | null; business_date: string; shift_id: string | null };
  orders: { count: number; by_type: Record<string, number>; covers: number; open_count: number };
  /** `net` is net sales: items after discounts, without tax and fees, less `refunds` (the refunds' net). `fees` excludes tax; `total` is what was collected before refunds. */
  sales: { gross: number; discounts: number; fees: number; tax: number; taxes: TaxBreakdown[]; refunds: number; net: number; total: number; net_before_refunds?: number; total_after_refunds?: number; tax_in_prices?: number; fees_charged?: number };
  adjustments: { rule_key: string; name: string; kind: string; report_class: string; total: number; count: number }[];
  tenders: { tender_type_id: string; tender: string; is_cash: boolean; terminal?: boolean; count: number; amount: number; rounding: number; tips: number; refunds?: number; reversed?: number; net?: number }[];
  cash: { float: number; cash_payments: number; rounding: number; tips: number; refunds: number; expected: number; counted: number | null; variance: number | null; open_shifts?: { count: number; float: number; expected: number } };
  /** Null on a shift's report: a void is not recorded against a shift. */
  voids: { count: number; quantity: number; value: number } | null;
  /** `net`, `fees`, `tax`, `tips` and `taxes` split the refunded amount; absent on older stored reports. */
  refunds: { count: number; amount: number; net?: number; fees?: number; tax?: number; tips?: number; taxes?: TaxAmount[] };
  tax_due?: TaxAmount[];
  /** How the payments come to the completed sales; the split by open orders arrives with the per-tender figures. */
  reconciliation?: { tenders: number; sales_total: number; paid_on_other_orders: number; paid_elsewhere: number; held_on_open_orders?: number; paid_for_other_orders?: number; beyond_order_totals?: number };
  /** Payments taken here and then reversed (a void, or a reopen): counted in no tender. */
  reversals?: { count: number; amount: number; cash_amount: number; items: { payment_id: string; order_no: string; tender: string; is_cash: boolean; amount: number; reversed_at: string | null; reversed_by: string | null; reason: string | null }[] };
  /** Set when this is a closed day's report as snapshotted at the close. */
  closed?: { closed_at: string; closed_by: string | null } | null;
  /** The last closed business day before this one, so the POS can offer its report. */
  previous_closed_date?: string | null;
  generated_at: string;
};
/** The Z-report a role below Manager gets while a drawer in it is still open (a blind count): no money figure but the floats. */
export type ZReportWithheld = {
  withheld: "open_shift";
  scope: ZReport["scope"];
  orders: ZReport["orders"];
  voids: { count: number; quantity: number };
  refunds: { count: number };
  cash: { float: number; open_shifts: { count: number; float: number } };
  closed?: ZReport["closed"];
  previous_closed_date?: string | null;
  generated_at: string;
};
export type ShiftCloseResult = { data: Shift & { report: ZReport }; events: MutationEvent[]; warnings: string[] };

/* ---- Printing ------------------------------------------------- */

export type PrintJobStatus = "queued" | "claimed" | "printed" | "failed" | "rerouted" | "expired" | string;
export type PrintJob = {
  id: string;
  outlet_id: string;
  printer_id: string;
  kind: string;
  order_id: string | null;
  check_id: string | null;
  status: PrintJobStatus;
  attempts: number;
  copy_no: number;
  copies: number;
  claimed_by: string | null;
  claimed_at: string | null;
  printed_at: string | null;
  last_error: string | null;
  reprint_of: string | null;
  rerouted_to: string | null;
  rerouted_from: string | null;
  created_at: string;
  age_seconds: number;
  text: string;
};
export type Printer = { id: string; outlet_id: string; name: string; role: "kitchen" | "receipt"; station_id: string | null; backup_printer_id: string | null; is_default_kitchen: boolean; supports_status: boolean; archived: boolean };
export type Relay = { id: string; outlet_id: string; name: string; paired: boolean; last_seen_at: string | null; online: boolean; version: string | null; printer_status: Record<string, { ok: boolean; checked_at: string; error?: string }>; archived: boolean };

/* ---- Scan to Order on the POS (Now rail) ------------------ */

export type GuestRound = {
  id: string;
  order_id: string;
  table_id: string;
  status: "pending" | "accepted" | "rejected" | "fired";
  line_ids: string[];
  guest_name: string | null;
  notes: string | null;
  submitted_at: string;
  decided_at: string | null;
  decided_by: string | null;
  reject_reason: string | null;
  table_name: string | null;
  lines: { id: string; product_id?: string; name: string; quantity: number; modifiers: string[]; notes: string | null; allergy_flags?: string[]; status: string; course_no?: number | null }[];
};
export type ServiceRequest = {
  id: string;
  table_id: string;
  order_id: string | null;
  type: string;
  status: "open" | "acknowledged";
  guest_name: string | null;
  created_at: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  table_name: string | null;
};

/** An open table request as a locked station reads it: no guest name, no order. */
export type WaitingServiceRequest = { id: string; table_name: string | null; type: string; created_at: string };

export type StockEntry = { outlet_id: string; product_id: string; sold_out: boolean; sold_out_until: string | null; daily_cap: number | null; cap_remaining: number | null; cap_date: string | null };
