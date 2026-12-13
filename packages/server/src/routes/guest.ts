import type { OpenAPIHono } from "@hono/zod-openapi";
import { modifierLabel } from "../lib/modifier-label.js";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { AllergyFlagsSchema, price, registerOperations, roleAtLeast, type OperationSpec, type OrderType } from "@sail/shared";
import { db, markDryRun, settleInvariants, tx, withTransaction, type RequestTx } from "../db/client.js";
import { channelLinks, guestRounds, guestSessions, orderLines, orders, outlets, printers, serviceRequests, tableQrTokens, tables } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted, secret } from "../lib/openapi.js";
import { appendEvent, type AppendedEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { outletVisible, type Principal } from "../auth/principal.js";
import { registerGuestResolver } from "../auth/resolve.js";
import { verifySailToken } from "../auth/tokens.js";
import { applyRls } from "../middleware/pipeline.js";
import { serveStream } from "../sse/stream.js";
import { compileMenu } from "../services/menu.js";
import { buildLines, type LineInput } from "../services/lines.js";
import { assertCoursesOn, courseNamesFor, coursePlan, heldCourseNos, presentedCourseNo, unsentCourseLines, type UnsentCourseLine } from "../services/courses.js";
import { settleWithNothingUnsent } from "../services/payments.js";
import { bumpVersion, loadSnapshot, lockOrder, nextOrderNo, orderClosed, paidTotal, pricingLineOf, registerOrderClosedHook, repriceOrder } from "../services/orders.js";
import { orderTaxSettings } from "../services/tax.js";
import { createKitchenJobs, insertJob } from "../services/printing.js";
import { markSoldOutUntil, releaseDailyCap } from "./catalogue.js";
import { registerFloorExtra } from "./orders.js";
import { LocaleSettingsSchema, localeSettingsFor } from "./org.js";
import { businessDayInputs, currentBusinessDate, printLocale } from "../services/business-day.js";
import { businessDateFor, nextCutoff } from "../lib/time.js";
import { asSystem, bindSessionToTableOrder, checkLimit, createGuestSession, enforceLimit, guestOrderView, openOrderIdForTable, phoneAdmitted, qrSheetPdf, RATE, recordHit, revokeSessionsForOrder, rotateTableToken, toRequest, toRound } from "../services/guest.js";

const op = (o: Partial<OperationSpec> & { op: string; summary: string; description: string }): OperationSpec => ({ tier: "T1", minRole: null, overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["guest"], emits: [], mcp: { expose: true, toolsets: ["guest"] }, ...o });

registerOperations({
  "guest_sessions.create": op({ op: "guest_sessions.create", summary: "Start a guest session from a table QR code", description: "Exchanges the table token for a short-lived guest token scoped to the table and its open order. Rate-limited per device and per table. Ordering is possible only while the table has an open order, unless the channel allows opening on first scan.", tier: "T0", principals: [], mcp: { expose: false, toolsets: [] } }),
  "guest.order": op({ op: "guest.order", summary: "What the table has ordered", description: "The table's lines (menu prices only, no fees or totals), round statuses, the guest's requests, and whether ordering is possible (`can_order`). A session started before the table was seated is bound to the table's order here, so no new session is needed.", tier: "T0" }),
  "rounds.submit": op({ op: "rounds.submit", summary: "Send a round to the table's order", description: "Lines in the same shape as lines.add, validated against the channel menu, availability and caps. With hold orders on, the round waits for staff acceptance. With it off, it fires and prints straight away from the seating's first phone and from a phone staff have accepted a round from; another phone's round waits for staff acceptance first. A round sent at once goes out whole, even into a course staff are holding: no staff step sees it, so none of its lines is kept back (rounds.accept keeps a line of a held course held). Never takes payment.", emits: ["round.submitted", "line.added", "order.repriced", "order.fired"] }),
  "rounds.quote": op({ op: "rounds.quote", summary: "Price a round before it is sent", description: "Prices the given lines (the same shape as rounds.submit) against the channel menu as the register would: each line's amount (menu price and choices, before discounts) and the round's total of those amounts, which are the amounts the table's order then shows for them. Pure: writes nothing and reserves no daily cap.", tier: "T0" }),
  "service_requests.create": op({ op: "service_requests.create", summary: "Call staff", description: "One of the channel's configured requests or `call_for_bill`, which also marks the table as bill requested. Rate-limited.", emits: ["service_request.created", "order.bill_requested"] }),
  "guest.stream": op({ op: "guest.stream", summary: "Guest live-update stream (SSE)", description: "Signals changes to the table's order (round accepted, order ready). Poll guest.order when there is no order yet.", tier: "T0", mcp: { expose: false, toolsets: [] } }),
  "rounds.list": op({ op: "rounds.list", summary: "QR rounds of an outlet", description: "Pending rounds waiting for acceptance, and recent decided ones. While the merchant has course names, each line has `course_no`, read as on the order (null for none, for a number beyond the list and on an order that is not dine-in), so a POS can label an accept by course.", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read"] } }),
  "rounds.accept": op({ op: "rounds.accept", summary: "Accept a held QR round", description: "Fires the round's lines and prints kitchen tickets. With `hold_later` (dine-in, while the merchant has course names), the next course is the lowest course with a pending line or a line of the round being accepted, leaving out every course the order holds (one with a held unsent line, such as one held by staff): a held course is never the next one, even with a pending line in it, since the round's lines there stay held. The round's lines of that course and its lines with no course are sent, and only the round's own lines of later courses stay held, as the order's own held lines, in the same transaction (no `course.held`: those lines were held while the round waited and their status does not change). The order's other lines stay as they are, pending lines of an earlier course included. With or without `hold_later`, a line of the round whose course the order already holds (it has a held unsent line) stays held with that course, as a line staff add there would, and that course is never the next one. Send a later course by name afterwards with orders.fire and its `course_no`. `hold_later` is refused while the merchant has no course names (400, `details.reason: \"courses_off\"`). The body takes no course field: `course_no` (with or without `hold_later`) or any other field whose name starts with `course` is refused (400 `validation`, `details.field`), never ignored. The accepted lines are priced either way (`order.repriced`). The round reads `fired` once any of its lines is sent: a round kept wholly held stays `accepted` until a send by course sends one of its lines. On the guest's phone a round is done once none of its lines is pending or held and every line it sent is bumped, so a round whose held lines staff all removed reads done, not accepted for ever.", tier: "T2", minRole: "server", dryRun: true, principals: ["staff", "agent"], emits: ["round.accepted", "order.fired", "print_job.created", "order.repriced"], mcp: { expose: true, toolsets: ["pos.order"] } }),
  "rounds.reject": op({ op: "rounds.reject", summary: "Reject a held QR round", description: "Removes the round's lines with the given reason and releases daily caps. When the round's guest opened the order and nothing else is on it (no other item, nothing sent, no payment), the order is cancelled (\"QR order rejected\") and the table freed; the guest's phone keeps its session. An order paid while the round waited completes; an order whose display tickets were all bumped while the round waited turns ready (`order.status_changed`). `sold_out_product_ids` (staff, Cashier or above) marks those of the round's products sold out for today in the same request, so a lost reply never leaves the round rejected and the item still on sale.", tier: "T2", minRole: "server", reasonRequired: true, dryRun: true, principals: ["staff", "agent"], emits: ["round.rejected", "line.voided", "order.cancelled", "order.completed", "order.status_changed", "stock.sold_out"], mcp: { expose: true, toolsets: ["pos.order"] } }),
  "service_requests.list": op({ op: "service_requests.list", summary: "Table requests of an outlet", description: "Open and recently acknowledged requests.", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read"] } }),
  "service_requests.waiting": op({ op: "service_requests.waiting", summary: "Open table requests for a locked station", description: "For the paired device before anyone signs in (its station token): the open requests of the station's own outlet, newest first, with only the table, the request type and when it was made. No guest name and no order. Acknowledging still needs a signed-in staff member (service_requests.acknowledge).", tier: "T0", principals: ["station"], mcp: { expose: false, toolsets: [] } }),
  "service_requests.acknowledge": op({ op: "service_requests.acknowledge", summary: "Acknowledge a table request", description: "Marks the request done. An agent may acknowledge at most 60 an hour.", agentPerHour: 60, minRole: "server", principals: ["staff", "agent"], emits: ["service_request.acknowledged"], mcp: { expose: true, toolsets: ["pos.order"] } }),
  "tables.rotate_qr_token": op({ op: "tables.rotate_qr_token", summary: "Rotate a table's QR token", description: "Old QR codes for the table stop working. Admin.", tier: "T3", minRole: "admin", principals: ["staff"], emits: ["table.qr_rotated"], mcp: { expose: false, toolsets: [] } }),
  "tables.qr_sheet": op({ op: "tables.qr_sheet", summary: "Printable QR sheet (PDF)", description: "A PDF of every table's current QR card at the outlet, for ordinary printers. It never rotates a code, so the cards already on the tables keep working; a table with no code gets its first one, and a code from before codes could be reprinted is replaced once. Admin.", tier: "T3", minRole: "admin", principals: ["staff"], emits: [], mcp: { expose: false, toolsets: [] } }),
  "tables.rotate_all_qr_tokens": op({ op: "tables.rotate_all_qr_tokens", summary: "Rotate every QR code at an outlet", description: "Every table's QR token at the outlet is replaced: the printed cards stop working at once (for example after cards were photographed). Print the sheet again afterwards. Admin.", tier: "T3", minRole: "admin", principals: ["staff"], emits: ["table.qr_rotated"], mcp: { expose: false, toolsets: [] } }),
});

/**
 * Why the session's order closed, for the phone's last screen: paid in full (`order_paid`), or cancelled by staff
 * (`order_cancelled`, live-test final2 C-6), so neither reads like a timeout.
 */
async function orderClosedReason(t: RequestTx, orderId: string | null): Promise<"order_paid" | "order_cancelled" | null> {
  if (!orderId) return null;
  const [o] = await t.db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId)).limit(1);
  return o?.status === "completed" ? "order_paid" : o?.status === "cancelled" ? "order_cancelled" : null;
}

/** The table's code was rotated at or after this instant (the rotation that ended the session, or a later one). */
async function rotatedSince(t: RequestTx, tableId: string, since: Date): Promise<boolean> {
  const [rotated] = await t.db.select({ id: tableQrTokens.id }).from(tableQrTokens).where(and(eq(tableQrTokens.tableId, tableId), gte(tableQrTokens.rotatedAt, since))).limit(1);
  return !!rotated;
}

/** How long after the payment a void or a reopen still brings the table's phones back: past it, the party has left. */
const REOPEN_BRINGS_PHONES_BACK_MS = 30 * 60_000;

/**
 * A session the order's payment ended works again when the order is open again (a voided payment, a reopen), within
 * half an hour of the payment, and only if the table's code has not been rotated since (a rotation after the payment
 * found the session already ended and could not mark it, review 4 independent review).
 */
async function orderOpenAgain(t: RequestTx, s: { orderId: string | null; tableId: string; revokedAt: Date | null; expiresAt: Date }): Promise<boolean> {
  if (!s.orderId || !s.revokedAt || s.expiresAt.getTime() < Date.now() || Date.now() - s.revokedAt.getTime() > REOPEN_BRINGS_PHONES_BACK_MS) return false;
  if (await rotatedSince(t, s.tableId, s.revokedAt)) return false;
  const [o] = await t.db.select({ status: orders.status }).from(orders).where(eq(orders.id, s.orderId)).limit(1);
  return !!o && ["open", "fired", "ready", "out_for_delivery"].includes(o.status);
}

/* ---- Guest principal ---- */
const toGuestPrincipal = (s: typeof guestSessions.$inferSelect) => ({ type: "guest" as const, id: s.id, merchantId: s.merchantId, outletId: s.outletId, brandId: s.brandId, tableId: s.tableId, orderId: s.orderId, channelLinkId: s.channelLinkId, sessionId: s.id });

registerGuestResolver(async (token: string, t: RequestTx, opts) => {
  const claims = await verifySailToken(token, "guest");
  const [s] = await t.db.select().from(guestSessions).where(eq(guestSessions.id, claims.session_id!)).limit(1);
  if (s?.revokedAt) {
    // Ended by "Rotate code", or the code was rotated after the session ended (paid, then a new code): the card this
    // phone scanned no longer works, so starting again from it would dead-end (D-N1, review 5 W5). A rotation marks the
    // old code with the same instant it ends the sessions with.
    if (await rotatedSince(t, s.tableId, s.revokedAt)) throw new AppError("unauthenticated", "This table has a new QR code", { remedy: "Scan the code on the table again to keep ordering.", details: { reason: "code_rotated" } });
    // Ended because the table's bill was paid, or staff cancelled the order: the phone says which rather than reading like a timeout.
    const closed = await orderClosedReason(t, s.orderId);
    // Paid, on the stream: the phone may listen (only) for a void or a reopen, also after a reload (review 5 W1).
    if (closed === "order_paid" && opts?.paidHeld && s.expiresAt.getTime() >= Date.now()) return { ...toGuestPrincipal(s), paidHeld: true as const };
    if (closed === "order_paid") throw new AppError("unauthenticated", "The bill is paid", { remedy: "Thank you. Scan the table's QR code to order again.", details: { reason: "order_paid" } });
    if (closed === "order_cancelled") throw new AppError("unauthenticated", "The restaurant cancelled this order", { remedy: "Ask a member of staff, or scan the table's QR code to order again.", details: { reason: "order_cancelled" } });
    // Ended because the order was paid, and the order is open again (a payment voided, the order reopened): the phone is
    // back on its order, with its own rounds, as every phone at the table is (review 4 U4). Only the close ends a session
    // whose order is still open; a rotation and an expiry were answered above and below.
    if (await orderOpenAgain(t, s)) {
      await t.db.update(guestSessions).set({ revokedAt: null }).where(eq(guestSessions.id, s.id));
      s.revokedAt = null;
    }
  }
  if (!s || s.revokedAt || s.expiresAt.getTime() < Date.now()) throw new AppError("unauthenticated", "This table session has ended", { remedy: "Scan the table's QR code again." });
  await t.db.update(guestSessions).set({ lastSeenAt: new Date() }).where(eq(guestSessions.id, s.id));
  return toGuestPrincipal(s);
});

registerFloorExtra(async (outletId) => {
  const [pending, reqs] = await Promise.all([
    db().select({ orderId: guestRounds.orderId, n: sql<number>`count(*)::int` }).from(guestRounds).where(and(eq(guestRounds.outletId, outletId), eq(guestRounds.status, "pending"))).groupBy(guestRounds.orderId),
    db().select({ tableId: serviceRequests.tableId, n: sql<number>`count(*)::int` }).from(serviceRequests).where(and(eq(serviceRequests.outletId, outletId), eq(serviceRequests.status, "open"))).groupBy(serviceRequests.tableId),
  ]);
  return { pending_rounds_by_order: Object.fromEntries(pending.map((p) => [p.orderId, p.n])), requests_by_table: Object.fromEntries(reqs.map((r) => [r.tableId, r.n])) };
});

// Whoever closed the order (a guest, an agent), the register ends its guest sessions.
// The table's open requests ("Bill, please", a waiter call) close with its order, in the same register operation, so the
// Now rail and the floor's bell never outlive a table that is paid, cancelled or free.
registerOrderClosedHook(async (orderId) => {
  await asSystem(async () => {
    await revokeSessionsForOrder(orderId);
    const [o] = await db().select({ tableId: orders.tableId }).from(orders).where(eq(orders.id, orderId)).limit(1);
    const forThisOrder = o?.tableId ? or(eq(serviceRequests.orderId, orderId), and(eq(serviceRequests.tableId, o.tableId), isNull(serviceRequests.orderId))) : eq(serviceRequests.orderId, orderId);
    await db().update(serviceRequests).set({ status: "acknowledged", acknowledgedAt: new Date(), acknowledgedByName: "Closed with the order" }).where(and(eq(serviceRequests.status, "open"), forThisOrder!));
  });
});

const LineInputSchema = z.object({ line_id: z.uuid(), product_id: z.uuid(), quantity: z.number().int().min(1).max(50), modifiers: z.array(z.object({ group_id: z.uuid(), product_id: z.uuid(), quantity: z.number().int().min(1).max(20).optional() })).max(40).optional(), notes: untrusted(z.string().max(200).nullable().optional()), allergy_flags: AllergyFlagsSchema.optional().describe("The guest's allergies, for the kitchen: codes from the allergen list, in any order; a code sent twice is kept once. Left out or empty: none."), seat_no: z.number().int().min(1).max(99).nullable().optional() });

const REJECTED_CANCEL_REASON = "QR order rejected";

/**
 * After a rejected round (M2): an order a guest's scan opened that now holds no live line, has nothing sent and no
 * payment is closed as cancelled, so the table is free again. An order staff opened (they seated the table) stays open.
 * The table's phones are unbound from the order rather than ended, so they keep showing the rejection and can order
 * again. Call with the order locked; returns whether it cancelled.
 */
async function cancelIfEmptyAfterReject(order: typeof orders.$inferSelect, now: Date): Promise<boolean> {
  if (order.channel !== "scan_to_order" || order.openedBy != null) return false;
  if (!["open", "fired", "ready"].includes(order.status)) return false;
  const [row] = await db()
    .select({ live: sql<number>`count(*) filter (where ${orderLines.status} <> 'voided')::int`, sent: sql<number>`count(*) filter (where ${orderLines.firedAt} is not null)::int` })
    .from(orderLines)
    .where(eq(orderLines.orderId, order.id));
  if ((row?.live ?? 0) > 0 || (row?.sent ?? 0) > 0) return false;
  if ((await paidTotal(order.id)) > 0) return false;
  await db().update(orders).set({ status: "cancelled", cancelledAt: now, cancelReason: REJECTED_CANCEL_REASON }).where(eq(orders.id, order.id));
  await asSystem(() => db().update(guestSessions).set({ orderId: null }).where(and(eq(guestSessions.orderId, order.id), isNull(guestSessions.revokedAt))));
  await orderClosed(order.id);
  return true;
}

function guestOnly(p: Principal): Extract<Principal, { type: "guest" }> {
  if (p.type !== "guest") throw new AppError("permission_denied", "Guest endpoints need a table session", { remedy: "Scan the table's QR code." });
  return p;
}

export function guestRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "guest_sessions.create", method: "post", path: "/v1/guest/sessions", tags: ["guest"], request: { body: jsonBody(z.object({ token: secret(z.string().min(10).max(200)), device_id: z.string().min(8).max(120), guest_name: untrusted(z.string().max(40).optional(), "guest_name", "added_by", "opened_by") })) }, responses: { 201: jsonResponse(dataResponse(z.object({ guest_token: secret(z.string()), session_id: z.string(), table: z.object({ id: z.string(), name: z.string() }), outlet: z.object({ id: z.string(), name: z.string() }), brand_id: z.string(), channel_link_id: z.string(), order_open: z.boolean(), can_order: z.boolean(), hold_orders: z.boolean(), service_requests: z.array(z.string()), expires_at: z.string(), settings: LocaleSettingsSchema }))), ...errorResponses } }, async (c) => {
    const b = c.req.valid("json");
    const result = await withTransaction(async (t) => {
      const r = await createGuestSession({ token: b.token, deviceId: b.device_id, guestName: b.guest_name ?? null });
      const [outlet] = await t.db.select({ id: outlets.id, name: outlets.name }).from(outlets).where(eq(outlets.id, r.table.outletId)).limit(1);
      await appendEvent({ merchantId: r.session.merchantId, outletId: r.session.outletId, type: "guest_session.started", aggregate: { kind: "table", id: r.table.id }, operationId: "guest_sessions.create", payload: { session_id: r.session.id, order_id: r.session.orderId }, actor: { principal_type: "guest", principal_id: r.session.id, role: null }, correlationId: c.get("correlationId") });
      return { ...r, outlet: outlet!, settings: await localeSettingsFor(r.session.merchantId) };
    });
    return c.json({ data: { guest_token: result.sessionToken, session_id: result.session.id, table: { id: result.table.id, name: result.table.name }, outlet: result.outlet, brand_id: result.link.brandId, channel_link_id: result.link.id, order_open: result.orderOpen, can_order: result.orderOpen || result.link.openOnFirstScan, hold_orders: result.link.holdOrders, service_requests: result.link.serviceRequests, expires_at: result.session.expiresAt.toISOString(), settings: result.settings } }, 201);
  });

  defineOp(app, { op: "guest.order", method: "get", path: "/v1/guest/order", tags: ["guest"], responses: { 200: jsonResponse(dataResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = guestOnly(c.get("principal"));
    return c.json({ data: await guestOrderView(p) }, 200);
  });

  defineOp(app, { op: "rounds.submit", method: "post", path: "/v1/guest/rounds", tags: ["guest"], request: { body: jsonBody(z.object({ round_id: z.uuid(), lines: z.array(LineInputSchema).min(1).max(30), guest_name: untrusted(z.string().max(40).optional(), "guest_name", "added_by", "opened_by"), notes: untrusted(z.string().max(200).optional()) })) }, responses: { 201: jsonResponse(dataResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = guestOnly(c.get("principal"));
    const b = c.req.valid("json");
    await checkLimit(p.merchantId, `round:sess:${p.sessionId}`, RATE.roundsPerSession, "orders from this phone");
    await enforceLimit(p.merchantId, `round:table:${p.tableId}`, RATE.roundsPerTable, "orders at this table");
    const [link] = await db().select().from(channelLinks).where(eq(channelLinks.id, p.channelLinkId)).limit(1);
    if (!link?.enabled) throw new AppError("unavailable", "Ordering from your phone is switched off", { remedy: "Please order with a member of staff." });
    const [session] = await db().select().from(guestSessions).where(eq(guestSessions.id, p.sessionId)).limit(1);
    const menu = await compileMenu(link.id, new Date());
    const bd = await businessDayInputs(p.merchantId, p.outletId);
    const today = businessDateFor(new Date(), bd.cutoff, bd.timeZone);

    const result = await asSystem(async () => {
      let orderId = session!.orderId ?? (await openOrderIdForTable(p.tableId));
      let openedNow = false;
      if (!orderId) {
        if (!link.openOnFirstScan) throw new AppError("state_conflict", "Your table isn't ready for ordering yet", { remedy: "Ask a member of staff to seat you.", details: { table_not_open: true } });
        const tax = await orderTaxSettings(p.merchantId, p.outletId);
        const now = new Date();
        const [row] = await db().insert(orders).values({ id: crypto.randomUUID(), merchantId: p.merchantId, outletId: p.outletId, brandId: link.brandId, channelLinkId: link.id, channel: "scan_to_order", orderType: "dine_in", orderNo: await nextOrderNo(p.outletId, p.merchantId, "scan_to_order"), tableId: p.tableId, businessDate: await currentBusinessDate(p.merchantId, p.outletId, now), taxMode: tax.taxMode, taxRounding: tax.taxRounding, taxRates: tax.taxRates, openedAt: now, openedByName: b.guest_name ?? "Guest" }).returning();
        orderId = row!.id;
        openedNow = true;
        await appendEvent({ merchantId: p.merchantId, outletId: p.outletId, type: "order.opened", aggregate: { kind: "order", id: orderId, version: 1 }, operationId: "rounds.submit", payload: { order_no: row!.orderNo, order_type: "dine_in", table_id: p.tableId, source: "guest" }, correlationId: c.get("correlationId"), businessDay: bd }, p);
      }
      if (session!.orderId !== orderId) await db().update(guestSessions).set({ orderId }).where(eq(guestSessions.id, p.sessionId));
      const order = await lockOrder(orderId);
      if (!["open", "fired", "ready"].includes(order.status)) throw new AppError("state_conflict", "This table's order is closed", { remedy: "Ask a member of staff." });
      const [maxRow] = await db().select({ max: sql<number>`coalesce(max(${orderLines.sort}), -1)` }).from(orderLines).where(eq(orderLines.orderId, orderId));
      const built = await buildLines(menu, b.lines as LineInput[], { orderType: order.orderType, outletId: p.outletId, today, source: "guest", addedBy: null, addedByName: b.guest_name ?? session!.guestName ?? "Guest", allowOpenPrice: false, startSort: Number(maxRow?.max ?? -1) + 1 });
      // Hold orders off: a new phone's first round still waits for staff, so a photo of the table's code cannot order on its own.
      const hold = link.holdOrders || !(await phoneAdmitted(orderId, session!.deviceHash));
      await db().insert(orderLines).values(built.map((l) => ({ ...l, orderId, merchantId: p.merchantId, outletId: p.outletId, roundId: b.round_id, status: (hold ? "held" : "pending") as "held" | "pending" })));
      await db().insert(guestRounds).values({ id: b.round_id, merchantId: p.merchantId, outletId: p.outletId, orderId, guestSessionId: p.sessionId, tableId: order.tableId ?? p.tableId, status: hold ? "pending" : "accepted", lineIds: built.map((l) => l.id!), guestName: b.guest_name ?? session!.guestName ?? null, notes: b.notes ?? null });
      // Price first, append events last (the first append locks the outlet's sequence counter until commit).
      await repriceOrder(orderId);
      const version = await bumpVersion(orderId);
      await settleInvariants();
      const events: AppendedEvent[] = [];
      events.push(await appendEvent({ merchantId: p.merchantId, outletId: p.outletId, type: "round.submitted", aggregate: { kind: "order", id: orderId, version: order.version }, operationId: "rounds.submit", payload: { round_id: b.round_id, line_ids: built.map((l) => l.id), held: hold, guest_name: b.guest_name ?? null }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
      let warnings: string[] = [];
      // Sent at once, the round goes out whole, even into a course staff are holding: no staff step would ever see a line
      // kept back, so the guest's food would wait unseen. `rounds.accept` applies `heldCourseNos`; staff are looking then.
      if (!hold) warnings = await fireRound(c.get("correlationId"), p, order, b.round_id, bd);
      events.push(await appendEvent({ merchantId: p.merchantId, outletId: p.outletId, type: "order.repriced", aggregate: { kind: "order", id: orderId, version }, operationId: "rounds.submit", payload: { source: "guest" }, correlationId: c.get("correlationId"), businessDay: bd }, p));
      return { orderId, openedNow, hold, warnings };
    });
    await recordHit(p.merchantId, `round:sess:${p.sessionId}`, RATE.roundsPerSession);
    // The guest's RLS scope was set at request start; the order may have been opened in this request.
    await tx()`select set_config('app.current_order', ${result.orderId}, true)`;
    const view = await guestOrderView({ ...p, orderId: result.orderId });
    return c.json({ data: { round_id: b.round_id, status: result.hold ? "pending" : "accepted", order_opened: result.openedNow, ...view } }, 201);
  });

  defineOp(app, { op: "rounds.quote", method: "post", path: "/v1/guest/rounds/quote", tags: ["guest"], request: { body: jsonBody(z.object({ lines: z.array(LineInputSchema).min(1).max(30) })) }, responses: { 200: jsonResponse(dataResponse(z.object({ lines: z.array(z.object({ line_id: z.string(), quantity: z.number().int(), amount: z.number().int() })), total: z.number().int() }))), ...errorResponses } }, async (c) => {
    const p = guestOnly(c.get("principal"));
    const b = c.req.valid("json");
    // A phone prices its basket as it changes, two a second at most; the hit is kept although the quote rolls back.
    await enforceLimit(p.merchantId, `quote:sess:${p.sessionId}`, RATE.quotesPerSession, "price checks from this phone");
    const [link] = await db().select().from(channelLinks).where(eq(channelLinks.id, p.channelLinkId)).limit(1);
    if (!link?.enabled) throw new AppError("unavailable", "Ordering from your phone is switched off", { remedy: "Please order with a member of staff." });
    const menu = await compileMenu(link.id, new Date());
    const bd = await businessDayInputs(p.merchantId, p.outletId);
    const today = businessDateFor(new Date(), bd.cutoff, bd.timeZone);
    const priced = await asSystem(async () => {
      // A table the POS opened prices at its own order type, as the send would.
      const orderId = await openOrderIdForTable(p.tableId);
      const [order] = orderId ? await db().select({ orderType: orders.orderType }).from(orders).where(eq(orders.id, orderId)).limit(1) : [];
      const orderType = (order?.orderType ?? "dine_in") as OrderType;
      const built = await buildLines(menu, b.lines as LineInput[], { orderType, outletId: p.outletId, today, source: "guest", addedBy: null, addedByName: null, allowOpenPrice: false, startSort: 0 });
      const tax = await orderTaxSettings(p.merchantId, p.outletId);
      // The line amounts are the base the register stores on each line (menu price and choices, before any rule), so
      // no rule is applied here: what this returns is what "Our table" shows for the same lines once they are sent.
      return price(
        { order_type: orderType, channel: "scan_to_order", outlet_id: p.outletId, brand_id: link.brandId, customer_group_ids: [], manual_applications: [], lines: built.map((l) => pricingLineOf({ id: l.id!, productId: l.productId, categoryId: l.categoryId ?? null, parentCategoryId: l.parentCategoryId ?? null, tags: l.tags ?? [], hasDeposit: l.hasDeposit ?? false, taxClassId: l.taxClassId, quantity: l.quantity, basePrice: l.basePrice, pricesByOrderType: l.pricesByOrderType ?? {}, openPrice: l.openPrice ?? null, modifiers: l.modifiers ?? [], name: l.name })) },
        [],
        { tax_mode: tax.taxMode, tax_rounding: tax.taxRounding, tax_rates: tax.taxRates, now: new Date().toISOString(), frozen: null },
      );
    });
    // Building the lines checked the day's caps the way a send would; nothing of that is kept.
    markDryRun();
    c.set("dryRun", true);
    return c.json({ data: { lines: priced.lines.map((l) => ({ line_id: l.line_id, quantity: l.quantity, amount: l.base_amount })), total: priced.totals.subtotal } }, 200);
  });

  defineOp(app, { op: "service_requests.create", method: "post", path: "/v1/guest/requests", tags: ["guest"], request: { body: jsonBody(z.object({ type: z.string().min(1).max(40), guest_name: untrusted(z.string().max(40).optional(), "guest_name", "added_by", "opened_by") })) }, responses: { 201: jsonResponse(dataResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = guestOnly(c.get("principal"));
    const b = c.req.valid("json");
    const [link] = await db().select().from(channelLinks).where(eq(channelLinks.id, p.channelLinkId)).limit(1);
    if (!link) throw AppError.notFound("channel");
    if (b.type !== "call_for_bill" && !link.serviceRequests.includes(b.type)) throw AppError.validation(`"${b.type}" is not a request this table can make`, { remedy: `Choose one of: ${[...link.serviceRequests, "call_for_bill"].join(", ")}.` });
    await enforceLimit(p.merchantId, `req:${p.tableId}:${b.type}`, RATE.requestsPerTableType, "requests of this kind");
    const bd = await businessDayInputs(p.merchantId, p.outletId);
    const data = await asSystem(async () => {
      const orderId = (await db().select({ id: guestSessions.orderId }).from(guestSessions).where(eq(guestSessions.id, p.sessionId)).limit(1))[0]?.id ?? null;
      const [row] = await db().insert(serviceRequests).values({ merchantId: p.merchantId, outletId: p.outletId, tableId: p.tableId, orderId, guestSessionId: p.sessionId, type: b.type, guestName: b.guest_name ?? null }).returning();
      if (b.type === "call_for_bill" && orderId) await db().update(orders).set({ billRequestedAt: new Date() }).where(and(eq(orders.id, orderId), isNull(orders.billRequestedAt)));
      await appendEvent({ merchantId: p.merchantId, outletId: p.outletId, type: "service_request.created", aggregate: { kind: "table", id: p.tableId }, operationId: "service_requests.create", payload: { request_id: row!.id, type: b.type, order_id: orderId }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p);
      if (b.type === "call_for_bill" && orderId) await appendEvent({ merchantId: p.merchantId, outletId: p.outletId, type: "order.bill_requested", aggregate: { kind: "order", id: orderId }, operationId: "service_requests.create", payload: { source: "guest" }, correlationId: c.get("correlationId"), businessDay: bd }, p);
      if (link.serviceRequestPrinterId) {
        const [printer] = await db().select().from(printers).where(and(eq(printers.id, link.serviceRequestPrinterId), isNull(printers.archivedAt))).limit(1);
        const [table] = await db().select({ name: tables.name }).from(tables).where(eq(tables.id, p.tableId)).limit(1);
        const [outlet] = await db().select({ name: outlets.name }).from(outlets).where(eq(outlets.id, p.outletId)).limit(1);
        if (printer) {
          const job = await insertJob({ merchantId: p.merchantId, outletId: p.outletId, printer, kind: "service_slip", payload: { template: "service_slip", data: { header: { outlet_name: outlet?.name ?? "Outlet", brand_name: "Table request", order_no: orderId ? "QR" : "—", order_type: "dine_in", table_name: table?.name, printed_at: new Date().toISOString(), job_id: "pending", ...(await printLocale(p.merchantId)) }, request_type: b.type === "call_for_bill" ? "Call for bill" : b.type, guest_name: b.guest_name ?? undefined } }, orderId, principal: p, correlationId: c.get("correlationId") });
          await db().update(serviceRequests).set({ printJobId: job.id }).where(eq(serviceRequests.id, row!.id));
        }
      }
      return toRequest(row!);
    });
    return c.json({ data }, 201);
  });

  defineOp(app, { op: "guest.stream", method: "get", path: "/v1/guest/stream", tags: ["guest"], responses: { 200: { description: "text/event-stream: hello, change, resync for the table's order; ended (then the stream closes) once the table session has ended", content: { "text/event-stream": { schema: z.string() } } }, ...errorResponses } }, async (c) => {
    const p = guestOnly(c.get("principal"));
    const orderId = await withTransaction(async (t) => {
      await applyRls(t, p);
      return bindSessionToTableOrder(p);
    });
    if (!orderId) throw AppError.state("No order yet for this table", [], "Ask staff to seat you, then try again.");
    // Paying or closing the order ends its guest sessions in the same transaction (a cancel after a rejected round
    // unbinds them instead), and so does rotating the table's code: the phone hears `ended`, with the reason the
    // resolver's 401 would give (`code_rotated`), and sends nothing more with the session. After a payment the stream
    // stays open: a later `change` means the order is open again and the session works.
    const ended = () =>
      withTransaction(async (t) => {
        const [s] = await t.db.select({ revokedAt: guestSessions.revokedAt, expiresAt: guestSessions.expiresAt, tableId: guestSessions.tableId, orderId: guestSessions.orderId }).from(guestSessions).where(eq(guestSessions.id, p.sessionId)).limit(1);
        if (s && !s.revokedAt && s.expiresAt.getTime() >= Date.now()) return null;
        if (s?.revokedAt) {
          if (await rotatedSince(t, s.tableId, s.revokedAt)) return { reason: "code_rotated" };
          const closed = await orderClosedReason(t, orderId);
          if (closed) return { reason: closed };
          // Paid, then open again (a payment voided, the order reopened): the session works again, as on its next request.
          if (await orderOpenAgain(t, s)) {
            await t.db.update(guestSessions).set({ revokedAt: null }).where(eq(guestSessions.id, p.sessionId));
            return null;
          }
        }
        return {};
      });
    // The table's events too: a rotated code ends the session on every open phone at once, not on its next request.
    // From the outlet, only its stock changes: an item marked sold out (a QR order rejected as sold out, say) leaves the
    // open menu within a moment, not on the next reload (live-test final2 C-2).
    const outletKey = `outlet:${p.outletId}`;
    return serveStream(
      c,
      [`order:${orderId}`, `table:${p.tableId}`, outletKey],
      { order_id: orderId },
      (n, key) => (key === outletKey ? n.kind === "event" && n.type.startsWith("stock.") : n.kind === "resync" || (n.kind === "event" && (n.aggregate_id === orderId || n.aggregate_id === p.tableId))),
      ended,
      // Paid: the phone shows its paid screen and keeps listening, so a void or a reopen brings it back without a request.
      (end) => end.reason === "order_paid",
    );
  });

  /* ---- Staff side ---- */

  defineOp(app, { op: "rounds.list", method: "get", path: "/v1/outlets/{id}/rounds", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), query: z.object({ status: z.enum(["pending", "accepted", "rejected", "fired"]).optional() }) }, responses: { 200: jsonResponse(listResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const q = c.req.valid("query");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const rows = await db().select().from(guestRounds).where(and(eq(guestRounds.outletId, id), q.status ? eq(guestRounds.status, q.status) : sql`true`)).orderBy(asc(guestRounds.submittedAt), asc(guestRounds.id)).limit(200);
    const lineIds = rows.flatMap((r) => r.lineIds);
    const lines = lineIds.length ? await db().select().from(orderLines).where(inArray(orderLines.id, lineIds)) : [];
    const tableRows = rows.length ? await db().select({ id: tables.id, name: tables.name }).from(tables).where(inArray(tables.id, rows.map((r) => r.tableId))) : [];
    // Each line's course, by the order's read rules (`presentedCourseNo`), so a POS can label an accept by course; absent
    // while the merchant has no course names, as on the order.
    const names = rows.length ? await courseNamesFor(p.merchantId) : [];
    const orderTypes = names.length ? new Map((await db().select({ id: orders.id, orderType: orders.orderType }).from(orders).where(inArray(orders.id, [...new Set(rows.map((r) => r.orderId))]))).map((o) => [o.id, o.orderType])) : new Map<string, string>();
    const course = (r: typeof guestRounds.$inferSelect, l: typeof orderLines.$inferSelect) => (names.length ? { course_no: presentedCourseNo(l.courseNo, names, orderTypes.get(r.orderId) ?? "dine_in") } : {});
    return c.json({ data: rows.map((r) => ({ ...toRound(r), table_name: tableRows.find((t) => t.id === r.tableId)?.name ?? null, lines: r.lineIds.flatMap((lid) => lines.filter((l) => l.id === lid)).map((l) => ({ id: l.id, product_id: l.productId, name: l.name, quantity: l.quantity, modifiers: l.modifiers.map(modifierLabel), notes: l.notes, allergy_flags: l.allergyFlags, status: l.status, ...course(r, l) })) })), next_cursor: null }, 200);
  });

  const decide = async (c: Parameters<Parameters<typeof defineOp>[2]>[0], roundId: string, action: "accept" | "reject", reason?: string, soldOutIds: string[] = [], holdLater = false, dryRun = false) => {
    const p = c.get("principal");
    // A dry run answers as the decision would and rolls back (staff calls reach the handler directly, so it marks it here).
    if (dryRun) {
      markDryRun();
      c.set("dryRun", true);
    }
    const [round] = await db().select().from(guestRounds).where(eq(guestRounds.id, roundId)).limit(1);
    if (!round) throw AppError.notFound("QR order", roundId);
    if (round.status !== "pending") throw AppError.state(`This QR order is already ${round.status}`, []);
    // Sold out is the stock operation's rule (Cashier or above, staff only: an agent's marks are rate-limited there).
    const soldOut = [...new Set(soldOutIds)];
    if (soldOut.length && !(p.type === "staff" && roleAtLeast(p.role, "cashier"))) throw AppError.permission("cashier", false, "stock.mark_sold_out");
    const order = await lockOrder(round.orderId);
    // Read again under the order lock: another decision of this round that took the lock first has committed by now, and
    // acting on the status read above would send what it kept held, or void what it sent.
    const [locked] = await db().select({ status: guestRounds.status }).from(guestRounds).where(eq(guestRounds.id, roundId)).limit(1);
    if (locked?.status !== "pending") throw AppError.state(`This QR order is already ${locked?.status ?? "gone"}`, []);
    const decided = async (set: Partial<typeof guestRounds.$inferInsert>) => {
      const rows = await db().update(guestRounds).set(set).where(and(eq(guestRounds.id, roundId), eq(guestRounds.status, "pending"))).returning({ id: guestRounds.id });
      if (rows.length === 0) throw AppError.state("This QR order is already decided", []);
    };
    const bd = await businessDayInputs(order.merchantId, order.outletId);
    const now = new Date();
    const events: AppendedEvent[] = [];
    let warnings: string[] = [];
    let cancelled = false;
    const marked: Awaited<ReturnType<typeof markSoldOutUntil>>[] = [];
    // Accepted with hold_later: the round's lines of courses after the next one (see coursePlan) stay held, now as the
    // order's own. They were held while the round waited and still are, so no course.held is emitted for them: a client
    // reads the course counts from the snapshot the accept answers with.
    let keepHeld = new Set<string>();
    if (action === "accept") {
      if (holdLater) assertCoursesOn(await courseNamesFor(order.merchantId), "hold_later");
      await decided({ status: "accepted", decidedAt: now, decidedBy: p.type === "staff" ? p.id : null, decidedByName: "name" in p ? p.name : null });
      // Worked out once the round is accepted, so its lines count as the order's own and other waiting rounds do not.
      // The round's lines wait as held; those that join a course the order holds stay held (`heldCourseNos`), with or
      // without hold_later.
      const joining = await roundJoiningHeld(order, roundId);
      keepHeld = joining.keep;
      if (holdLater && joining.unsent) {
        // The round's other lines count as pending: the course is the lowest with a pending line or a line of this round
        // that is to go. A course the order holds is never this round's next course, even with a pending line in it:
        // the round's lines there are kept held, so naming it would send none of them. Those of a course after the one
        // chosen simply stay held. (`orders.fire {hold_later}` for staff keeps its own rule.)
        const { course } = coursePlan(joining.unsent, null, true, (u) => (u.course == null || !joining.held.has(u.course)) && (u.line.status === "pending" || (u.line.roundId === roundId && !keepHeld.has(u.line.id))));
        for (const u of joining.unsent) if (u.line.roundId === roundId && u.course != null && course != null && u.course > course) keepHeld.add(u.line.id);
      }
    } else {
      const lines = await db().select().from(orderLines).where(and(inArray(orderLines.id, round.lineIds), sql`${orderLines.status} <> 'voided'`));
      const today = businessDateFor(now, bd.cutoff, bd.timeZone);
      const stray = soldOut.find((id) => !lines.some((l) => l.productId === id));
      if (stray) throw AppError.validation("Only an item in this QR order can be marked sold out with it", { details: { field: "sold_out_product_ids", product_id: stray } });
      const until = nextCutoff(now, bd.cutoff, bd.timeZone);
      for (const id of soldOut) marked.push(await markSoldOutUntil(order.merchantId, order.outletId, id, until, today));
      for (const l of lines) {
        await releaseDailyCap(order.outletId, l.productId, l.quantity, today);
        await db().update(orderLines).set({ status: "voided", voidedAt: now, voidReason: `QR order rejected: ${reason}`, voidedBy: p.type === "staff" ? p.id : null, baseAmount: 0, discountAmount: 0, netAmount: 0, feeAmount: 0, taxAmount: 0, taxes: [], total: 0 }).where(eq(orderLines.id, l.id));
      }
      await decided({ status: "rejected", decidedAt: now, decidedBy: p.type === "staff" ? p.id : null, decidedByName: "name" in p ? p.name : null, rejectReason: reason ?? null });
      cancelled = await cancelIfEmptyAfterReject(order, now);
    }
    await recordAudit(p, { action: `rounds.${action}`, targetKind: "order", targetId: order.id, outletId: order.outletId, reason: reason ?? null, details: { round_id: roundId, ...(cancelled ? { order_cancelled: true } : {}) } });
    for (const s of marked) await recordAudit(p, { action: "stock.mark_sold_out", targetKind: "product", targetId: s.product_id, outletId: order.outletId, details: { until: "today", round_id: roundId } });
    if (cancelled) await recordAudit(p, { action: "orders.cancel", targetKind: "order", targetId: order.id, outletId: order.outletId, reason: REJECTED_CANCEL_REASON, details: { round_id: roundId } });
    // Price and check first; events (and the kitchen tickets of an accepted round) last, so the outlet's sequence lock is held briefly.
    const priced = await repriceOrder(order.id);
    // A table that waited only for the round is settled once it is rejected: paid, it completes; its kitchen done, it
    // turns ready (`settleWithNothingUnsent`).
    const settled = action === "reject" && !cancelled ? await settleWithNothingUnsent(order, now) : null;
    const completed = settled === "completed";
    const version = await bumpVersion(order.id);
    await settleInvariants();
    if (completed) events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "order.completed", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.reject", payload: { order_no: order.orderNo }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
    if (settled === "ready") events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "order.status_changed", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.reject", payload: { from: "fired", to: "ready", note: null }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
    if (action === "accept") {
      events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "round.accepted", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.accept", payload: { round_id: roundId }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
      warnings = await fireRound(c.get("correlationId"), p, order, roundId, bd, "rounds.accept", keepHeld); // statuses only, no amounts
      // The accept prices the round's lines: order.repriced, as every order write that prices sends.
      events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "order.repriced", aggregate: { kind: "order", id: order.id, version }, operationId: "rounds.accept", payload: { totals: priced.totals, adjustments: priced.adjustments.map((a) => ({ rule_key: a.rule_id, total: a.total })) }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
    } else {
      events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "round.rejected", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.reject", payload: { round_id: roundId, line_ids: round.lineIds }, reason: { text: reason }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
      if (cancelled) events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "order.cancelled", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.reject", payload: { reason: REJECTED_CANCEL_REASON, round_id: roundId }, reason: { text: REJECTED_CANCEL_REASON }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
      for (const s of marked) events.push(await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "stock.sold_out", aggregate: { kind: "product", id: s.product_id }, operationId: "rounds.reject", payload: s, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
    }
    return c.json({ data: { ...(await loadSnapshot(order.id)), version }, events, warnings }, 200);
  };
  defineOp(app, { op: "rounds.accept", method: "post", path: "/v1/rounds/{id}/accept", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ dry_run: z.boolean().optional(), hold_later: z.boolean().optional().describe("Dine-in, while the merchant has course names: send the round's lines of the lowest course with a pending line (the round's own lines counting as pending; a course the order holds is never it) and its lines with no course, and keep its lines of every later course held.") }).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, (c) => {
    const b = c.req.valid("json");
    // The body passes other fields through, as before; a course field it does not take is refused, never ignored: an
    // accept with course_no would otherwise send what the caller meant to hold.
    const field = Object.keys(b).find((k) => k.startsWith("course"));
    if (field) throw AppError.validation(`rounds.accept does not take ${field}, with or without hold_later: it accepts the whole round`, { remedy: "Accept with hold_later to send the round's next course and hold its later ones, then send a later course with orders.fire and its course_no.", details: { field } });
    return decide(c, c.req.valid("param").id, "accept", undefined, [], b.hold_later === true, b.dry_run === true);
  });
  defineOp(app, { op: "rounds.reject", method: "post", path: "/v1/rounds/{id}/reject", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ dry_run: z.boolean().optional(), reason: untrusted(z.string().min(1).max(200), "reason", "reject_reason"), sold_out_product_ids: z.array(z.uuid()).max(50).optional().describe("Products in this round to mark sold out for today with the reject (Cashier or above)") })) }, responses: { 200: jsonResponse(mutationResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, (c) => decide(c, c.req.valid("param").id, "reject", c.req.valid("json").reason, c.req.valid("json").sold_out_product_ids, false, c.req.valid("json").dry_run === true));

  defineOp(app, { op: "service_requests.list", method: "get", path: "/v1/outlets/{id}/service-requests", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), query: z.object({ status: z.enum(["open", "acknowledged"]).optional() }) }, responses: { 200: jsonResponse(listResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const q = c.req.valid("query");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const rows = await db().select().from(serviceRequests).where(and(eq(serviceRequests.outletId, id), q.status ? eq(serviceRequests.status, q.status) : sql`true`)).orderBy(asc(serviceRequests.createdAt), asc(serviceRequests.id)).limit(200);
    const tableRows = rows.length ? await db().select({ id: tables.id, name: tables.name }).from(tables).where(inArray(tables.id, rows.map((r) => r.tableId))) : [];
    return c.json({ data: rows.map((r) => ({ ...toRequest(r), table_name: tableRows.find((t) => t.id === r.tableId)?.name ?? null })), next_cursor: null }, 200);
  });

  // The lock screen's list: a station token reads its own outlet's open requests, with only what the screen shows.
  defineOp(app, { op: "service_requests.waiting", method: "get", path: "/v1/stations/service-requests", tags: ["guest"], responses: { 200: jsonResponse(listResponse(z.object({ id: z.string(), table_name: z.string().nullable(), type: z.string(), created_at: z.string() }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    if (p.type !== "station") throw new AppError("permission_denied", "Only a paired device reads this list", { remedy: "Signed in, read service_requests.list." });
    const rows = await db().select({ id: serviceRequests.id, tableName: tables.name, type: serviceRequests.type, createdAt: serviceRequests.createdAt }).from(serviceRequests).leftJoin(tables, eq(tables.id, serviceRequests.tableId)).where(and(eq(serviceRequests.outletId, p.outletId), eq(serviceRequests.status, "open"))).orderBy(desc(serviceRequests.createdAt), desc(serviceRequests.id)).limit(200);
    return c.json({ data: rows.map((r) => ({ id: r.id, table_name: r.tableName, type: r.type, created_at: r.createdAt.toISOString() })), next_cursor: null }, 200);
  });

  defineOp(app, { op: "service_requests.acknowledge", method: "post", path: "/v1/service-requests/{id}/acknowledge", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(z.record(z.string(), z.unknown()))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const [row] = await db().update(serviceRequests).set({ status: "acknowledged", acknowledgedAt: new Date(), acknowledgedBy: p.type === "staff" ? p.id : null, acknowledgedByName: "name" in p ? p.name : null }).where(and(eq(serviceRequests.id, id), eq(serviceRequests.status, "open"))).returning();
    if (!row) throw AppError.notFound("open table request", id);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: row.outletId, type: "service_request.acknowledged", aggregate: { kind: "table", id: row.tableId }, operationId: "service_requests.acknowledge", payload: { request_id: id, type: row.type }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: await businessDayInputs(p.merchantId, row.outletId) }, p);
    return c.json({ data: toRequest(row), events: [ev], warnings: [] }, 200);
  });

  defineOp(app, { op: "tables.rotate_qr_token", method: "post", path: "/v1/tables/{id}/qr/rotate", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 201: jsonResponse(mutationResponse(z.object({ url: secret(z.string()) }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const [table] = await db().select().from(tables).where(and(eq(tables.id, id), isNull(tables.archivedAt))).limit(1);
    if (!table) throw AppError.notFound("table", id);
    const { url } = await rotateTableToken({ id: table.id, merchantId: table.merchantId, outletId: table.outletId });
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: table.outletId, type: "table.qr_rotated", aggregate: { kind: "table", id }, operationId: "tables.rotate_qr_token", payload: {}, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: await businessDayInputs(p.merchantId, table.outletId) }, p);
    await recordAudit(p, { action: "tables.rotate_qr_token", targetKind: "table", targetId: id, outletId: table.outletId });
    return c.json({ data: { url }, events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "tables.rotate_all_qr_tokens", method: "post", path: "/v1/outlets/{id}/qr/rotate", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(z.object({ rotated: z.number().int() }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const rows = await db().select().from(tables).where(and(eq(tables.outletId, id), isNull(tables.archivedAt)));
    const bd = await businessDayInputs(p.merchantId, id);
    const events = [];
    for (const t of rows) {
      await rotateTableToken({ id: t.id, merchantId: t.merchantId, outletId: t.outletId });
      events.push(await appendEvent({ merchantId: p.merchantId, outletId: id, type: "table.qr_rotated", aggregate: { kind: "table", id: t.id }, operationId: "tables.rotate_all_qr_tokens", payload: {}, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p));
    }
    await recordAudit(p, { action: "tables.rotate_all_qr_tokens", targetKind: "outlet", targetId: id, outletId: id, details: { tables: rows.length } });
    return c.json({ data: { rotated: rows.length }, events, warnings: [] }, 200);
  });

  // A POST: the PDF holds every table's code (and may issue a table's first one), so it is never stored for a replay
  // and a person above their ceiling proposes it rather than reading it (a GET would skip the ceiling check).
  defineOp(app, { op: "tables.qr_sheet", method: "post", path: "/v1/outlets/{id}/qr-sheet.pdf", tags: ["guest"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: { description: "PDF of QR cards", content: { "application/pdf": { schema: secret(z.string()) } } }, ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const pdf = await qrSheetPdf(id, p.merchantId);
    await recordAudit(p, { action: "tables.qr_sheet", targetKind: "outlet", targetId: id, outletId: id });
    return c.body(pdf as unknown as ArrayBuffer, 200, { "content-type": "application/pdf", "content-disposition": 'inline; filename="qr-sheet.pdf"' });
  });
}

/**
 * The lines of a guest's round that join a course the order holds (`heldCourseNos`): they stay held when staff accept
 * the round, as a line staff add there would. A round sent at once (hold orders off) goes out whole instead. `held` is
 * the courses the order holds, the round left out. Dine-in only, while the merchant has course names (`unsent` is null
 * otherwise). Call it under the order lock, once the round is no longer waiting.
 */
async function roundJoiningHeld(order: typeof orders.$inferSelect, roundId: string): Promise<{ unsent: UnsentCourseLine[] | null; held: Set<number>; keep: Set<string> }> {
  const names = order.orderType === "dine_in" ? await courseNamesFor(order.merchantId) : [];
  if (names.length === 0) return { unsent: null, held: new Set(), keep: new Set() };
  const unsent = await unsentCourseLines(order, names);
  const held = heldCourseNos(unsent, (u) => u.line.roundId === roundId);
  return { unsent, held, keep: new Set(unsent.filter((u) => u.line.roundId === roundId && u.course != null && held.has(u.course)).map((u) => u.line.id)) };
}

/**
 * Fire a round's lines and print kitchen tickets (used by immediate rounds and by acceptance). Like a staff send, it
 * takes a `ready` order back to `fired`: the order is ready only when every ticket it sent is bumped.
 */
async function fireRound(correlationId: string, p: Principal, order: typeof orders.$inferSelect, roundId: string, bd: { cutoff: string; timeZone: string }, operationId: "rounds.submit" | "rounds.accept" = "rounds.submit", keepHeld: Set<string> = new Set()): Promise<string[]> {
  // Lines kept back (`rounds.accept` only) were stored held while the round waited, and stay so.
  const lines = (await db().select().from(orderLines).where(and(eq(orderLines.roundId, roundId), inArray(orderLines.status, ["pending", "held"])))).filter((l) => !keepHeld.has(l.id));
  if (lines.length === 0) return [];
  const now = new Date();
  const round = order.roundCount + 1;
  // Staff accepting at a station sent the round, as a staff send records (the station's Z-report counts a later void there).
  const firedFromStationId = p.type === "staff" && p.stationId ? p.stationId : null;
  await db().update(orderLines).set({ status: "fired", firedAt: now, fireRound: round, firedBy: p.type === "staff" ? p.id : null, firedFromStationId, updatedAt: now }).where(inArray(orderLines.id, lines.map((l) => l.id)));
  await db().update(orders).set({ roundCount: round, status: order.status === "open" || order.status === "ready" ? "fired" : order.status, firstFiredAt: order.firstFiredAt ?? now }).where(eq(orders.id, order.id));
  await db().update(guestRounds).set({ status: "fired" }).where(eq(guestRounds.id, roundId));
  await appendEvent({ merchantId: order.merchantId, outletId: order.outletId, type: "order.fired", aggregate: { kind: "order", id: order.id, version: order.version }, operationId: "rounds.submit", payload: { round, line_ids: lines.map((l) => l.id), source: "guest", round_id: roundId }, correlationId, businessDay: bd }, p);
  const { warnings } = await createKitchenJobs({ order: { ...order, roundCount: round }, lines: lines.map((l) => ({ ...l, status: "fired" as const })), round, stationId: null, principal: p, correlationId, operationId });
  return warnings;
}
