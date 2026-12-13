import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { db, isDryRun, tx } from "../db/client.js";
import { businessDayCloses, displayDestinations, kitchenTicketLines, kitchenTickets, merchantSettings, orderLines, orders, outlets, stations } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { modifierLabel } from "../lib/modifier-label.js";
import { appendEvent, type AppendedEvent } from "../lib/events.js";
import type { Principal } from "../auth/principal.js";
import type { BusinessDayInputs } from "./business-day.js";
import { heldCourses, heldForBoard, type DisplayTarget, type HeldLine } from "./course-tickets.js";
import { routeLines } from "./kitchen-routing.js";
import { businessDateFor, businessDayStart } from "../lib/time.js";

/**
 * Kitchen display tickets. Tickets are created by the fire that sends the
 * lines (see createKitchenJobs), one per display destination the routing picks,
 * and later events change them rather than editing them silently: a void
 * strikes the line and flags the ticket changed, an order cancel cancels its
 * tickets. Start, bump and recall are conditional updates, so a double tap or
 * two displays bumping the same ticket change it once.
 */

export type DestinationRow = typeof displayDestinations.$inferSelect;
export type TicketRow = typeof kitchenTickets.$inferSelect;
type OrderRow = typeof orders.$inferSelect;
type LineRow = typeof orderLines.$inferSelect;

/** A destination in the shape the printer routing reads, so displays route by exactly the same rules. */
export function asRouteTarget(d: DestinationRow) {
  return { ...d, role: "kitchen" as const, stationId: null, isDefaultKitchen: d.isDefault };
}

/** The outlet's live destinations as route targets. Issued alongside the printer read, so it adds no round trip. */
export function activeDestinations(outletId: string) {
  return db()
    .select()
    .from(displayDestinations)
    .where(and(eq(displayDestinations.outletId, outletId), isNull(displayDestinations.archivedAt)))
    .then((rows) => rows.map(asRouteTarget));
}

/** Business-day inputs in one read (merchant cutoff, outlet override, zone), for stamping the ticket events. */
export function ticketBusinessDay(outletId: string): Promise<BusinessDayInputs> {
  return db()
    .select({ cutoff: merchantSettings.businessDayCutoff, outletCutoff: outlets.businessDayCutoff, timeZone: merchantSettings.timezone })
    .from(outlets)
    .innerJoin(merchantSettings, eq(merchantSettings.merchantId, outlets.merchantId))
    .where(eq(outlets.id, outletId))
    .limit(1)
    .then(([r]) => {
      if (!r) throw AppError.notFound("outlet", outletId);
      return { cutoff: r.outletCutoff ?? r.cutoff, timeZone: r.timeZone };
    });
}

/**
 * One `kitchen_ticket.*` event. A change made by an order event (a fire, a void, a cancel) is one event on the order
 * listing every ticket it touched, so the fire path appends one event however many displays it reaches; a display's own
 * action is an event on its ticket.
 */
function event(at: { merchantId: string; outletId: string }, type: string, aggregate: { kind: "order" | "kitchen_ticket"; id: string }, payload: Record<string, unknown>, ctx: { principal: Principal; correlationId: string; operationId: string; idempotencyKey?: string | null; bd: BusinessDayInputs }): Promise<AppendedEvent> {
  return appendEvent({ merchantId: at.merchantId, outletId: at.outletId, type, aggregate, operationId: ctx.operationId, payload, correlationId: ctx.correlationId, idempotencyKey: ctx.idempotencyKey ?? null, businessDay: ctx.bd }, ctx.principal);
}

/** Insert one ticket per routed destination with its lines (two statements, pipelined) and emit one `kitchen_ticket.created` for the fire. */
export async function createKitchenTickets(input: { order: OrderRow; tableName: string | null; routed: { printer: DestinationRow; lines: LineRow[] }[]; round: number; courses?: Map<string, { course_no: number; name: string }>; principal: Principal; correlationId: string; operationId: string; bd: BusinessDayInputs }): Promise<string[]> {
  if (input.routed.length === 0) return [];
  const firedAt = new Date();
  const serverName = "name" in input.principal ? input.principal.name : null;
  const tickets = input.routed.map((r) => ({ id: randomUUID(), destination: r.printer, lines: r.lines }));
  if (!isDryRun()) {
    const o = input.order;
    const ticketRows = tickets.map((t) => ({ id: t.id, merchantId: o.merchantId, outletId: o.outletId, destinationId: t.destination.id, orderId: o.id, roundNo: input.round, orderNo: o.orderNo, orderType: o.orderType, tableName: input.tableName, pax: o.pax, customerName: o.customerRef?.name ?? null, serverName, firedAt }));
    const lineRows = tickets.flatMap((t) =>
      t.lines.map((l) => ({
        merchantId: input.order.merchantId,
        outletId: input.order.outletId,
        ticketId: t.id,
        orderLineId: l.id,
        productId: l.productId,
        name: l.kitchenName ?? l.name,
        quantity: l.quantity,
        modifiers: l.modifiers.map(modifierLabel),
        notes: l.notes ?? null,
        allergyFlags: l.allergyFlags,
        seatNo: l.seatNo ?? null,
        // The course and its name as they are now (copied, so a rename later does not change the ticket).
        courseNo: input.courses?.get(l.id)?.course_no ?? null,
        courseName: input.courses?.get(l.id)?.name ?? null,
        source: l.source,
        sort: l.sort,
      })),
    );
    // Pipelined on the transaction's connection: the lines follow the tickets in order, in one round trip.
    await Promise.all([db().insert(kitchenTickets).values(ticketRows), db().insert(kitchenTicketLines).values(lineRows)]);
  }
  await event(input.order, "kitchen_ticket.created", { kind: "order", id: input.order.id }, { order_id: input.order.id, round_no: input.round, tickets: tickets.map((t) => ({ ticket_id: t.id, destination_id: t.destination.id, line_ids: t.lines.map((l) => l.id) })) }, input);
  return tickets.map((t) => t.id);
}

/** A void after the fire: strike the quantity on every ticket that carries the line and flag those tickets changed. */
export async function strikeVoidedLine(input: { order: OrderRow; lineId: string; quantity: number; principal: Principal; correlationId: string; operationId: string; idempotencyKey?: string | null }): Promise<void> {
  if (isDryRun()) return;
  // One statement: the line update and the ticket flag together, so the void path gains a single round trip.
  const [changed, bd] = await Promise.all([
    tx()<{ id: string; destination_id: string }[]>`
    with struck as (
      update kitchen_ticket_lines set voided_quantity = least(quantity, voided_quantity + ${input.quantity})
      where order_line_id = ${input.lineId} and voided_quantity < quantity
      returning ticket_id
    )
    update kitchen_tickets set changed = true, changed_at = now()
    where id in (select ticket_id from struck)
    returning id, destination_id`,
    ticketBusinessDay(input.order.outletId),
  ]);
  if (changed.length === 0) return;
  await event(input.order, "kitchen_ticket.changed", { kind: "order", id: input.order.id }, { order_id: input.order.id, line_id: input.lineId, voided_quantity: input.quantity, tickets: changed.map((t) => ({ ticket_id: t.id, destination_id: t.destination_id })) }, { ...input, bd });
}

/** The order was cancelled: every ticket of it that is not already cancelled is. */
export async function cancelOrderTickets(input: { order: OrderRow; principal: Principal; correlationId: string; operationId: string; idempotencyKey?: string | null }): Promise<void> {
  if (isDryRun()) return;
  const [rows, bd] = await Promise.all([
    db()
      .update(kitchenTickets)
      .set({ status: "cancelled", cancelledAt: new Date() })
      .where(and(eq(kitchenTickets.orderId, input.order.id), ne(kitchenTickets.status, "cancelled")))
      .returning({ id: kitchenTickets.id, destinationId: kitchenTickets.destinationId }),
    ticketBusinessDay(input.order.outletId),
  ]);
  if (rows.length === 0) return;
  await event(input.order, "kitchen_ticket.cancelled", { kind: "order", id: input.order.id }, { order_id: input.order.id, tickets: rows.map((t) => ({ ticket_id: t.id, destination_id: t.destinationId })) }, { ...input, bd });
}

/* ---- Reading and acting from a display ------------------------------------ */

/**
 * The destinations a caller may see: a display station sees only the ones it is
 * assigned, and so does anyone signed in on it; other staff and agents see every
 * destination their outlet scope (RLS) allows. A POS station without a PIN
 * session sees none.
 */
export async function destinationScope(p: Principal): Promise<string[] | null> {
  const stationId = p.type === "station" ? p.stationId : p.type === "staff" ? (p.stationId ?? null) : null;
  if (!stationId) return null;
  const [st] = await db().select({ kind: stations.kind, ids: stations.displayDestinationIds }).from(stations).where(eq(stations.id, stationId)).limit(1);
  if (p.type === "staff") return st?.kind === "display" ? st.ids : null;
  if (!st || st.kind !== "display") throw new AppError("permission_denied", "Only a kitchen display station reads tickets without a PIN", { remedy: "Pair this device to a display station, or sign in with a PIN." });
  return st.ids;
}

function scopeConds(scope: string[] | null, destinationId?: string): SQL[] {
  const conds: SQL[] = [];
  if (destinationId) conds.push(eq(kitchenTickets.destinationId, destinationId));
  if (scope) conds.push(scope.length ? inArray(kitchenTickets.destinationId, scope) : sql`false`);
  return conds;
}

export type TicketView = Awaited<ReturnType<typeof loadTickets>>[number];

/**
 * Tickets with their destination and lines, oldest fire first (or the latest bump first); every open ticket unless limited.
 *
 * Courses: while the merchant has course names, each line carries the course it was sent with (`course_no`,
 * `course_name`, null for none) and each ticket the order's courses still held whose held lines route to the ticket's
 * destination (`held_courses`). With no course names none of these keys is present. The names come with the ticket
 * read (a join on the merchant's settings row), and the held lines and the routing targets in one more statement,
 * pipelined with the lines read and bounded by the orders on the board, only while courses are on.
 */
async function loadTickets(where: SQL[], order: "fired" | "bumped" = "fired", limit?: number) {
  const query = db()
    .select({ t: kitchenTickets, destinationName: displayDestinations.name, readyBy: orders.readyBy, courseNames: merchantSettings.courseNames })
    .from(kitchenTickets)
    .innerJoin(displayDestinations, eq(displayDestinations.id, kitchenTickets.destinationId))
    // The pickup time the order was taken for, as the POS shows it (review 5 W5).
    .leftJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .leftJoin(merchantSettings, eq(merchantSettings.merchantId, kitchenTickets.merchantId))
    .where(and(...where))
    .orderBy(...(order === "fired" ? [asc(kitchenTickets.firedAt), asc(kitchenTickets.id)] : [desc(kitchenTickets.bumpedAt)]));
  const rows = limit ? await query.limit(limit) : await query;
  // One merchant per request (RLS), so every row carries the same names.
  const names = rows[0]?.courseNames ?? [];
  const coursesOn = names.length > 0;
  const [lines, held] = await Promise.all([
    rows.length ? db().select().from(kitchenTicketLines).where(inArray(kitchenTicketLines.ticketId, rows.map((r) => r.t.id))).orderBy(asc(kitchenTicketLines.sort)) : Promise.resolve([]),
    coursesOn ? heldForBoard([...new Set(rows.map((r) => r.t.orderId))], [...new Set(rows.map((r) => r.t.outletId))], names.length) : Promise.resolve({ lines: [], destinations: [] }),
  ]);
  const heldAt = heldByDestination(held, rows.map((r) => r.t));
  return rows.map((r) => ({
    id: r.t.id,
    outlet_id: r.t.outletId,
    destination_id: r.t.destinationId,
    destination_name: r.destinationName,
    order_id: r.t.orderId,
    order_no: r.t.orderNo,
    order_type: r.t.orderType,
    table_name: r.t.tableName,
    customer_name: r.t.customerName,
    ready_by: r.readyBy?.toISOString() ?? null,
    pax: r.t.pax,
    round_no: r.t.roundNo,
    server_name: r.t.serverName,
    status: r.t.status,
    changed: r.t.changed,
    fired_at: r.t.firedAt.toISOString(),
    started_at: r.t.startedAt?.toISOString() ?? null,
    bumped_at: r.t.bumpedAt?.toISOString() ?? null,
    recalled_at: r.t.recalledAt?.toISOString() ?? null,
    cancelled_at: r.t.cancelledAt?.toISOString() ?? null,
    lines: lines
      .filter((l) => l.ticketId === r.t.id)
      .map((l) => ({ id: l.id, order_line_id: l.orderLineId, product_id: l.productId, name: l.name, quantity: l.quantity, voided_quantity: l.voidedQuantity, modifiers: l.modifiers, notes: l.notes, allergy_flags: l.allergyFlags, seat_no: l.seatNo, ...(coursesOn && { course_no: l.courseNo, course_name: l.courseName }), source: l.source })),
    ...(coursesOn && { held_courses: heldCourses(heldAt.get(`${r.t.orderId}|${r.t.destinationId}`) ?? [], names) }),
  }));
}

/**
 * The held lines of each (order, destination) pair on the board: each order's held lines routed across its outlet's
 * live destinations by the rules a fire uses (`routeLines`, no station), so a destination hears only of what would
 * reach it.
 */
function heldByDestination(held: { lines: HeldLine[]; destinations: DisplayTarget[] }, tickets: { orderId: string; outletId: string }[]): Map<string, HeldLine[]> {
  const out = new Map<string, HeldLine[]>();
  if (held.lines.length === 0) return out;
  const outletOf = new Map(tickets.map((t) => [t.orderId, t.outletId]));
  const byOrder = new Map<string, HeldLine[]>();
  for (const l of held.lines) byOrder.set(l.order_id, [...(byOrder.get(l.order_id) ?? []), l]);
  for (const [orderId, lines] of byOrder) {
    const targets = held.destinations.filter((d) => d.outletId === outletOf.get(orderId));
    for (const slot of routeLines(targets, lines, { orderType: "dine_in" }, null)) out.set(`${orderId}|${slot.printer.id}`, slot.lines);
  }
  return out;
}

/** Open tickets (not bumped) of an outlet in fired order, and the most recent bumped one for Recall. */
/**
 * A ticket left from an earlier business day (round 8, 10: tickets from two days before stayed on the board): its
 * order belongs to a business date before today's, and that order is finished or its day is closed. Such tickets leave
 * the board and the all-day count; the display lists them on request, to clear. A ticket of an order still open from
 * before the cutoff stays, since the kitchen may still be making it.
 */
function fromEarlierDay(today: string): SQL {
  return sql`exists (select 1 from ${orders} o where o.id = ${kitchenTickets.orderId} and o.business_date < ${today} and (o.status not in ('open', 'fired', 'ready', 'out_for_delivery') or exists (select 1 from business_day_closes c where c.outlet_id = o.outlet_id and c.business_date = o.business_date)))`;
}

async function boardToday(outletId: string): Promise<string> {
  const bd = await ticketBusinessDay(outletId);
  return businessDateFor(new Date(), bd.cutoff, bd.timeZone);
}

/**
 * Today's business date at the outlet, and the instant the current day began: its cutoff, or, once the clock's day was
 * closed early, the close (what was bumped before it belongs to the closed day).
 */
async function boardDay(outletId: string): Promise<{ today: string; start: Date }> {
  const bd = await ticketBusinessDay(outletId);
  const today = businessDateFor(new Date(), bd.cutoff, bd.timeZone);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return { today, start: closed?.closedAt ?? businessDayStart(today, bd.cutoff, bd.timeZone) };
}

/**
 * A ticket the Done list shows, and so one recall accepts: bumped ready since the business day began, of an order that
 * was not cancelled. A paid order's ticket counts, the same day: a table may still be waiting for a remake, and the
 * recall leaves the order completed. Bounded by the day's start, so the list reads one day of the index, not the outlet's
 * history.
 */
function doneToday(start: Date): SQL[] {
  return [
    eq(kitchenTickets.status, "ready"),
    isNotNull(kitchenTickets.bumpedAt),
    sql`${kitchenTickets.bumpedAt} >= ${start.toISOString()}::timestamptz`,
    sql`not exists (select 1 from ${orders} o where o.id = ${kitchenTickets.orderId} and o.status = 'cancelled')`,
  ];
}

/** Something on the ticket is still to make: a ticket whose lines were all voided is not recalled. */
const leftToMake = sql`exists (select 1 from ${kitchenTicketLines} l where l.ticket_id = ${kitchenTickets.id} and l.quantity > l.voided_quantity)`;

/** How many bumped tickets the Done list shows, latest first. */
export const DONE_LIMIT = 50;

/**
 * The board's tickets: today's, or with `earlier` those left from earlier business days, or with `done` today's bumped
 * ready tickets, the latest bump first (the display's Done list, to recall any of them); and how many tickets are left
 * from earlier days.
 */
export async function openTickets(outletId: string, scope: string[] | null, destinationId?: string, opts: { earlier?: boolean; done?: boolean } = {}) {
  const base = [eq(kitchenTickets.outletId, outletId), ...scopeConds(scope, destinationId)];
  const day = await boardDay(outletId);
  const old = fromEarlierDay(day.today);
  // The bar's Recall: the latest bump that recall accepts, so it never offers a ticket with nothing left to make (T9-3).
  const recallable = [...base, ...doneToday(day.start), leftToMake];
  if (opts.done) {
    const [done, last, [earlier]] = await Promise.all([
      loadTickets([...base, ...doneToday(day.start)], "bumped", DONE_LIMIT),
      loadTickets(recallable, "bumped", 1),
      db().select({ n: sql<number>`count(*)::int` }).from(kitchenTickets).where(and(...base, isNull(kitchenTickets.bumpedAt), old)),
    ]);
    return { open: done, lastBumped: last[0] ?? null, earlier: earlier?.n ?? 0 };
  }
  const unbumped = [...base, isNull(kitchenTickets.bumpedAt)];
  const [open, last, [earlier]] = await Promise.all([
    loadTickets([...unbumped, opts.earlier ? old : sql`not ${old}`]),
    loadTickets(recallable, "bumped", 1),
    db().select({ n: sql<number>`count(*)::int` }).from(kitchenTickets).where(and(...unbumped, old)),
  ]);
  return { open, lastBumped: last[0] ?? null, earlier: earlier?.n ?? 0 };
}

/** Every ticket of one order (any state), for the POS's ready marks. */
export function orderTickets(outletId: string, orderId: string, scope: string[] | null) {
  return loadTickets([eq(kitchenTickets.outletId, outletId), eq(kitchenTickets.orderId, orderId), ...scopeConds(scope)]);
}

/** Items still to make on the open tickets, by product: the "all day" count. */
export async function allDay(outletId: string, scope: string[] | null, destinationId?: string) {
  const rows = await db()
    .select({ productId: kitchenTicketLines.productId, name: kitchenTicketLines.name, quantity: sql<number>`sum(${kitchenTicketLines.quantity} - ${kitchenTicketLines.voidedQuantity})::int` })
    .from(kitchenTicketLines)
    .innerJoin(kitchenTickets, eq(kitchenTickets.id, kitchenTicketLines.ticketId))
    .where(and(eq(kitchenTickets.outletId, outletId), isNull(kitchenTickets.bumpedAt), ne(kitchenTickets.status, "cancelled"), sql`not ${fromEarlierDay(await boardToday(outletId))}`, ...scopeConds(scope, destinationId)))
    .groupBy(kitchenTicketLines.productId, kitchenTicketLines.name)
    .having(sql`sum(${kitchenTicketLines.quantity} - ${kitchenTicketLines.voidedQuantity}) > 0`)
    .orderBy(desc(sql`sum(${kitchenTicketLines.quantity} - ${kitchenTicketLines.voidedQuantity})`), asc(kitchenTicketLines.name));
  return rows.map((r) => ({ product_id: r.productId, name: r.name, quantity: r.quantity }));
}

export type TicketAction = "start" | "bump" | "recall";

/** The outlet a ticket belongs to (its business day decides what recall accepts); an unknown id falls through to not found. */
async function ticketOutlet(ticketId: string): Promise<string> {
  const [t] = await db().select({ outletId: kitchenTickets.outletId }).from(kitchenTickets).where(eq(kitchenTickets.id, ticketId)).limit(1);
  if (!t) throw AppError.notFound("kitchen ticket", ticketId);
  return t.outletId;
}

/**
 * The order follows its kitchen: a sent order is ready once every display ticket it sent is bumped (cancelled ones
 * aside), at least one was, and nothing is left to send (no pending or held line, a guest round waiting for staff
 * included). Moves it from fired to ready and says whether it did. A bump runs it, and so does a write that takes away
 * the last unsent line (`lines.void` before sending, `rounds.reject`), so an order the kitchen has finished never waits
 * for a line that is gone. An order whose lines reached no display is never made ready here. Call it with the order
 * row locked. `bumpVersion` for a caller that does not bump the order's version itself (the bump does not).
 */
export async function readyIfKitchenDone(orderId: string, now: Date, opts: { bumpVersion?: boolean } = {}): Promise<boolean> {
  const [o] = await db().select({ status: orders.status }).from(orders).where(eq(orders.id, orderId)).limit(1);
  if (o?.status !== "fired") return false;
  const [k] = await db()
    .select({ left: sql<number>`count(*) filter (where ${kitchenTickets.bumpedAt} is null and ${kitchenTickets.status} <> 'cancelled')::int`, bumped: sql<number>`count(*) filter (where ${kitchenTickets.bumpedAt} is not null)::int` })
    .from(kitchenTickets)
    .where(eq(kitchenTickets.orderId, orderId));
  if ((k?.left ?? 0) > 0 || (k?.bumped ?? 0) === 0) return false;
  const [unsent] = await db().select({ n: sql<number>`count(*)::int` }).from(orderLines).where(and(eq(orderLines.orderId, orderId), inArray(orderLines.status, ["pending", "held"])));
  if ((unsent?.n ?? 0) > 0) return false;
  const moved = await db()
    .update(orders)
    .set({ status: "ready", readyAt: now, ...(opts.bumpVersion && { version: sql`${orders.version} + 1` }), updatedAt: now })
    .where(and(eq(orders.id, orderId), eq(orders.status, "fired")))
    .returning({ id: orders.id });
  return moved.length > 0;
}

/**
 * Start, bump or recall one ticket. The update is conditional on the state it
 * leaves, so of two taps (or two displays) racing on one ticket the first moves
 * it and the second finds it already moved and returns it unchanged, with no
 * event. Returns whether this call changed the ticket.
 */
export async function actOnTicket(action: TicketAction, ticketId: string, p: Principal, ctx: { correlationId: string; idempotencyKey: string | null }): Promise<{ ticket: TicketView; changed: boolean; events: AppendedEvent[] }> {
  const scope = await destinationScope(p);
  const visible = [eq(kitchenTickets.id, ticketId), ...scopeConds(scope)];
  const now = new Date();
  const [row] =
    action === "start"
      ? await db().update(kitchenTickets).set({ status: "in_progress", startedAt: now }).where(and(...visible, inArray(kitchenTickets.status, ["new", "recalled"]))).returning()
      : action === "bump"
        ? // A cancelled ticket stays cancelled; bumping it only takes it off the display.
          await db().update(kitchenTickets).set({ status: sql`case when ${kitchenTickets.status} = 'cancelled' then 'cancelled'::kitchen_ticket_status else 'ready'::kitchen_ticket_status end`, bumpedAt: now }).where(and(...visible, isNull(kitchenTickets.bumpedAt))).returning()
        : // Any ticket the display's Done list offers comes back, not only the last: bumped today, its order not
          // cancelled, something on it still to make.
          await db()
            .update(kitchenTickets)
            .set({ status: "recalled", bumpedAt: null, recalledAt: now })
            .where(and(...visible, ...doneToday((await boardDay(await ticketOutlet(ticketId))).start), leftToMake))
            .returning();
  if (!row) {
    const [current] = await loadTickets(visible);
    if (!current) throw AppError.notFound("kitchen ticket", ticketId);
    // Already where the action leaves it: a double tap or the other display got there first.
    const settled = action === "start" ? current.status === "in_progress" : action === "bump" ? current.bumped_at !== null : current.bumped_at === null && current.status !== "cancelled";
    if (settled) return { ticket: current, changed: false, events: [] };
    if (action === "recall" && current.status === "ready") throw AppError.state("Only a ticket bumped today, with something still to make, can be recalled.", [], "Send the items again from the POS.");
    const allowed = current.status === "cancelled" ? ["kitchen_tickets.bump"] : current.status === "ready" ? ["kitchen_tickets.recall"] : ["kitchen_tickets.bump"];
    throw AppError.state(`The ticket is ${current.status.replace("_", " ")}`, allowed);
  }
  const type = action === "start" ? "kitchen_ticket.started" : action === "bump" ? "kitchen_ticket.bumped" : "kitchen_ticket.recalled";
  // The order follows its kitchen: once every ticket it sent is bumped it is ready (the POS shows Ready, the guest's
  // rounds show Done); a recall takes it back to sent. Written before any event, as every register write is.
  let progress: { from: string; to: string } | null = null;
  if (action !== "start") {
    // The order row is locked first, so two displays bumping its last two tickets, or a payment completing it, are taken
    // one after the other and each sees the other's write.
    const [o] = await tx()<{ status: string }[]>`select status from orders where id = ${row.orderId} for update`;
    if (action === "bump" && (await readyIfKitchenDone(row.orderId, now, { bumpVersion: true }))) progress = { from: "fired", to: "ready" };
    if (action === "recall" && o?.status === "ready") {
      progress = { from: "ready", to: "fired" };
      await db().update(orders).set({ status: "fired", readyAt: null, version: sql`${orders.version} + 1`, updatedAt: now }).where(and(eq(orders.id, row.orderId), eq(orders.status, "ready")));
    }
  }
  const bd = await ticketBusinessDay(row.outletId);
  const ctxFor = { principal: p, correlationId: ctx.correlationId, idempotencyKey: ctx.idempotencyKey, operationId: `kitchen_tickets.${action}`, bd };
  const ev = await event(row, type, { kind: "kitchen_ticket", id: row.id }, { ticket_id: row.id, destination_id: row.destinationId, order_id: row.orderId, status: row.status }, ctxFor);
  // The order's own event, so the POS order screen and the guest's phone (which follow the order) hear the kitchen at once.
  const orderEv = await event(row, "order.kitchen_progress", { kind: "order", id: row.orderId }, { order_id: row.orderId, ticket_id: row.id, round_no: row.roundNo, action, ...(progress ? { status_from: progress.from, status_to: progress.to } : {}) }, ctxFor);
  const [ticket] = await loadTickets([eq(kitchenTickets.id, row.id)]);
  return { ticket: ticket!, changed: true, events: [ev, orderEv] };
}
