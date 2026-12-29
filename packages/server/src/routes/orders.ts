import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { AllergyFlagsSchema, AmountSchema, foldQuery, canMergeInto, sameAllergens, sortAllergens, CourseNoSchema, MAX_COURSES, toE164, type MergeLine, ORDER_STATUSES, OrderTypeSchema, PERMISSIONS, PricingRuleSchema, isFreezable, localParts, operation, price, registerOperations, roleAtLeast, validateManualApplication, type OrderType, type OperationSpec, type Role } from "@sail/shared";
import { db, markDryRun, settleInvariants, tx } from "../db/client.js";
import { areas, channelLinks, checks, customerGroupMembers, customers, events, floorDecor, guestRounds, kitchenTickets, orderLines, orderManualApplications, orders, outlets, stations, tables, voidReasons } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppContext, AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted } from "../lib/openapi.js";
import { appendEvent, type AppendedEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { foldedLike } from "../lib/search.js";
import { outletVisible, principalRole, type Principal } from "../auth/principal.js";
import { compileMenu } from "../services/menu.js";
import { buildLines, resolveModifiers, type BuiltLine, type LineInput } from "../services/lines.js";
import { assertCourseNo, assertCoursesOn, courseCanSend, courseNamesFor, coursePlan, heldCourseNos, presentedCourseNo, unsentCourseLines } from "../services/courses.js";
import { assertNotWaiting, bumpVersion, getOrderRow, loadSnapshot, lockOrder, nextOrderNo, OPEN_STATUSES, openOrderForTable, orderClosed, paidTotal, pricingContextOf, pricingLineOf, repriceOrder, resolveUnitPrice, tableExists, waitingLineIds, type OrderSnapshot } from "../services/orders.js";
import { asSystem } from "../services/guest.js";
import { orderTaxRates, orderTaxSettings, usedTaxClasses } from "../services/tax.js";
import { assertAdjustmentUnlocked, assertLineUnlocked } from "../services/checks.js";
import { requireRoleOrOverride } from "../services/overrides.js";
import { completeIfPaid, settleWithNothingUnsent } from "../services/payments.js";
import { countOrders, hasBillSql } from "../services/order-counts.js";
import { adoptLegacyMobile, merchantLocale } from "./customers.js";
import { createProposal, toProposal } from "../services/agents.js";
import { activeRules, ruleOrLastVersion } from "../services/pricing-rules.js";
import { releaseDailyCap } from "./catalogue.js";
import { businessDayInputs } from "./org.js";
import { businessDateFor } from "../lib/time.js";
import { businessDayState, businessDayToClose, currentBusinessDate } from "../services/business-day.js";

const op = (o: Partial<OperationSpec> & { op: string; summary: string; description: string }): OperationSpec => ({ tier: "T1", minRole: "server", overrideAllowed: false, reasonRequired: false, dryRun: true, principals: ["staff", "agent"], emits: [], mcp: { expose: true, toolsets: ["pos.order"] }, ...o });

registerOperations({
  "orders.open": op({ op: "orders.open", summary: "Open an order", description: "Opens an order of one type (dine-in with a table and pax; takeaway with an optional name; pickup with a customer reference and ready-by; delivery with address). Returns the priced snapshot. At most one open dine-in order per table.", emits: ["order.opened"] }),
  "orders.get": op({ op: "orders.get", summary: "Get an order snapshot", description: "The priced order: lines, adjustments, totals, checks, payments and balance. Amounts come from the register; never recompute them. While the merchant has course names, each line has `course_no` and a dine-in order has `courses` (`OrderCourse` in @sail/shared: `state`, `fired_at`, `ready_at` and `counts`). A course's `sent` and `ready` states, its counts and `ready_at` follow the kitchen display, so they change on `kitchen_ticket.bumped`, `kitchen_ticket.recalled` and `order.kitchen_progress` without a new order version (a bump or recall changes the version only when it moves the order between fired and ready): a client that shows courses refetches the order on those events.", tier: "T0", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read"] } }),
  "orders.list": op({ op: "orders.list", summary: "List orders", description: "Orders of an outlet by status, type, table, business date or search; takeaway/pickup/delivery sorted by ready-by. `business_date_from` and `business_date_to` select an inclusive range of business dates (either may be left out; `business_date_from` must not be after `business_date_to`) and list the newest first, so a range larger than `limit` drops its oldest orders. `include_open=true` with a `business_date` also lists the orders still open from any other day, before that day's own. `counts=true` adds `counts` over every order the filters match, however many `limit` leaves out: `orders`, `open` (empty ones too), and `completed` and `covers` as the reports count them (completed orders that are not empty).", tier: "T0", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "reports"] } }),
  "orders.quote": op({ op: "orders.quote", summary: "Quote an order with the full pricing trace", description: "Re-runs the pricing pipeline on the order's current lines (optionally with hypothetical extra lines) and returns totals with every step. Pure: writes nothing. An extra line's `course_no` is checked as lines.add checks it (400, `details.reason` `courses_off`, `no_such_course` or `not_dine_in`) and never changes a price.", tier: "T0", dryRun: false, principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read"] } }),
  "orders.update_details": op({ op: "orders.update_details", summary: "Update order details", description: "Pax, customer reference, ready-by, delivery address, notes. Fields must be valid for the order type.", emits: ["order.details_updated"] }),
  "orders.change_type": op({ op: "orders.change_type", summary: "Change the order type", description: "Re-prices with the new type's prices and fees. Blocked after the first payment.", emits: ["order.type_changed", "order.repriced"] }),
  "orders.attach_customer": op({ op: "orders.attach_customer", summary: "Attach a customer", description: "Customer-group conditions re-evaluate; frozen order-level results stay frozen.", emits: ["order.customer_attached", "order.repriced"] }),
  "orders.detach_customer": op({ op: "orders.detach_customer", summary: "Detach the customer", description: "Removes the customer; group discounts re-evaluate. Clears the order's name, and the kitchen tickets' name, only when attach put it there (the name is still the customer's and no mobile was typed); a typed name stays, and a pickup or delivery order keeps its name. With no customer attached it changes nothing.", emits: ["order.customer_detached", "order.repriced"] }),
  "orders.move_table": op({ op: "orders.move_table", summary: "Move an order to another table", description: "The target table must have no open order. The order's kitchen tickets show the new table.", emits: ["order.moved"] }),
  "orders.fire": op({ op: "orders.fire", summary: "Send lines to the kitchen", description: "Fires the given lines (default: every pending, unheld line). Creates one print job per target printer in the same transaction. On a pay-before-firing station, blocked until the balance is 0. A dine-in or takeaway order already paid in full completes when its last item is sent, by the same rule as a payment that settles a sent order; a ready order sent another round is back to fired. By course (dine-in, while the merchant has course names; not with line_ids or include_held): `course_no` sends that course's unsent lines, pending or held, with every pending line that has no course, and is refused when the course has nothing to send (409 `state_conflict` with `details: { reason: \"nothing_to_send\", course_no }`). `hold_later` sends `course_no`, or with none the next course, the same way, and holds the pending lines of every later course, in the same transaction; pending lines of an earlier course are left as they are. The next course is the lowest course with a pending line (`nextCourseNo` in @sail/shared): a course with only held lines is never next and goes out only when it is named. With no course pending, `hold_later` sends only the pending lines with no course, so a repeat sends nothing new. A POS should always send `course_no` with `hold_later`, the course its screen shows, so the register sends that course even if another device changed the order meanwhile. Any send with nothing to send is refused with 409 `state_conflict` and `details.reason: \"nothing_to_send\"` (with `course_no`, null when none, on a send by course): the send it repeats is done, and a queue may drop it. On an order that is not dine-in, `course_no` is refused and `hold_later` does nothing. Course refusals are 400 `validation` with `details.reason`: `courses_off` (the merchant has no course names), `no_such_course` (a number beyond its list) or `not_dine_in` (a course on an order that is not dine-in). A guest's QR round waiting for staff is never sent: `include_held` leaves its lines, and `line_ids` naming one is refused (409 `state_conflict`, `details.waiting_round`).", tier: "T2", emits: ["order.fired", "course.held", "print_job.created", "order.completed"], mcp: { expose: true, toolsets: ["pos.order", "kitchen"] } }),
  "orders.mark_ready": op({ op: "orders.mark_ready", summary: "Mark an order ready", description: "From fired to ready (pickup and delivery lists).", emits: ["order.status_changed"], mcp: { expose: true, toolsets: ["pos.order", "kitchen"] } }),
  "orders.mark_out_for_delivery": op({ op: "orders.mark_out_for_delivery", summary: "Mark a delivery order out for delivery", description: "Delivery orders only, from ready.", emits: ["order.status_changed"] }),
  "orders.cancel": op({ op: "orders.cancel", summary: "Cancel an order", description: "Only with no payments and no fired lines (void fired lines first, which needs Manager+). Releases daily caps.", tier: "T2", reasonRequired: true, emits: ["order.cancelled"] }),
  "lines.add": op({ op: "lines.add", summary: "Add lines to an order", description: "All-or-nothing: every line must be on the channel's menu, available, not sold out, within its daily cap, and have valid modifiers (min/max, nesting to 2 levels). Open prices need Manager+ (or an override). A dine-in line takes a course: the one given, else the product's default course, else its menu section's, else none. Course refusals are 400 `validation` with `details.reason`: `courses_off` (the merchant has no course names), `no_such_course` (a number beyond its list) or `not_dine_in` (a course on an order that is not dine-in). A line whose course already has a held unsent line (a guest's QR round waiting for staff aside) starts held with it, unless the line says `hold`. The lines of one request are taken in order: a line held earlier in the same request counts. With `merge` (the POS sends it), a line that is the same item as an unsent line already on the order raises that line's quantity (`line.updated`) instead of adding one, and `merged` in the reply names the line it joined; the daily cap is taken as for a new line. Returns the re-priced snapshot.", emits: ["line.added", "line.updated", "order.repriced"] }),
  "lines.update": op({ op: "lines.update", summary: "Update an unsent line", description: "Quantity, notes, allergy flags, seat, course, hold/unhold or modifiers on a line that has not been sent to the kitchen: a sent line is refused with 409 `state_conflict`, \"A sent line cannot be changed\" and `details.reason: \"line_sent\"`. Course refusals are 400 `validation` with `details.reason`: `courses_off` (the merchant has no course names), `no_such_course` (a number beyond its list) or `not_dine_in` (a course on an order that is not dine-in). A pending line moved into a course that already has a held unsent line is held with it, unless the request says `hold`; a held line moved out keeps its status. Caps are re-checked on a quantity increase. An item of a guest's QR order waiting for staff is refused (409 `state_conflict`, `details.waiting_round`): accept or reject the QR order first.", emits: ["line.updated", "order.repriced"] }),
  "courses.hold": op({ op: "courses.hold", summary: "Hold a course", description: "Holds every pending line of one course of a dine-in order, all or none: the next plain send leaves them. A sent line is never held. Nothing to hold returns the order unchanged, with no event. A guest's QR round waiting for staff is not touched. Held lines stay on the bill and still stop the order completing. Refused (400 `validation`) while the merchant has no course names (`details.reason: \"courses_off\"`), for a number beyond its list (`no_such_course`) and on an order that is not dine-in (`not_dine_in`).", emits: ["course.held", "order.repriced"] }),
  "courses.release": op({ op: "courses.release", summary: "Release a held course", description: "Puts every held line of one course of a dine-in order back to pending, all or none, without sending them (orders.fire with course_no sends a held course). Nothing held returns the order unchanged, with no event. A guest's QR round waiting for staff is not touched. Refused as courses.hold is, with the same `details.reason` (`courses_off`, `no_such_course` or `not_dine_in`).", emits: ["course.released", "order.repriced"] }),
  "lines.void": op({ op: "lines.void", summary: "Remove or void a line", description: "Before sending: Server+, no reason needed, and the daily cap is released. After sending: a reason is required (400 `validation` without one), Manager+ or a manager override, and a void ticket prints to the printers that got the item. Not on a line whose bill has a payment. Not on an item of a guest's QR order waiting for staff (409 `state_conflict`, `details.waiting_round`): reject the QR order to remove its items, or accept it first. Removing the last unsent (pending or held) line settles an order that waited only for it: paid in full, a dine-in or takeaway order completes (`order.completed`), as sending its last item would; else, once every display ticket it sent is bumped, it turns ready (`order.status_changed`), as the last bump would.", tier: "T1", overrideAllowed: true, reasonRequired: true, reasonRequiredWhen: "to void a sent line", emits: ["line.voided", "order.repriced", "print_job.created", "order.completed", "order.status_changed"] }),
  "adjustments.apply_manual": op({ op: "adjustments.apply_manual", summary: "Apply a manual pricing rule", description: "Applies a manual discount or waiver (for example staff meal, % off item, service-charge waiver) with its entered value and lines. The rule's own minimum role, override and reason settings apply. Automatic rules never need applying. `line_ids` naming an item of a guest's QR order waiting for staff is refused (409 `state_conflict`, `details.waiting_round`).", tier: "T2", overrideAllowed: true, emits: ["adjustment.applied", "order.repriced"] }),
  "adjustments.remove": op({ op: "adjustments.remove", summary: "Remove a manual pricing rule from an order", description: "Blocked when the adjustment is frozen by a payment.", tier: "T2", emits: ["adjustment.removed", "order.repriced"] }),
  "floor.snapshot": op({ op: "floor.snapshot", summary: "Floor plan snapshot", description: "Areas and tables with live status (free, seated, sent, bill requested, paid), pax, elapsed time, pending QR rounds and table requests; the areas' decor shapes (walls, the bar, plants: a plant is round, the others rectangles), drawn behind the tables; the business date new orders are dated on, `day_closed` once the clock's business day was closed early; `day_to_close`, the business day a close with no date closes (the day just before the clock's while it is not closed and was traded, else the clock's); and `prior_day_closed`, the close of that day before while the clock's day has no trading yet and is not closed. Traded: a payment, a refund, an order not cancelled with nothing sent, or a shift: for the day before the clock's any shift of it, open or closed, so a night with only a drawer opened and counted is offered; for the clock's day only a shift still open. Each of `other_orders` (orders away from the tables) says `empty` when nothing is left on its bill and no payment or refund was ever recorded: such an order is cancelled, never completed.", tier: "T0", dryRun: false, principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read"] } }),
});

/* ---- Schemas ----------------------------------------------------------- */

const CustomerRef = untrusted(z.object({ name: z.string().max(80).optional(), mobile: z.string().max(30).optional() }));
const Mutation = z.object({ expected_version: z.number().int().min(0).max(2_147_483_647).optional(), dry_run: z.boolean().optional(), override_id: z.uuid().optional() });
const OpenBody = Mutation.extend({
  order_id: z.uuid(),
  order_type: OrderTypeSchema,
  outlet_id: z.uuid().optional(),
  brand_id: z.uuid().optional(),
  table_id: z.uuid().optional(),
  pax: z.number().int().min(1).max(99).optional(),
  customer_id: z.uuid().optional(),
  customer_ref: CustomerRef.optional(),
  delivery_address: untrusted(z.string().max(400).optional()),
  delivery_notes: untrusted(z.string().max(400).optional()),
  ready_by: z.iso.datetime().optional(),
  notes: untrusted(z.string().max(400).optional()),
  takeaway_ref: untrusted(z.string().max(40).optional(), "customer_ref"),
});
const DetailsBody = Mutation.extend({ pax: z.number().int().min(1).max(99).nullable().optional(), customer_ref: CustomerRef.nullable().optional(), delivery_address: untrusted(z.string().max(400).nullable().optional()), delivery_notes: untrusted(z.string().max(400).nullable().optional()), ready_by: z.iso.datetime().nullable().optional(), notes: untrusted(z.string().max(400).nullable().optional()) });
const MAX_LINE_QUANTITY = 999;
const LineAllergyFlags = AllergyFlagsSchema.describe("A guest's allergies flagged on the line, for the kitchen: codes from the allergen list (`gluten`, `peanuts`, `milk`, ...), in any order; a code sent twice is kept once. Shown on the kitchen display and the printed kitchen ticket. Left out or empty: none. A line with other flags is another item for `merge`.");
const LineInputSchema = z.object({
  line_id: z.uuid(),
  product_id: z.uuid(),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  modifiers: z.array(z.object({ group_id: z.uuid(), product_id: z.uuid(), quantity: z.number().int().min(1).max(99).optional() })).max(40).optional(),
  notes: untrusted(z.string().max(200).nullable().optional()),
  allergy_flags: LineAllergyFlags.optional(),
  seat_no: z.number().int().min(1).max(99).nullable().optional(),
  course_no: CourseNoSchema.nullable().optional().describe("Dine-in only, while the merchant has course names. Left out: the product's default course, else its menu section's, else none. Null: no course."),
  hold: z.boolean().optional(),
  open_price: AmountSchema.nullable().optional(),
});
const SnapshotSchema = z.record(z.string(), z.unknown());
const OrderCountsSchema = z.object({ orders: z.number().int(), open: z.number().int(), completed: z.number().int(), covers: z.number().int() });
const OrderMutationResponse = z.object({ data: SnapshotSchema, events: z.array(z.object({ id: z.string(), seq: z.number().int(), type: z.string(), occurredAt: z.string(), businessDate: z.string() })), warnings: z.array(z.string()) });
const LinesAddResponse = OrderMutationResponse.extend({ merged: z.record(z.string(), z.uuid()).optional().describe("With `merge`: each requested `line_id` that joined another line, and the line it joined. A line_id not named here is a new line.") });

/* ---- Helpers ------------------------------------------------------------ */

/** A line row, or a line about to be added, as `canMergeInto` sees it. */
function mergeView(l: BuiltLine | typeof orderLines.$inferSelect): MergeLine {
  return { id: l.id, product_id: l.productId, status: l.status ?? "pending", seat_no: l.seatNo, course_no: l.courseNo, notes: l.notes, allergy_flags: l.allergyFlags, open_price: l.openPrice, added_by_id: l.addedBy, round_id: l.roundId, unit_price: l.unitPrice, modifiers: l.modifiers };
}

/**
 * The requested line_ids already added to this order: as a line of their own (its line.added event, less what merged into
 * it) or merged into another line (the `merged` entry on that line's event; `into` is the line). A row of the order with
 * no event to say what it was added as is still a repeat, with no quantity to match.
 */
async function priorAdds(orderId: string, requested: string[]): Promise<Map<string, { productId: string; quantity: number; allergyFlags: string[]; into: string | null }>> {
  const ids = sql.join(requested.map((r) => sql`${r}`), sql`, `);
  const found = await db()
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(and(eq(events.aggregateKind, "order"), eq(events.aggregateId, orderId), inArray(events.type, ["line.added", "line.updated"]), sql`((${events.type} = 'line.added' and ${events.payload}->>'line_id' in (${ids})) or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(${events.payload}->'merged') = 'array' then ${events.payload}->'merged' else '[]'::jsonb end) m where m->>'line_id' in (${ids})))`));
  const out = new Map<string, { productId: string; quantity: number; allergyFlags: string[]; into: string | null }>();
  for (const { type, payload } of found) {
    // The flags a line was added with are on its event (left out when none), and on each merged entry.
    const ev = payload as { line_id: string; product_id?: string; quantity: number; allergy_flags?: string[]; merged?: { line_id: string; product_id: string; quantity: number; allergy_flags?: string[] }[] };
    const merged = Array.isArray(ev.merged) ? ev.merged : [];
    if (type === "line.added" && requested.includes(ev.line_id)) out.set(ev.line_id, { productId: ev.product_id!, quantity: ev.quantity - merged.reduce((n, m) => n + m.quantity, 0), allergyFlags: ev.allergy_flags ?? [], into: null });
    for (const m of merged) if (requested.includes(m.line_id)) out.set(m.line_id, { productId: m.product_id, quantity: m.quantity, allergyFlags: m.allergy_flags ?? [], into: ev.line_id });
  }
  const rows = await db().select({ id: orderLines.id, productId: orderLines.productId }).from(orderLines).where(and(eq(orderLines.orderId, orderId), inArray(orderLines.id, requested)));
  for (const r of rows) if (!out.has(r.id)) out.set(r.id, { productId: r.productId, quantity: -1, allergyFlags: [], into: null });
  return out;
}

type Ctx = AppContext;

async function outletContext(p: Principal, body: { outlet_id?: string; brand_id?: string }) {
  if (p.type === "station" || (p.type === "staff" && p.stationId)) {
    const stationId = p.type === "station" ? p.stationId : p.stationId!;
    const [st] = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
    if (!st) throw AppError.notFound("station", stationId);
    // A station takes orders at its own outlet only: another outlet in the body is refused, not quietly replaced.
    if (body.outlet_id && body.outlet_id !== st.outletId) throw AppError.validation("outlet_id is not this station's outlet", { remedy: "Leave outlet_id out on a station; the order opens at the station's outlet." });
    return { outletId: st.outletId, brandId: await outletBrand(st.outletId, body.brand_id), stationId: st.id, station: st };
  }
  if (!body.outlet_id) throw AppError.validation("outlet_id is required when not on a station");
  if (!(await outletVisible(p, body.outlet_id))) throw AppError.notFound("outlet", body.outlet_id);
  return { outletId: body.outlet_id, brandId: await outletBrand(body.outlet_id, body.brand_id), stationId: null, station: null };
}

/** An order is on its outlet's brand. brand_id may be left out; a brand that is not the outlet's is refused, never replaced. */
async function outletBrand(outletId: string, asked: string | undefined): Promise<string> {
  const [outlet] = await db().select({ brandId: outlets.brandId }).from(outlets).where(eq(outlets.id, outletId)).limit(1);
  if (!outlet) throw AppError.notFound("outlet", outletId);
  if (asked && asked !== outlet.brandId) throw AppError.validation("brand_id is not this outlet's brand", { remedy: "Leave brand_id out; the order opens under the outlet's brand.", details: { field: "brand_id" } });
  return outlet.brandId;
}

function validateTypeFields(orderType: OrderType, o: { tableId?: string | null; pax?: number | null; customerRef?: { name?: string; mobile?: string } | null; deliveryAddress?: string | null; readyBy?: Date | null }) {
  if (orderType === "dine_in" && !o.tableId) throw AppError.validation("Dine-in orders need a table", { remedy: "Choose a table on the floor plan." });
  if (orderType !== "dine_in" && o.tableId) throw AppError.validation(`${orderType} orders cannot have a table`);
  if ((orderType === "pickup" || orderType === "delivery") && !(o.customerRef?.name || o.customerRef?.mobile)) throw AppError.validation(`${orderType} orders need a customer name or mobile`, { remedy: "Enter the customer's name or mobile number." });
  if (orderType === "delivery" && !o.deliveryAddress) throw AppError.validation("Delivery orders need a delivery address");
}

async function emit(c: Ctx, p: Principal, order: { merchantId: string; outletId: string; id: string; version: number }, type: string, payload: unknown, extra: { approval?: { override_id?: string; approver_id: string; approver_name?: string } | null; reason?: { id?: string; text?: string } | null } = {}): Promise<AppendedEvent> {
  return appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type, aggregate: { kind: "order", id: order.id, version: order.version }, operationId: c.get("operationId"), payload, approval: extra.approval ?? null, reason: extra.reason ?? null, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: await businessDayInputs(order.merchantId, order.outletId) }, p);
}

/** An event to append once the heavy work is done (see `finish`); a thunk may also run side work (print jobs) and return null. */
type PendingEvent = () => Promise<AppendedEvent | null>;

/**
 * Reprice, bump the version, load the snapshot, then append the mutation's
 * events and `order.repriced`. Events go last on purpose: the first event of a
 * transaction locks the outlet's sequence counter until commit, and every other
 * writer at the outlet waits on it, so the critical section is kept to the
 * appends themselves rather than the whole re-price and snapshot.
 */
/**
 * Pickup and delivery orders create or match a customer from their reference (name and mobile): on opening, and when an
 * order becomes one or is given a mobile later (final review B-P9). An existing customer with that mobile keeps its name.
 */
async function customerFromRef(merchantId: string, ref: { name?: string; mobile?: string }): Promise<string | null> {
  if (!ref.mobile) return null;
  const locale = await merchantLocale(merchantId);
  const mobile = toE164(ref.mobile, locale);
  await adoptLegacyMobile(merchantId, mobile, locale);
  const [cust] = await db()
    .insert(customers)
    .values({ merchantId, name: ref.name ?? mobile, mobile })
    .onConflictDoUpdate({ target: [customers.merchantId, customers.mobile], set: { updatedAt: new Date() } })
    .returning({ id: customers.id, archivedAt: customers.archivedAt });
  return cust && !cust.archivedAt ? cust.id : null;
}

/**
 * `settle` runs once the order is repriced, before its version and snapshot: a write whose effect depends on the new
 * totals (the last unsent line removed, `settleWithNothingUnsent`). Its events follow the mutation's own.
 */
async function finish(c: Ctx, p: Principal, orderId: string, pending: PendingEvent[], warnings: string[] = [], settle?: () => Promise<PendingEvent[]>, extra: Record<string, unknown> = {}): Promise<Response> {
  const result = await repriceOrder(orderId);
  if (settle) pending = [...pending, ...(await settle())];
  const version = await bumpVersion(orderId);
  const o = { ...(await loadSnapshot(orderId)), version };
  await settleInvariants();
  const events: AppendedEvent[] = [];
  for (const fn of pending) {
    const ev = await fn();
    if (ev) events.push(ev);
  }
  events.push(await emit(c, p, { merchantId: p.merchantId, outletId: o.outlet_id, id: orderId, version }, "order.repriced", { totals: result.totals, adjustments: result.adjustments.map((a) => ({ rule_key: a.rule_id, total: a.total })) }));
  const payload = { data: o, events, warnings: [...warnings, ...result.warnings], ...extra };
  return c.json(payload, 200);
}

function dryRunFrom(c: Ctx, body: { dry_run?: boolean }) {
  if (body.dry_run) {
    markDryRun();
    c.set("dryRun", true);
  }
}

/**
 * A line that shares an order-level discount or fee frozen at the first payment keeps its size: the frozen share was
 * worked out on the whole line, so on a smaller one a half-price bill discount would take the line whole (and a
 * service charge would charge for what was taken off). Voiding the whole line is fine, since its share goes with it.
 */
function assertNoFrozenShare(o: typeof orders.$inferSelect, lineId: string) {
  if (!o.pricingFrozenAt) return;
  const shares = (o.frozenAdjustments ?? []).some((f) => (f as { lines?: { line_id: string }[] }).lines?.some((l) => l.line_id === lineId));
  if (shares) throw AppError.invariant("pricing_frozen", "This item shares an order-level discount or fee that was fixed when the first bill was paid, so it cannot be made smaller", "Void the whole line and add the right quantity again, or refund after payment.");
}

async function todayFor(merchantId: string, outletId: string) {
  const bd = await businessDayInputs(merchantId, outletId);
  return businessDateFor(new Date(), bd.cutoff, bd.timeZone);
}

/** The events of `settleWithNothingUnsent`: `order.completed`, or `order.status_changed` from fired to ready. */
function settledEvents(c: Ctx, p: Principal, o: typeof orders.$inferSelect, settled: "completed" | "ready" | null): PendingEvent[] {
  if (settled === "completed") return [() => emit(c, p, o, "order.completed", { order_no: o.orderNo })];
  if (settled === "ready") return [() => emit(c, p, o, "order.status_changed", { from: "fired", to: "ready", note: null })];
  return [];
}

/* ---- Routes -------------------------------------------------------------- */

/**
 * `details.reason` of a send refused because there is nothing to send (by course or plain): the send it repeats is
 * already done, so an offline queue may drop it. Other state conflicts carry no reason.
 */
const NOTHING_TO_SEND = "nothing_to_send";

export function orderRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "orders.open", method: "post", path: "/v1/orders", tags: ["orders"], request: { body: jsonBody(OpenBody) }, responses: { 201: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const ctx = await outletContext(p, b);
    const [link] = await db().select().from(channelLinks).where(and(eq(channelLinks.channel, "pos"), eq(channelLinks.outletId, ctx.outletId), eq(channelLinks.brandId, ctx.brandId), eq(channelLinks.enabled, true))).limit(1);
    if (!link) throw AppError.invariant("channel_link_missing", "This outlet has no POS menu for the brand", "Add a POS channel link for the outlet and brand in the back office.");
    const readyBy = b.ready_by ? new Date(b.ready_by) : null;
    const customerRef = b.customer_ref ?? (b.takeaway_ref ? { name: b.takeaway_ref } : null);
    validateTypeFields(b.order_type, { tableId: b.table_id, pax: b.pax, customerRef, deliveryAddress: b.delivery_address, readyBy });
    if (b.table_id) {
      if (!(await tableExists(b.table_id, ctx.outletId))) throw AppError.notFound("table", b.table_id);
      const existing = await openOrderForTable(b.table_id);
      if (existing) throw AppError.state("This table already has an open order", ["open the existing order"], "Tap the table to open its order, or move that order first.");
    }
    let customerId = b.customer_id ?? null;
    if (!customerId && customerRef?.mobile) customerId = await customerFromRef(p.merchantId, customerRef);
    const tax = await orderTaxSettings(p.merchantId, ctx.outletId);
    const now = new Date();
    const orderNo = await nextOrderNo(ctx.outletId, p.merchantId, "pos");
    const [row] = await db()
      .insert(orders)
      .values({
        id: b.order_id,
        merchantId: p.merchantId,
        outletId: ctx.outletId,
        brandId: ctx.brandId,
        channelLinkId: link.id,
        channel: "pos",
        orderType: b.order_type,
        orderNo,
        tableId: b.table_id ?? null,
        pax: b.pax ?? null,
        customerId,
        customerRef,
        deliveryAddress: b.delivery_address ?? null,
        deliveryNotes: b.delivery_notes ?? null,
        readyBy,
        notes: b.notes ?? null,
        stationId: ctx.stationId,
        openedBy: p.type === "staff" ? p.id : null,
        openedByName: "name" in p ? p.name : null,
        businessDate: await currentBusinessDate(p.merchantId, ctx.outletId, now),
        taxMode: tax.taxMode,
        taxRounding: tax.taxRounding,
        taxRates: tax.taxRates,
        openedAt: now,
      })
      .returning();
    await recordAudit(p, { action: "orders.open", targetKind: "order", targetId: row!.id, outletId: ctx.outletId, details: { order_no: orderNo, order_type: b.order_type } });
    const res = await finish(c, p, row!.id, [() => emit(c, p, row!, "order.opened", { order_no: orderNo, order_type: b.order_type, table_id: b.table_id ?? null, pax: b.pax ?? null, customer_ref: customerRef })]);
    return new Response(res.body, { status: 201, headers: res.headers });
  });

  defineOp(app, { op: "orders.get", method: "get", path: "/v1/orders/{id}", tags: ["orders"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(SnapshotSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const snap = await loadSnapshot(id);
    c.header("etag", `"${snap.version}"`);
    return c.json({ data: snap }, 200);
  });

  defineOp(
    app,
    {
      op: "orders.list",
      method: "get",
      path: "/v1/outlets/{id}/orders",
      tags: ["orders"],
      request: { params: z.object({ id: z.uuid() }), query: z.object({ status: z.string().optional(), order_type: OrderTypeSchema.optional(), business_date: z.string().optional(), business_date_from: z.iso.date().optional(), business_date_to: z.iso.date().optional(), table_id: z.uuid().optional(), open_only: z.enum(["true", "false"]).optional(), include_open: z.enum(["true", "false"]).optional().describe("With `business_date`: also the orders still open from any other day, listed first."), counts: z.enum(["true", "false"]).optional().describe("Adds `counts` over every order the filters match, whatever the limit."), q: z.string().optional().describe("Any part of the order number or the customer's name or mobile. Accents and case are ignored."), limit: z.coerce.number().int().min(1).max(500).default(200) }) },
      responses: { 200: jsonResponse(listResponse(SnapshotSchema).extend({ counts: OrderCountsSchema.optional() })), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const q = c.req.valid("query");
      if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
      if (q.business_date_from && q.business_date_to && q.business_date_from > q.business_date_to) throw AppError.validation("business_date_from is after business_date_to", { remedy: "Send a from date on or before the to date." });
      const ranged = q.business_date_from !== undefined || q.business_date_to !== undefined;
      const conds: SQL[] = [eq(orders.outletId, id)];
      if (q.status) conds.push(inArray(orders.status, q.status.split(",").filter((s) => (ORDER_STATUSES as readonly string[]).includes(s)) as (typeof ORDER_STATUSES)[number][]));
      if (q.open_only === "true") conds.push(inArray(orders.status, [...OPEN_STATUSES]));
      if (q.order_type) conds.push(eq(orders.orderType, q.order_type));
      const withOpen = q.business_date !== undefined && q.include_open === "true";
      if (q.business_date) conds.push(withOpen ? or(eq(orders.businessDate, q.business_date), inArray(orders.status, [...OPEN_STATUSES]))! : eq(orders.businessDate, q.business_date));
      if (q.business_date_from) conds.push(gte(orders.businessDate, q.business_date_from));
      if (q.business_date_to) conds.push(lte(orders.businessDate, q.business_date_to));
      if (q.table_id) conds.push(eq(orders.tableId, q.table_id));
      const typed = foldQuery(q.q ?? "");
      // The values the order shows (customer_ref is { name?, mobile? }), not its keys.
      if (typed) conds.push(or(foldedLike(orders.orderNo, typed), foldedLike(sql`${orders.customerRef}->>'name'`, typed), foldedLike(sql`${orders.customerRef}->>'mobile'`, typed))!);
      const rows = await db()
        .select({ id: orders.id })
        .from(orders)
        .where(and(...conds))
        // A range is history: newest first, so the limit drops the oldest. Otherwise the live order, by ready-by.
        .orderBy(...(ranged ? [desc(orders.businessDate), desc(orders.openedAt), desc(orders.id)] : [...(withOpen ? [sql`${orders.businessDate} = ${q.business_date}`] : []), sql`${orders.readyBy} asc nulls last`, desc(orders.openedAt)]))
        .limit(q.limit);
      const snaps: OrderSnapshot[] = [];
      for (const r of rows) snaps.push(await loadSnapshot(r.id));
      return c.json({ data: snaps, next_cursor: null, ...(q.counts === "true" ? { counts: await countOrders(and(...conds)!) } : {}) }, 200);
    },
  );

  defineOp(app, { op: "orders.quote", method: "post", path: "/v1/orders/{id}/quote", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ extra_lines: z.array(LineInputSchema).optional() })) }, responses: { 200: jsonResponse(dataResponse(z.object({ snapshot: SnapshotSchema, pricing: z.record(z.string(), z.unknown()) }))), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    // A quote is a read: it must not take the order's row lock and hold up the stations editing it.
    const snap = await loadSnapshot(id);
    const o = await getOrderRow(id);
    const lines = await db().select().from(orderLines).where(and(eq(orderLines.orderId, id), sql`${orderLines.status} <> 'voided'`));
    const extra = b.extra_lines?.length ? await buildLines(await compileMenu(o.channelLinkId, new Date()), b.extra_lines as LineInput[], { orderType: o.orderType, outletId: o.outletId, today: await todayFor(o.merchantId, o.outletId), source: "pos", addedBy: null, addedByName: null, allowOpenPrice: true, startSort: 0 }) : [];
    const apps = await db().select().from(orderManualApplications).where(and(eq(orderManualApplications.orderId, id), isNull(orderManualApplications.removedAt)));
    const groupIds = o.customerId ? (await db().select({ g: customerGroupMembers.groupId }).from(customerGroupMembers).where(eq(customerGroupMembers.customerId, o.customerId))).map((x) => x.g) : [];
    const rules = await activeRules(o.merchantId, new Date());
    const taxRates = await orderTaxRates(o, usedTaxClasses([...lines, ...extra], rules));
    const result = price(
      {
        order_type: o.orderType as OrderType,
        channel: o.channel as "pos",
        outlet_id: o.outletId,
        brand_id: o.brandId,
        customer_group_ids: groupIds,
        lines: [...lines.map(pricingLineOf), ...extra.map((l) => ({ line_id: l.id!, product_id: l.productId, category_id: l.categoryId ?? null, parent_category_id: l.parentCategoryId ?? null, tags: l.tags ?? [], has_deposit: l.hasDeposit ?? false, tax_class_id: l.taxClassId, quantity: l.quantity, prices: { base: l.basePrice, by_order_type: (l.pricesByOrderType ?? {}) as Partial<Record<OrderType, number>> }, open_price: l.openPrice ?? null, modifiers: (l.modifiers ?? []).map((m) => ({ modifier_id: m.modifier_id, product_id: m.product_id, quantity: m.quantity, price: m.price, name: m.name })), name: l.name }))],
        manual_applications: apps.map((a) => ({ application_id: a.id, rule_id: a.ruleKey, entered_value: a.enteredValue, line_ids: a.lineIds, applied_by: a.appliedBy, approved_by: a.approvedBy, override_id: a.overrideId, reason: a.reason })),
      },
      rules,
      pricingContextOf(o, new Date(), taxRates),
    );
    // The quote consumed nothing: extra lines were only built in memory, and daily caps are rolled back with a dry run.
    if (extra.length) {
      markDryRun();
      c.set("dryRun", true);
    }
    return c.json({ data: { snapshot: snap, pricing: result } }, 200);
  });

  defineOp(app, { op: "orders.update_details", method: "patch", path: "/v1/orders/{id}", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(DetailsBody) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const next = { tableId: o.tableId, pax: b.pax === undefined ? o.pax : b.pax, customerRef: b.customer_ref === undefined ? o.customerRef : b.customer_ref, deliveryAddress: b.delivery_address === undefined ? o.deliveryAddress : b.delivery_address, readyBy: b.ready_by === undefined ? o.readyBy : b.ready_by ? new Date(b.ready_by) : null };
    validateTypeFields(o.orderType as OrderType, next);
    await db()
      .update(orders)
      .set({ pax: next.pax, customerRef: next.customerRef, deliveryAddress: next.deliveryAddress, deliveryNotes: b.delivery_notes === undefined ? o.deliveryNotes : b.delivery_notes, readyBy: next.readyBy, notes: b.notes === undefined ? o.notes : b.notes, customerId: o.customerId ?? (o.orderType === "pickup" || o.orderType === "delivery" ? await customerFromRef(p.merchantId, next.customerRef ?? {}) : null) })
      .where(eq(orders.id, id));
    if (b.customer_ref !== undefined) await asSystem(() => db().update(kitchenTickets).set({ customerName: next.customerRef?.name ?? null }).where(and(eq(kitchenTickets.orderId, id), eq(kitchenTickets.merchantId, o.merchantId))));
    return finish(c, p, id, [() => emit(c, p, o, "order.details_updated", b)]);
  });

  defineOp(app, { op: "orders.change_type", method: "post", path: "/v1/orders/{id}/change-type", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ order_type: OrderTypeSchema, table_id: z.uuid().nullable().optional(), pax: z.number().int().min(1).max(99).nullable().optional(), customer_ref: CustomerRef.nullable().optional(), delivery_address: untrusted(z.string().nullable().optional()), ready_by: z.iso.datetime().nullable().optional() })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    if ((await paidTotal(id)) > 0) throw AppError.invariant("order_type_locked_by_payment", "The order type cannot change after a payment", "Refund the payment first, or open a new order.");
    const next = { tableId: b.table_id === undefined ? (b.order_type === "dine_in" ? o.tableId : null) : b.table_id, pax: b.pax === undefined ? o.pax : b.pax, customerRef: b.customer_ref === undefined ? o.customerRef : b.customer_ref, deliveryAddress: b.delivery_address === undefined ? o.deliveryAddress : b.delivery_address, readyBy: b.ready_by === undefined ? o.readyBy : b.ready_by ? new Date(b.ready_by) : null };
    validateTypeFields(b.order_type, next);
    if (next.tableId && next.tableId !== o.tableId) {
      if (!(await tableExists(next.tableId, o.outletId))) throw AppError.notFound("table", next.tableId);
      if (await openOrderForTable(next.tableId)) throw AppError.state("That table already has an open order", ["choose a free table"]);
    }
    const customerId = o.customerId ?? (b.order_type === "pickup" || b.order_type === "delivery" ? await customerFromRef(p.merchantId, next.customerRef ?? {}) : null);
    await db().update(orders).set({ orderType: b.order_type, tableId: next.tableId, pax: next.pax, customerRef: next.customerRef, deliveryAddress: next.deliveryAddress, readyBy: next.readyBy, customerId }).where(eq(orders.id, id));
    // Unit prices follow the order type (open prices stay).
    const lines = await db().select().from(orderLines).where(and(eq(orderLines.orderId, id), sql`${orderLines.status} <> 'voided'`));
    for (const l of lines) await db().update(orderLines).set({ unitPrice: resolveUnitPrice(l, b.order_type) }).where(eq(orderLines.id, l.id));
    await recordAudit(p, { action: "orders.change_type", targetKind: "order", targetId: id, outletId: o.outletId, details: { from: o.orderType, to: b.order_type } });
    return finish(c, p, id, [() => emit(c, p, o, "order.type_changed", { from: o.orderType, to: b.order_type })]);
  });

  defineOp(app, { op: "orders.attach_customer", method: "post", path: "/v1/orders/{id}/customer", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ customer_id: z.uuid() })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const [cust] = await db().select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.id, b.customer_id), isNull(customers.archivedAt))).limit(1);
    if (!cust) throw AppError.notFound("customer", b.customer_id);
    // One rule for the order's name: the attached customer's (the typed name only while no customer is attached), on the
    // header, the closed list, receipts and the kitchen tickets still on a display (review 2, N10). Only the name is copied:
    // the mobile stays on the customer row, which agents cannot read, and the last customer's number never stays behind.
    const customerRef = { name: cust.name };
    await db().update(orders).set({ customerId: cust.id, customerRef }).where(eq(orders.id, id));
    // The register's own follow-up (an agent's role cannot write tickets): only this order's tickets, in its merchant.
    await asSystem(() => db().update(kitchenTickets).set({ customerName: cust.name }).where(and(eq(kitchenTickets.orderId, id), eq(kitchenTickets.merchantId, o.merchantId))));
    return finish(c, p, id, [() => emit(c, p, o, "order.customer_attached", { customer_id: cust.id })]);
  });

  defineOp(app, { op: "orders.detach_customer", method: "delete", path: "/v1/orders/{id}/customer", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    // No customer attached: nothing to remove, and nothing changes (no new version, no event).
    if (!o.customerId) return c.json({ data: await loadSnapshot(id), events: [], warnings: [] }, 200);
    // Detach takes off only the name attach put there. Attach writes the customer's name and nothing else, so the name
    // came from attach when it is still the attached customer's and the reference carries no typed mobile. A name a
    // person typed (with a mobile that linked the customer, or after the attach) stays, on the order and its tickets.
    // A pickup or delivery order keeps its name either way: it needs one to be collected or delivered.
    const [cust] = await db().select({ name: customers.name }).from(customers).where(eq(customers.id, o.customerId)).limit(1);
    const fromAttach = Boolean(cust && o.customerRef?.name === cust.name && !o.customerRef?.mobile);
    const clearsName = fromAttach && o.orderType !== "pickup" && o.orderType !== "delivery";
    await db().update(orders).set(clearsName ? { customerId: null, customerRef: null } : { customerId: null }).where(eq(orders.id, id));
    if (clearsName) await asSystem(() => db().update(kitchenTickets).set({ customerName: null }).where(and(eq(kitchenTickets.orderId, id), eq(kitchenTickets.merchantId, o.merchantId), eq(kitchenTickets.customerName, cust!.name))));
    return finish(c, p, id, [() => emit(c, p, o, "order.customer_detached", { customer_id: o.customerId })]);
  });

  defineOp(app, { op: "orders.move_table", method: "post", path: "/v1/orders/{id}/move-table", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ table_id: z.uuid() })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    if (o.orderType !== "dine_in") throw AppError.state("Only dine-in orders have a table", ["change the order type to dine-in first"]);
    if (!(await tableExists(b.table_id, o.outletId))) throw AppError.notFound("table", b.table_id);
    if (await openOrderForTable(b.table_id)) throw AppError.state("That table already has an open order", ["choose a free table"], "Choose a table without an open order.");
    await db().update(orders).set({ tableId: b.table_id }).where(eq(orders.id, id));
    // The kitchen works from the ticket: it shows the table the order is at now, not the one it was sent from.
    const [to] = await db().select({ name: tables.name }).from(tables).where(eq(tables.id, b.table_id)).limit(1);
    await db().update(kitchenTickets).set({ tableName: to?.name ?? null }).where(eq(kitchenTickets.orderId, id));
    await recordAudit(p, { action: "orders.move_table", targetKind: "order", targetId: id, outletId: o.outletId, details: { from: o.tableId, to: b.table_id } });
    return finish(c, p, id, [() => emit(c, p, o, "order.moved", { from_table_id: o.tableId, to_table_id: b.table_id })]);
  });

  defineOp(app, { op: "lines.add", method: "post", path: "/v1/orders/{id}/lines", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ lines: z.array(LineInputSchema).min(1).max(100), merge: z.boolean().optional().describe("Add a line to the same item already on the order, unsent, by raising its quantity, instead of as a new line. The same item: same product, pending or held as the new line would be, same seat, course, notes and choices, at the same price and the same choice prices, added by the same staff member; never an open price, a guest's QR item, a line on an order with a payment, a line named by a discount or comp applied to chosen lines, or a line of an order split into more than one bill. Lines of one request merge with each other too. Each line lists the line_ids merged into it (`merged_line_ids`). A request naming a line_id already on the order, or already merged into one of its lines, is a repeat: sent again exactly as before, it is answered as the first time, with nothing changed and no new version; otherwise it is refused with 409 `state_conflict`, `details.reason: \"lines_already_added\"`. Left out: every line is a new line.") })) }, responses: { 200: jsonResponse(LinesAddResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    // With `merge`, a requested line_id that is already a line of this order, or was merged into one, makes the request a
    // repeat (another signed-in user, or a new idempotency key, sending it again): it is answered as the first time, with
    // nothing changed, so no item is counted twice. A merged line_id has no row of its own for the primary key to refuse:
    // each merge is recorded on the event of the line it joined (`merged` on line.added or line.updated).
    if (b.merge) {
      const repeat = await priorAdds(id, b.lines.map((l) => l.line_id));
      if (repeat.size) {
        // Only the same request again is a repeat: a line_id with another product, quantity or allergy flags, or a request
        // that is partly new, is refused (a till sends a refused batch's lines again one by one).
        const same = b.lines.every((l) => {
          const r = repeat.get(l.line_id);
          return r && r.productId === l.product_id && r.quantity === l.quantity && sameAllergens(r.allergyFlags, l.allergy_flags);
        });
        if (!same) throw new AppError("state_conflict", "Some of these lines are already on the order", { remedy: "Send each new line with a line_id of its own; send a line again only exactly as it was.", details: { reason: "lines_already_added", line_ids: [...repeat.keys()] } });
        const merged = Object.fromEntries([...repeat].flatMap(([k, r]) => (r.into ? [[k, r.into]] : [])));
        return c.json({ data: await loadSnapshot(id), events: [], warnings: [], merged }, 200);
      }
    }
    const role = principalRole(p);
    const wantsOpenPrice = b.lines.some((l) => l.open_price != null);
    let approval: { id: string; name: string | null } | null = null;
    if (wantsOpenPrice) {
      const perm = PERMISSIONS["lines.add_open_price"];
      approval = await requireRoleOrOverride(p, role, perm.minRole, { action: "lines.add_open_price", targetId: id, args: { lines: b.lines.filter((l) => l.open_price != null).map((l) => ({ line_id: l.line_id, product_id: l.product_id, quantity: l.quantity, open_price: l.open_price })) }, overrideId: b.override_id, overrideAllowed: perm.overrideAllowed });
    }
    const menu = await compileMenu(o.channelLinkId, new Date());
    const [maxRow] = await db().select({ max: sql<number>`coalesce(max(${orderLines.sort}), -1)` }).from(orderLines).where(eq(orderLines.orderId, id));
    const max = Number(maxRow?.max ?? -1);
    const built = await buildLines(menu, b.lines as LineInput[], { orderType: o.orderType, outletId: o.outletId, today: await todayFor(o.merchantId, o.outletId), source: "pos", addedBy: p.type === "staff" ? p.id : null, addedByName: "name" in p ? p.name : null, allowOpenPrice: true, startSort: Number(max) + 1, role: principalRole(p) });
    // A line that joins a held course starts held with it, unless the request says otherwise (`heldCourseNos`). In request
    // order: a course held by an earlier line of this request is held for the lines after it too.
    const names = (menu.courses ?? []).map((x) => x.name);
    if (o.orderType === "dine_in" && names.length) {
      const held = heldCourseNos(await unsentCourseLines(o, names));
      built.forEach((l, i) => {
        const course = presentedCourseNo(l.courseNo ?? null, names, o.orderType);
        if (course == null) return;
        if (b.lines[i]!.hold === undefined && l.status === "pending" && held.has(course)) l.status = "held";
        if (l.status === "held") held.add(course);
      });
    }
    // With `merge`, a line joins the same item already unsent on the order (or added earlier in this request): its
    // quantity goes up instead of a new line. The daily cap was taken for it above, as a quantity increase takes it.
    const merged: Record<string, string> = {};
    // What joined each line: on the line (merged_line_ids) and on its event, which a repeat of the request is checked against.
    const joinedInto = new Map<string, { line_id: string; product_id: string; quantity: number; allergy_flags?: string[] }[]>();
    const raised = new Map<string, typeof orderLines.$inferSelect>();
    let added = built;
    if (b.merge) {
      const [bills, manual] = await Promise.all([db().select({ id: checks.id }).from(checks).where(eq(checks.orderId, id)), db().select({ lineIds: orderManualApplications.lineIds }).from(orderManualApplications).where(and(eq(orderManualApplications.orderId, id), isNull(orderManualApplications.removedAt)))]);
      const order = { frozen: o.pricingFrozenAt != null, bills: bills.length, named: new Set(manual.flatMap((a) => a.lineIds ?? [])) };
      const addedBy = p.type === "staff" ? p.id : null;
      const unsent = addedBy ? await db().select().from(orderLines).where(and(eq(orderLines.orderId, id), inArray(orderLines.status, ["pending", "held"]), isNull(orderLines.roundId), isNull(orderLines.openPrice), eq(orderLines.addedBy, addedBy))).orderBy(asc(orderLines.sort)) : [];
      added = [];
      for (const l of built) {
        const add = mergeView(l);
        // A line never grows past the quantity one request may ask for.
        const into = added.find((a) => canMergeInto(mergeView(a), add, order) && a.quantity + l.quantity <= MAX_LINE_QUANTITY) ?? unsent.find((u) => canMergeInto(mergeView(u), add, order) && (raised.get(u.id)?.quantity ?? u.quantity) + l.quantity <= MAX_LINE_QUANTITY);
        if (!into) {
          added.push(l);
          continue;
        }
        if (added.includes(into as BuiltLine)) into.quantity += l.quantity;
        else {
          const r = raised.get(into.id!) ?? raised.set(into.id!, { ...(into as typeof orderLines.$inferSelect) }).get(into.id!)!;
          r.quantity += l.quantity;
        }
        merged[l.id!] = into.id!;
        joinedInto.set(into.id!, [...(joinedInto.get(into.id!) ?? []), { line_id: l.id!, product_id: l.productId, quantity: l.quantity, ...(l.allergyFlags?.length && { allergy_flags: l.allergyFlags }) }]);
      }
      for (const a of added) a.mergedLineIds = (joinedInto.get(a.id!) ?? []).map((m) => m.line_id);
      for (const line of raised.values()) await db().update(orderLines).set({ quantity: line.quantity, mergedLineIds: [...line.mergedLineIds, ...joinedInto.get(line.id)!.map((m) => m.line_id)], updatedAt: new Date() }).where(eq(orderLines.id, line.id));
    }
    if (added.length) await db().insert(orderLines).values(added.map((l) => ({ ...l, orderId: id, merchantId: o.merchantId, outletId: o.outletId })));
    if (approval) await recordAudit(p, { action: "lines.add_open_price", targetKind: "order", targetId: id, outletId: o.outletId, approver: approval, overrideId: b.override_id ?? null, details: { lines: built.filter((l) => l.openPrice != null).map((l) => ({ id: l.id, open_price: l.openPrice })) } });
    const pending: PendingEvent[] = added.map((l) => () => emit(c, p, o, "line.added", { line_id: l.id, product_id: l.productId, name: l.name, quantity: l.quantity, seat_no: l.seatNo, ...(l.courseNo != null && { course_no: l.courseNo }), held: l.status === "held", open_price: l.openPrice, ...(l.allergyFlags?.length && { allergy_flags: l.allergyFlags }), ...(joinedInto.has(l.id!) && { merged: joinedInto.get(l.id!) }) }, approval ? { approval: { override_id: b.override_id, approver_id: approval.id, approver_name: approval.name ?? undefined } } : {}));
    for (const line of raised.values()) pending.push(() => emit(c, p, o, "line.updated", { line_id: line.id, quantity: line.quantity, merged: joinedInto.get(line.id) }));
    return finish(c, p, id, pending, [], undefined, b.merge ? { merged } : {});
  });

  defineOp(app, { op: "lines.update", method: "patch", path: "/v1/orders/{id}/lines/{line_id}", tags: ["orders"], request: { params: z.object({ id: z.uuid(), line_id: z.uuid() }), body: jsonBody(Mutation.extend({ quantity: z.number().int().min(1).max(999).optional(), notes: untrusted(z.string().max(200).nullable().optional()), allergy_flags: LineAllergyFlags.optional().describe("Replaces the line's allergy flags; left out keeps them, empty clears them. Not on a sent line."), seat_no: z.number().int().min(1).max(99).nullable().optional(), course_no: CourseNoSchema.nullable().optional().describe("Left out keeps the line's course; null clears it. Not on a sent line."), hold: z.boolean().optional(), modifiers: z.array(z.object({ group_id: z.uuid(), product_id: z.uuid(), quantity: z.number().int().min(1).max(999).optional() })).optional() })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id, line_id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const [line] = await db().select().from(orderLines).where(and(eq(orderLines.id, line_id), eq(orderLines.orderId, id))).limit(1);
    if (!line) throw AppError.notFound("line", line_id);
    if (line.roundId) await assertNotWaiting(id, [line_id]);
    if (line.status === "fired") throw new AppError("state_conflict", "A sent line cannot be changed", { remedy: "Void the line with manager approval and add it again.", details: { allowed_transitions: ["lines.void (Manager approval)"], reason: "line_sent" } });
    if (line.status === "voided") throw AppError.state("A removed line cannot be changed", []);
    // Quantity and modifiers change the amount of a line; on a paid bill that is a refund, not an edit (a pay-before-sending station pays pending lines).
    if ((b.quantity != null && b.quantity !== line.quantity) || b.modifiers) await assertLineUnlocked(line_id);
    if ((b.quantity != null && b.quantity < line.quantity) || b.modifiers) assertNoFrozenShare(o, line_id);
    const today = await todayFor(o.merchantId, o.outletId);
    if (b.quantity != null && b.quantity !== line.quantity) {
      const { consumeDailyCap } = await import("./catalogue.js");
      if (b.quantity > line.quantity) {
        const cap = await consumeDailyCap(o.outletId, line.productId, b.quantity - line.quantity, today);
        if (!cap.ok) throw new AppError("unavailable", `${line.name}: only ${cap.remaining} more available today`, { details: { cap_remaining: cap.remaining } });
      } else await releaseDailyCap(o.outletId, line.productId, line.quantity - b.quantity, today);
    }
    let status = b.hold === undefined ? line.status : b.hold ? "held" : "pending";
    let joinsHeld = false;
    if (b.course_no != null) {
      const names = await courseNamesFor(o.merchantId);
      assertCourseNo(b.course_no, names, "course_no", o.orderType);
      // A pending line moved into a held course is held with it, unless the request says otherwise (`heldCourseNos`).
      if (b.hold === undefined && line.status === "pending" && presentedCourseNo(line.courseNo, names, o.orderType) !== b.course_no) {
        joinsHeld = heldCourseNos(await unsentCourseLines(o, names), (u) => u.line.id === line_id).has(b.course_no);
        if (joinsHeld) status = "held";
      }
    }
    let modifiers = line.modifiers;
    if (b.modifiers) {
      const menu = await compileMenu(o.channelLinkId, new Date());
      const product = menu.products[line.productId];
      if (!product) throw AppError.notFound("product on this menu", line.productId);
      modifiers = resolveModifiers(menu, product, b.modifiers);
    }
    await db()
      .update(orderLines)
      .set({ quantity: b.quantity ?? line.quantity, notes: b.notes === undefined ? line.notes : b.notes, allergyFlags: b.allergy_flags === undefined ? line.allergyFlags : sortAllergens(b.allergy_flags), seatNo: b.seat_no === undefined ? line.seatNo : b.seat_no, courseNo: b.course_no === undefined ? line.courseNo : b.course_no, status, modifiers, updatedAt: new Date() })
      .where(eq(orderLines.id, line_id));
    return finish(c, p, id, [() => emit(c, p, o, "line.updated", { line_id, ...b, ...(b.allergy_flags && { allergy_flags: sortAllergens(b.allergy_flags) }), ...(joinsHeld && { hold: true }) })]);
  });

  defineOp(app, { op: "lines.void", method: "post", path: "/v1/orders/{id}/lines/{line_id}/void", tags: ["orders"], request: { params: z.object({ id: z.uuid(), line_id: z.uuid() }), body: jsonBody(Mutation.extend({ quantity: z.number().int().min(1).max(999).optional(), reason_id: z.uuid().optional(), reason_text: untrusted(z.string().max(200).optional(), "void_reason") })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id, line_id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const [line] = await db().select().from(orderLines).where(and(eq(orderLines.id, line_id), eq(orderLines.orderId, id))).limit(1);
    if (!line) throw AppError.notFound("line", line_id);
    if (line.status === "voided") throw AppError.state("The line is already removed", []);
    if (line.roundId) await assertNotWaiting(id, [line_id], "Reject the QR order to remove its items, or accept it first to remove one.");
    let reasonText = b.reason_text ?? null;
    if (b.reason_id) {
      const [r] = await db().select().from(voidReasons).where(eq(voidReasons.id, b.reason_id)).limit(1);
      if (!r) throw AppError.notFound("void reason", b.reason_id);
      reasonText = reasonText ?? r.name;
    }
    const fired = line.status === "fired";
    if (fired && !reasonText) throw AppError.validation("A reason is required to void a sent line", { remedy: "Pick a reason from the list." });
    const qty = Math.min(b.quantity ?? line.quantity, line.quantity);
    let approval: { id: string; name: string | null } | null = null;
    if (fired && p.type === "agent") {
      // Voiding food that has gone to the kitchen takes money off the bill: for an agent it is always a person's call (T3).
      const proposal = await createProposal({ principal: p, spec: { ...operation("lines.void"), tier: "T3" }, method: "POST", path: c.req.path, body: b, idempotencyKey: c.get("idempotencyKey") ?? null, rationale: c.req.header("x-rationale") ?? null, correlationId: c.get("correlationId") });
      return c.json({ code: "requires_confirmation", message: "Voiding a line that has been sent to the kitchen needs a person to approve it; a proposal was created", remedy: `Ask a manager to approve proposal ${proposal.id}.`, details: { proposal_id: proposal.id, tier: "T3", ceiling: p.riskCeiling, expires_at: proposal.expiresAt.toISOString() }, data: toProposal(proposal) }, 202) as never;
    }
    if (fired) {
      const perm = PERMISSIONS["lines.void_fired"];
      approval = await requireRoleOrOverride(p, principalRole(p), perm.minRole, { action: "lines.void_fired", targetId: line_id, args: { quantity: qty }, overrideId: b.override_id, overrideAllowed: perm.overrideAllowed });
    }
    await assertLineUnlocked(line_id);
    if (qty < line.quantity) assertNoFrozenShare(o, line_id);
    const now = new Date();
    if (qty < line.quantity) {
      // Partial void: keep the remainder on the original line; record the voided quantity on a new line.
      await db().update(orderLines).set({ quantity: line.quantity - qty, updatedAt: now }).where(eq(orderLines.id, line_id));
      await db().insert(orderLines).values({ ...line, id: crypto.randomUUID(), quantity: qty, mergedLineIds: [], status: "voided", voidedAt: now, voidReasonId: b.reason_id ?? null, voidReason: reasonText, voidedBy: p.type === "staff" ? p.id : null, voidApprovedBy: approval?.id ?? null, voidOverrideId: b.override_id ?? null, baseAmount: 0, discountAmount: 0, netAmount: 0, feeAmount: 0, taxAmount: 0, taxes: [], total: 0, createdAt: now, updatedAt: now });
    } else {
      await db().update(orderLines).set({ status: "voided", voidedAt: now, voidReasonId: b.reason_id ?? null, voidReason: reasonText, voidedBy: p.type === "staff" ? p.id : null, voidApprovedBy: approval?.id ?? null, voidOverrideId: b.override_id ?? null, baseAmount: 0, discountAmount: 0, netAmount: 0, feeAmount: 0, taxAmount: 0, taxes: [], total: 0, updatedAt: now }).where(eq(orderLines.id, line_id));
    }
    if (!fired) await releaseDailyCap(o.outletId, line.productId, qty, await todayFor(o.merchantId, o.outletId));
    await recordAudit(p, { action: fired ? "lines.void_fired" : "lines.void", targetKind: "order_line", targetId: line_id, outletId: o.outletId, reason: reasonText, approver: approval, overrideId: b.override_id ?? null, details: { order_id: id, quantity: qty, name: line.name } });
    const pending: PendingEvent[] = [() => emit(c, p, o, "line.voided", { line_id, quantity: qty, after_firing: fired, name: line.name }, { reason: reasonText ? { id: b.reason_id, text: reasonText } : null, approval: approval ? { override_id: b.override_id, approver_id: approval.id, approver_name: approval.name ?? undefined } : null })];
    // Void tickets (v0.5) are print jobs: created after the event so the ticket follows the void in the log.
    pending.push(async () => {
      for (const hook of voidHooks) await hook({ order: o, line, quantity: qty, fired, principal: p, correlationId: c.get("correlationId") });
      return null;
    });
    // The last unsent line gone: an order that waited only for it completes (paid) or turns ready (its kitchen done),
    // judged on the totals repriced without the line.
    return finish(c, p, id, pending, [], fired ? undefined : async () => settledEvents(c, p, o, await settleWithNothingUnsent(o, now)));
  });

  /**
   * Hold or release one course: every unsent line of it that is pending (hold) or held (release) moves, in one statement
   * under the order lock, so the course moves all at once or not at all. A sent line is never touched, nor a guest round
   * waiting for staff. Nothing to move answers the order as it is, with no event and no new version, so a repeat is
   * harmless.
   */
  const courseMove = (opId: "courses.hold" | "courses.release", verb: "hold" | "release") =>
    defineOp(app, { op: opId, method: "post", path: `/v1/orders/{id}/courses/{course_no}/${verb}`, tags: ["orders"], request: { params: z.object({ id: z.uuid(), course_no: z.coerce.number().int().min(1).max(MAX_COURSES) }), body: jsonBody(Mutation) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
      const p = c.get("principal");
      const { id, course_no } = c.req.valid("param");
      const b = c.req.valid("json");
      dryRunFrom(c, b);
      const o = await lockOrder(id, b.expected_version);
      assertOpen(o);
      const names = await courseNamesFor(o.merchantId);
      assertCourseNo(course_no, names, "course_no", o.orderType);
      const [from, to] = verb === "hold" ? (["pending", "held"] as const) : (["held", "pending"] as const);
      const moving = (await unsentCourseLines(o, names)).filter((u) => u.course === course_no && u.line.status === from).map((u) => u.line.id);
      if (moving.length === 0) return c.json({ data: await loadSnapshot(id), events: [], warnings: [] }, 200);
      await db()
        .update(orderLines)
        .set({ status: to, updatedAt: new Date() })
        .where(and(inArray(orderLines.id, moving), eq(orderLines.status, from)));
      return finish(c, p, id, [() => emit(c, p, o, verb === "hold" ? "course.held" : "course.released", { course_no, line_ids: moving })]);
    });
  courseMove("courses.hold", "hold");
  courseMove("courses.release", "release");

  defineOp(app, { op: "orders.fire", method: "post", path: "/v1/orders/{id}/fire", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ line_ids: z.array(z.uuid()).optional(), include_held: z.boolean().optional(), course_no: CourseNoSchema.optional().describe("Dine-in only, while the merchant has course names: send this course's unsent lines, pending or held, with every pending line that has no course. Not with line_ids or include_held."), hold_later: z.boolean().optional().describe("Send course_no, or with none the lowest course with a pending line (a course with only held lines goes only when named), as course_no does, and hold the pending lines of every later course, in the same transaction. Does nothing on an order that is not dine-in. Not with line_ids or include_held.") })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    const byCourse = b.course_no != null || b.hold_later === true;
    if (byCourse && (b.line_ids || b.include_held)) throw AppError.validation("course_no and hold_later cannot be used with line_ids or include_held", { remedy: "Send by course, or send the chosen lines, in separate requests.", details: { field: b.course_no != null ? "course_no" : "hold_later" } });
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const names = byCourse ? await courseNamesFor(o.merchantId) : [];
    if (b.course_no != null) assertCourseNo(b.course_no, names, "course_no", o.orderType);
    else if (byCourse) assertCoursesOn(names, "hold_later");
    const station = (p.type === "staff" && p.stationId ? (await db().select().from(stations).where(eq(stations.id, p.stationId)).limit(1))[0] : null) ?? null;
    if (station?.payBeforeFiring) {
      const paid = await paidTotal(id);
      if (paid < o.total) throw AppError.invariant("pay_before_firing", "This station takes payment before sending to the kitchen", "Take the payment, then send.", );
    }
    // Courses are for dine-in orders: elsewhere `hold_later` does nothing (`course_no` was refused above) and the send is the plain one.
    const unsent = byCourse && o.orderType === "dine_in" ? await unsentCourseLines(o, names) : null;
    const plan = unsent ? coursePlan(unsent, b.course_no ?? null, b.hold_later === true) : null;
    if (unsent && b.course_no != null && !courseCanSend(unsent, b.course_no)) throw new AppError("state_conflict", `Nothing to send in ${names[b.course_no - 1]}`, { remedy: "That course is already sent, or has no items yet.", details: { allowed_transitions: [], reason: NOTHING_TO_SEND, course_no: b.course_no } });
    let toFire: (typeof orderLines.$inferSelect)[];
    if (plan) toFire = plan.fire.map((u) => u.line);
    else {
      const statuses: ("pending" | "held")[] = b.line_ids || b.include_held ? ["pending", "held"] : ["pending"];
      const conds: SQL[] = [eq(orderLines.orderId, id), inArray(orderLines.status, statuses)];
      if (b.line_ids) conds.push(inArray(orderLines.id, b.line_ids));
      // A guest's QR round waiting for staff is stored held: naming one of its lines is refused, and include_held leaves them.
      // Run for every merchant, guest rounds or not: one query on the order's lines (order_lines_order_idx) and the rounds' key.
      if (b.line_ids) await assertNotWaiting(id, b.line_ids);
      const rows = await db()
        .select()
        .from(orderLines)
        .where(and(...conds));
      const waiting = b.include_held && rows.some((l) => l.status === "held" && l.roundId) ? await waitingLineIds(id) : null;
      toFire = waiting ? rows.filter((l) => !waiting.has(l.id)) : rows;
    }
    if (toFire.length === 0) throw new AppError("state_conflict", "Nothing to send", { remedy: "Add items, or fire held items.", details: { allowed_transitions: ["add lines first"], reason: NOTHING_TO_SEND, ...(plan && { course_no: plan.course }) } });
    const round = o.roundCount + 1;
    const now = new Date();
    // The later courses are held in the same transaction as the send: the order never ends half held and half sent.
    const held = plan ? [...plan.hold].map(([course_no, us]) => ({ course_no, line_ids: us.map((u) => u.line.id) })) : [];
    if (held.length) await db().update(orderLines).set({ status: "held", updatedAt: now }).where(and(inArray(orderLines.id, held.flatMap((h) => h.line_ids)), eq(orderLines.status, "pending")));
    await db()
      .update(orderLines)
      .set({ status: "fired", firedAt: now, fireRound: round, firedBy: p.type === "staff" ? p.id : null, firedFromStationId: station?.id ?? null, updatedAt: now })
      .where(inArray(orderLines.id, toFire.map((l) => l.id)));
    // A QR round accepted with its lines kept held (rounds.accept with hold_later) reads fired once one of them is sent.
    const roundLines = toFire.filter((l) => l.roundId != null).map((l) => sql`${l.id}::uuid`);
    if (roundLines.length) await db().update(guestRounds).set({ status: "fired" }).where(and(eq(guestRounds.orderId, id), eq(guestRounds.status, "accepted"), sql`${guestRounds.lineIds} && array[${sql.join(roundLines, sql`, `)}]`));
    // A new round puts a ready order back in the kitchen's hands until its tickets are bumped too.
    await db().update(orders).set({ roundCount: round, status: o.status === "open" || o.status === "ready" ? "fired" : o.status, firstFiredAt: o.firstFiredAt ?? now }).where(eq(orders.id, id));
    // Paid before sending (a takeaway paid at the counter, a pay-before-sending station): sending the last item completes it,
    // exactly as a payment that settles an order whose items are all sent does.
    const completed = await completeIfPaid(o, now);
    const warnings: string[] = [];
    const pending: PendingEvent[] = [
      ...held.map((h) => () => emit(c, p, o, "course.held", h)),
      () => emit(c, p, o, "order.fired", { round, line_ids: toFire.map((l) => l.id), station_id: station?.id ?? null, ...(plan && { course_nos: [...new Set(plan.fire.flatMap((u) => (u.course == null ? [] : [u.course])))].sort((x, y) => x - y) }) }),
      ...(completed ? [() => emit(c, p, o, "order.completed", { order_no: o.orderNo })] : []),
      // Kitchen tickets are created in the same transaction as the fire; each job appends its own event.
      async () => {
        for (const hook of fireHooks) warnings.push(...(await hook({ order: { ...o, roundCount: round }, lines: toFire, round, station, principal: p, correlationId: c.get("correlationId") })));
        return null;
      },
    ];
    return finish(c, p, id, pending, warnings);
  });

  const transition = (opId: string, path: string, from: string[], to: "ready" | "out_for_delivery", onlyType?: OrderType) =>
    defineOp(app, { op: opId, method: "post", path, tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ note: untrusted(z.string().max(200).optional()) })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const b = c.req.valid("json");
      dryRunFrom(c, b);
      const o = await lockOrder(id, b.expected_version);
      if (onlyType && o.orderType !== onlyType) throw AppError.state(`Only ${onlyType} orders can be ${to.replace(/_/g, " ")}`, []);
      if (!from.includes(o.status)) throw AppError.state(`The order is ${o.status}`, from.map((f) => `${f} → ${to}`));
      await db().update(orders).set({ status: to, readyAt: to === "ready" ? new Date() : o.readyAt }).where(eq(orders.id, id));
      return finish(c, p, id, [() => emit(c, p, o, "order.status_changed", { from: o.status, to, note: b.note ?? null })]);
    });
  transition("orders.mark_ready", "/v1/orders/{id}/ready", ["fired", "open"], "ready");
  transition("orders.mark_out_for_delivery", "/v1/orders/{id}/out-for-delivery", ["ready"], "out_for_delivery", "delivery");

  defineOp(app, { op: "orders.cancel", method: "post", path: "/v1/orders/{id}/cancel", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ reason: untrusted(z.string().min(1).max(200), "reason", "cancel_reason") })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    if ((await paidTotal(id)) > 0) throw AppError.invariant("order_has_payments", "An order with payments cannot be cancelled", "Refund the payments, or reopen and correct the order.");
    const lines = await db().select().from(orderLines).where(and(eq(orderLines.orderId, id), sql`${orderLines.status} <> 'voided'`));
    if (lines.some((l) => l.status === "fired")) throw AppError.invariant("fired_lines_present", "Sent items must be voided before the order is cancelled", "Void the sent items (Manager approval), then cancel.");
    const today = await todayFor(o.merchantId, o.outletId);
    const now = new Date();
    for (const l of lines) {
      await releaseDailyCap(o.outletId, l.productId, l.quantity, today);
      await db().update(orderLines).set({ status: "voided", voidedAt: now, voidReason: `Order cancelled: ${b.reason}`, voidedBy: p.type === "staff" ? p.id : null, baseAmount: 0, discountAmount: 0, netAmount: 0, feeAmount: 0, taxAmount: 0, taxes: [], total: 0 }).where(eq(orderLines.id, l.id));
    }
    await db().update(orders).set({ status: "cancelled", cancelledAt: now, cancelReason: b.reason }).where(eq(orders.id, id));
    await orderClosed(id);
    await recordAudit(p, { action: "orders.cancel", targetKind: "order", targetId: id, outletId: o.outletId, reason: b.reason });
    return finish(c, p, id, [
      () => emit(c, p, o, "order.cancelled", { reason: b.reason }, { reason: { text: b.reason } }),
      // Kitchen display tickets of the order are cancelled after the event, as void tickets follow the void.
      async () => {
        for (const hook of cancelHooks) await hook({ order: o, principal: p, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") ?? null });
        return null;
      },
    ]);
  });

  defineOp(app, { op: "adjustments.apply_manual", method: "post", path: "/v1/orders/{id}/adjustments", tags: ["orders"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(Mutation.extend({ application_id: z.uuid(), rule_key: z.string().min(1), entered_value: z.number().int().min(0).nullable().optional(), line_ids: z.array(z.uuid()).min(1).nullable().optional(), reason: untrusted(z.string().max(200).nullable().optional()) })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const rules = await activeRules(o.merchantId, new Date());
    const rule = rules.find((r) => r.id === b.rule_key);
    if (!rule) throw AppError.notFound("pricing rule", b.rule_key);
    const check = validateManualApplication(rule, { entered_value: b.entered_value ?? null, line_ids: b.line_ids ?? null });
    if (!check.ok) throw new AppError("validation", check.message, { remedy: check.remedy });
    if (rule.reason_required && !b.reason) throw AppError.validation(`${rule.name} needs a reason`, { remedy: "Pick a reason." });
    if (o.pricingFrozenAt && isFreezable(rule)) throw AppError.invariant("pricing_frozen", `${rule.name} is an order-level rule and the order already has a payment`, "Order-level discounts are frozen once a bill is paid. Refund the payment first, or apply an item-level discount to the unpaid items.");
    // A dry run applies nothing and is rolled back: it is the figure an approver is shown before approving (final review
    // B-P15), so it is priced for anyone who may open the order, whatever the rule's minimum role.
    const approval = b.dry_run ? null : await requireRoleOrOverride(p, principalRole(p), (rule.min_role ?? "server") as Role, { action: "adjustments.apply_manual", targetId: id, args: { rule_key: rule.id, entered_value: b.entered_value ?? null, line_ids: b.line_ids ?? null }, overrideId: b.override_id, overrideAllowed: rule.override_allowed });
    if (b.line_ids) {
      const found = await db().select({ id: orderLines.id }).from(orderLines).where(and(eq(orderLines.orderId, id), inArray(orderLines.id, b.line_ids), sql`${orderLines.status} <> 'voided'`));
      if (found.length !== b.line_ids.length) throw AppError.notFound("line on this order");
      await assertNotWaiting(id, b.line_ids);
      // A discount aimed at an item on a paid bill cannot land: the bill is settled (without line_ids the rule simply prices the unpaid items).
      for (const lineId of b.line_ids) await assertLineUnlocked(lineId);
    }
    await db().insert(orderManualApplications).values({ id: b.application_id, merchantId: o.merchantId, outletId: o.outletId, orderId: id, ruleKey: rule.id, enteredValue: b.entered_value ?? null, lineIds: b.line_ids ?? null, appliedBy: p.type === "staff" ? p.id : null, appliedByName: "name" in p ? p.name : null, approvedBy: approval?.id ?? null, approvedByName: approval?.name ?? null, overrideId: b.override_id ?? null, reason: b.reason ?? null });
    await recordAudit(p, { action: "adjustments.apply_manual", targetKind: "order", targetId: id, outletId: o.outletId, reason: b.reason ?? null, approver: approval, overrideId: b.override_id ?? null, details: { rule_key: rule.id, rule_name: rule.name, rule_kind: rule.kind, entered_value: b.entered_value ?? null } });
    return finish(c, p, id, [() => emit(c, p, o, "adjustment.applied", { application_id: b.application_id, rule_key: rule.id, rule_name: rule.name, entered_value: b.entered_value ?? null, line_ids: b.line_ids ?? null }, { reason: b.reason ? { text: b.reason } : null, approval: approval ? { override_id: b.override_id, approver_id: approval.id, approver_name: approval.name ?? undefined } : null })]);
  });

  defineOp(app, { op: "adjustments.remove", method: "delete", path: "/v1/orders/{id}/adjustments/{application_id}", tags: ["orders"], request: { params: z.object({ id: z.uuid(), application_id: z.uuid() }), body: jsonBody(Mutation.extend({ reason: untrusted(z.string().max(200).optional()) })) }, responses: { 200: jsonResponse(OrderMutationResponse), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id, application_id } = c.req.valid("param");
    const b = c.req.valid("json");
    dryRunFrom(c, b);
    const o = await lockOrder(id, b.expected_version);
    assertOpen(o);
    const [appRow] = await db().select().from(orderManualApplications).where(and(eq(orderManualApplications.id, application_id), eq(orderManualApplications.orderId, id), isNull(orderManualApplications.removedAt))).limit(1);
    if (!appRow) throw AppError.notFound("adjustment", application_id);
    if (o.pricingFrozenAt && (o.frozenAdjustments ?? []).some((f) => (f as { manual_application_id?: string }).manual_application_id === application_id)) throw AppError.invariant("adjustment_frozen", "This discount is frozen by a payment", "Refund the payment to change it.");
    await assertAdjustmentUnlocked(id, application_id);
    const rule = await ruleOrLastVersion(o.merchantId, appRow.ruleKey, new Date());
    if (!rule) throw AppError.notFound("pricing rule", appRow.ruleKey);
    const approval = await requireRoleOrOverride(p, principalRole(p), (rule.min_role ?? "server") as Role, { action: "adjustments.remove", targetId: id, args: { application_id }, overrideId: b.override_id, overrideAllowed: rule.override_allowed });
    await db().update(orderManualApplications).set({ removedAt: new Date(), removedBy: p.id }).where(eq(orderManualApplications.id, application_id));
    await recordAudit(p, { action: "adjustments.remove", targetKind: "order", targetId: id, outletId: o.outletId, reason: b.reason ?? null, approver: approval, overrideId: b.override_id ?? null, details: { rule_key: appRow.ruleKey, rule_kind: rule.kind } });
    return finish(c, p, id, [() => emit(c, p, o, "adjustment.removed", { application_id, rule_key: appRow.ruleKey }, { reason: b.reason ? { text: b.reason } : null, approval: approval ? { override_id: b.override_id, approver_id: approval.id, approver_name: approval.name ?? undefined } : null })]);
  });

  defineOp(app, { op: "floor.snapshot", method: "get", path: "/v1/outlets/{id}/floor", tags: ["orders"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    // None of these reads depends on another: they go together, not one round trip after the other.
    const at = new Date(); // one instant for the business day and the day to close
    const [areaRows, tableRows, decorRows, open, extras, day] = await Promise.all([
      db().select().from(areas).where(eq(areas.outletId, id)).orderBy(asc(areas.sort), asc(areas.name)),
      db().select().from(tables).where(and(eq(tables.outletId, id), isNull(tables.archivedAt))).orderBy(asc(tables.name), asc(tables.id)),
      db().select().from(floorDecor).where(and(eq(floorDecor.outletId, id), isNull(floorDecor.archivedAt))).orderBy(asc(floorDecor.id)),
      db().select().from(orders).where(and(eq(orders.outletId, id), inArray(orders.status, [...OPEN_STATUSES]))).orderBy(asc(orders.openedAt), asc(orders.id)),
      Promise.all(floorExtras.map((f) => f(id))),
      businessDayState(p.merchantId, id, at),
    ]);
    // After the others, not with them: it reads every brand for a moment (businessDayToClose).
    const toClose = await businessDayToClose(p.merchantId, id, at, day.bd);
    const byTable = new Map(open.filter((o) => o.tableId).map((o) => [o.tableId!, o]));
    // An order away from the tables that is empty (@sail/shared `isEmptyOrder`) is cancelled, never collected.
    const others = open.filter((o) => !o.tableId);
    const withBill = others.length ? new Set((await db().select({ id: orders.id }).from(orders).where(and(inArray(orders.id, others.map((o) => o.id)), hasBillSql(sql`${orders.id}`)))).map((r) => r.id)) : new Set<string>();
    const pendingByOrder = new Map<string, number>();
    const requestsByTable = new Map<string, number>();
    for (const e of extras) {
      for (const [k, v] of Object.entries(e.pending_rounds_by_order ?? {})) pendingByOrder.set(k, (pendingByOrder.get(k) ?? 0) + v);
      for (const [k, v] of Object.entries(e.requests_by_table ?? {})) requestsByTable.set(k, (requestsByTable.get(k) ?? 0) + v);
    }
    const now = Date.now();
    const data = {
      outlet_id: id,
      as_of: new Date(now).toISOString(),
      /** The business date new orders here are dated on (after the cutoff, and the next day once today closed early), so clients never work it out from the clock. */
      business_date: day.business_date,
      /** The clock's business day when it was closed early, with when; null otherwise. The next day cannot be closed until it starts. */
      day_closed: day.day_closed,
      /** The business day a close with no date closes, and the POS offers: the night before the clock's day while it is open and traded, else the clock's. */
      day_to_close: toClose.business_date,
      /** The close of the night before while the clock's day has no trading yet and is not closed: the POS shows it instead of offering the empty day. */
      prior_day_closed: toClose.prior_closed,
      areas: areaRows.map((a) => ({ id: a.id, name: a.name, sort: a.sort })),
      tables: tableRows.map((t) => {
        const o = byTable.get(t.id);
        const status = !o ? "free" : o.billRequestedAt ? "bill_requested" : o.status === "fired" || o.status === "ready" ? "sent" : "seated";
        const order = o
          ? {
              id: o.id,
              order_no: o.orderNo,
              status: o.status,
              pax: o.pax,
              opened_at: o.openedAt.toISOString(),
              elapsed_seconds: Math.floor((now - o.openedAt.getTime()) / 1000),
              total: o.total,
              version: o.version,
              pending_rounds: pendingByOrder.get(o.id) ?? 0,
            }
          : null;
        return { id: t.id, area_id: t.areaId, name: t.name, seats: t.seats, shape: t.shape, x: t.x, y: t.y, w: t.w, h: t.h, status, order, requests_waiting: requestsByTable.get(t.id) ?? 0 };
      }),
      /** Shapes (walls, the bar, plants) drawn behind the tables; nothing is ordered at them. */
      decor: decorRows.map((d) => ({ id: d.id, area_id: d.areaId, kind: d.kind, label: d.label, x: d.x, y: d.y, w: d.w, h: d.h })),
      open_orders: open.length,
      other_orders: others.map((o) => ({ id: o.id, order_no: o.orderNo, order_type: o.orderType, status: o.status, ready_by: o.readyBy?.toISOString() ?? null, customer_ref: o.customerRef, total: o.total, empty: !withBill.has(o.id) })),
      ...Object.assign({}, ...extras.map((e) => e.extra ?? {})),
    };
    return c.json({ data }, 200);
  });
}

function assertOpen(o: { status: string }) {
  if (!(OPEN_STATUSES as readonly string[]).includes(o.status)) throw AppError.state(`The order is ${o.status}`, o.status === "completed" ? ["orders.reopen (Manager approval, same business day)"] : [], o.status === "completed" ? "Reopen the order to change it." : undefined);
}

/* ---- Extension points for later phases ----------------------------------- */

export type FireHook = (input: { order: typeof orders.$inferSelect; lines: (typeof orderLines.$inferSelect)[]; round: number; station: typeof stations.$inferSelect | null; principal: Principal; correlationId: string }) => Promise<string[]>;
export type VoidHook = (input: { order: typeof orders.$inferSelect; line: typeof orderLines.$inferSelect; quantity: number; fired: boolean; principal: Principal; correlationId: string }) => Promise<void>;
export type CancelHook = (input: { order: typeof orders.$inferSelect; principal: Principal; correlationId: string; idempotencyKey: string | null }) => Promise<void>;
const fireHooks: FireHook[] = [];
const voidHooks: VoidHook[] = [];
const cancelHooks: CancelHook[] = [];
export function onFire(hook: FireHook) {
  fireHooks.push(hook);
}
export function onVoid(hook: VoidHook) {
  voidHooks.push(hook);
}
export function onCancel(hook: CancelHook) {
  cancelHooks.push(hook);
}
type FloorExtra = (outletId: string) => Promise<{ pending_rounds_by_order?: Record<string, number>; requests_by_table?: Record<string, number>; extra?: Record<string, unknown> }>;
const floorExtras: FloorExtra[] = [];
export function registerFloorExtra(fn: FloorExtra) {
  floorExtras.push(fn);
}

export { roleAtLeast, localParts, tx, PricingRuleSchema };
