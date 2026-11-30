import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { config } from "../config.js";
import { renderTextAsImageUnifont } from "../lib/print-text.js";
import { renderPrintJob, type KitchenTicket, type PrintJobPayload, type PrinterProfile, type OrderType } from "@sail/shared";
import { db, isDryRun, tx, withTransaction } from "../db/client.js";
import { brands, kitchenTicketLines, merchantSettings, orderLines, orders, outlets, printJobs, printers, stations, tables } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { appendEvent } from "../lib/events.js";
import type { Principal } from "../auth/principal.js";
import { businessDayInputs, printLocale } from "./business-day.js";
import { activeDestinations, createKitchenTickets, ticketBusinessDay } from "./kitchen.js";
import { courseContextForFire, sentCourse } from "./course-tickets.js";

/**
 * Printing: routing rules, server-side rendering with the
 * shared ESC/POS templates, and the durable job queue. One job per target
 * printer (per copy), created in the same transaction as the fire or void.
 */

export type PrinterRow = typeof printers.$inferSelect;
export type JobRow = typeof printJobs.$inferSelect;

export const STALE_CLAIM_SECONDS = 60;
export const LATE_JOB_SECONDS = 10;

export function profileFor(p: PrinterRow): PrinterProfile {
  return { width: p.paperWidth === "58mm" ? "58mm" : "80mm", code_page_cjk: p.codePageCjk, cut: p.cut, beep: p.beep };
}

/** What routing reads from a target: a kitchen printer, or a kitchen display destination in the same shape. */
export type RouteTarget = Pick<PrinterRow, "id" | "role" | "archivedAt" | "stationId" | "includeTags" | "excludeTags" | "orderTypes" | "sources" | "isDefaultKitchen">;

/** Does a kitchen printer's routing rule match a line fired from `stationId`? */
export function printerMatches(p: RouteTarget, line: { tags: string[]; source: string }, order: { orderType: string }, stationId: string | null): boolean {
  if (p.role !== "kitchen" || p.archivedAt) return false;
  if (p.stationId && p.stationId !== stationId) return false;
  // The default kitchen printer with no include tags is a pure fallback: it takes only items no other printer matched.
  if (p.includeTags.length === 0 && p.isDefaultKitchen) return false;
  if (p.includeTags.length > 0 && !line.tags.some((t) => p.includeTags.includes(t))) return false;
  if (p.excludeTags.length > 0 && line.tags.some((t) => p.excludeTags.includes(t))) return false;
  if (p.orderTypes.length > 0 && !p.orderTypes.includes(order.orderType)) return false;
  if (p.sources.length > 0 && !p.sources.includes(line.source)) return false;
  return true;
}

/** Group lines by target printer following the routing rules; unmatched lines go to the default kitchen printer. */
export function routeLines<T extends RouteTarget, L extends { id: string; tags: string[]; source: string }>(all: T[], lines: L[], order: { orderType: string }, stationId: string | null): { printer: T; lines: L[] }[] {
  const active = all.filter((p) => !p.archivedAt);
  const fallback = active.find((p) => p.isDefaultKitchen && p.role === "kitchen") ?? null;
  const byPrinter = new Map<string, { printer: T; lines: L[] }>();
  for (const line of lines) {
    // Outlet printers match by tags; station printers additionally only for their station.
    let targets = active.filter((p) => (p.stationId ? p.stationId === stationId : true) && printerMatches(p, line, order, stationId));
    // A station printer that matched takes the line alongside any outlet printer that matched (bar station prints the drink at the bar too).
    if (targets.length === 0 && fallback) targets = [fallback];
    for (const p of targets) {
      const slot = byPrinter.get(p.id) ?? { printer: p, lines: [] };
      slot.lines.push(line);
      byPrinter.set(p.id, slot);
    }
  }
  return [...byPrinter.values()];
}

async function headerFor(order: typeof orders.$inferSelect, extra: { stationId: string | null; serverName: string | null; jobId: string; round?: number }) {
  const [outlet] = await db().select().from(outlets).where(eq(outlets.id, order.outletId)).limit(1);
  const [brand] = await db().select().from(brands).where(eq(brands.id, order.brandId)).limit(1);
  const [settings] = await db().select().from(merchantSettings).where(eq(merchantSettings.merchantId, order.merchantId)).limit(1);
  const table = order.tableId ? (await db().select({ name: tables.name }).from(tables).where(eq(tables.id, order.tableId)).limit(1))[0] : null;
  const station = extra.stationId ? (await db().select({ name: stations.name }).from(stations).where(eq(stations.id, extra.stationId)).limit(1))[0] : null;
  if (!settings) throw AppError.notFound("merchant settings", order.merchantId);
  return {
    outlet_name: outlet?.name ?? "Outlet",
    brand_name: brand?.name ?? "Brand",
    order_no: order.orderNo,
    order_type: order.orderType as OrderType,
    table_name: table?.name,
    pax: order.pax ?? undefined,
    customer_ref: order.customerRef ?? undefined,
    server_name: extra.serverName ?? undefined,
    station_name: station?.name,
    printed_at: new Date().toISOString(),
    job_id: extra.jobId,
    round_no: extra.round,
    ready_by: order.readyBy?.toISOString(),
    delivery_address: order.deliveryAddress ?? undefined,
    delivery_notes: order.deliveryNotes ?? undefined,
    time_zone: settings.timezone,
    locale: settings.locale,
    outlet: outlet ?? null,
    settings,
  };
}

/** A sent line's course on its ticket (see course-tickets.ts); absent for a line with no course. */
type LineCourses = Map<string, { course_no: number; name: string }>;

function kitchenLines(lines: (typeof orderLines.$inferSelect)[], quantityOverride?: Map<string, number>, courses?: LineCourses): KitchenTicket["lines"] {
  return lines.map((l) => {
    const course = courses?.get(l.id);
    return {
      quantity: quantityOverride?.get(l.id) ?? l.quantity,
      name: l.kitchenName ?? l.name,
      modifiers: l.modifiers.map((m) => (m.quantity > 1 ? `${m.quantity}× ${m.name}` : m.name)),
      notes: l.notes ?? undefined,
      seat_no: l.seatNo ?? undefined,
      // Only a line with a course gets the key, so a ticket with none is the same document as before courses existed.
      ...(course && { course }),
    };
  });
}

export type CreatedJob = { id: string; printer_id: string; printer_name: string; kind: string; copy_no: number; copies: number };

/** Insert one rendered job (one copy) and emit `print_job.created`. */
export async function insertJob(input: { merchantId: string; outletId: string; printer: PrinterRow; kind: JobRow["kind"]; payload: PrintJobPayload; orderId?: string | null; checkId?: string | null; refundId?: string | null; copyNo?: number; copies?: number; reprintOf?: string | null; reroutedFrom?: string | null; requestedBy?: string | null; jobId?: string; principal?: Principal; correlationId: string }): Promise<CreatedJob> {
  const id = input.jobId ?? randomUUID();
  // Stamp the job ID into the ticket header before rendering, so it is printed.
  const payload: PrintJobPayload = { ...input.payload, data: { ...input.payload.data, header: { ...input.payload.data.header, job_id: id } } } as PrintJobPayload;
  // Text the printer's code page cannot carry is rasterised with the bundled font (lib/print-text.ts), not placeholder boxes.
  const rendered = renderPrintJob(payload, profileFor(input.printer), { renderTextAsImage: renderTextAsImageUnifont });
  const row = {
    id,
    merchantId: input.merchantId,
    outletId: input.outletId,
    printerId: input.printer.id,
    kind: input.kind,
    orderId: input.orderId ?? null,
    checkId: input.checkId ?? null,
    refundId: input.refundId ?? null,
    payload: Buffer.from(rendered.bytes).toString("base64"),
    text: rendered.text,
    document: payload,
    copyNo: input.copyNo ?? 1,
    copies: input.copies ?? 1,
    reprintOf: input.reprintOf ?? null,
    reroutedFrom: input.reroutedFrom ?? null,
    requestedBy: input.requestedBy ?? null,
  } satisfies typeof printJobs.$inferInsert;
  if (!isDryRun()) await db().insert(printJobs).values(row);
  await appendEvent({ merchantId: input.merchantId, outletId: input.outletId, type: "print_job.created", aggregate: { kind: "print_job", id }, operationId: "print_jobs.create", payload: { printer_id: input.printer.id, kind: input.kind, order_id: input.orderId ?? null, copy_no: row.copyNo, copies: row.copies }, correlationId: input.correlationId, businessDay: await businessDayInputs(input.merchantId, input.outletId) }, input.principal);
  return { id, printer_id: input.printer.id, printer_name: input.printer.name, kind: input.kind, copy_no: row.copyNo, copies: row.copies };
}

/**
 * Kitchen tickets for a fire: one job per target printer per copy, and one display ticket per kitchen display
 * destination the same routing picks (services/kitchen.ts). Returns created jobs and warnings for lines that reach
 * neither a printer nor a display.
 */
export async function createKitchenJobs(input: { order: typeof orders.$inferSelect; lines: (typeof orderLines.$inferSelect)[]; round: number; stationId: string | null; principal: Principal; correlationId: string; operationId?: string }): Promise<{ jobs: CreatedJob[]; warnings: string[] }> {
  // The printers, the display destinations, the business day and the courses (names and held lines) are read together:
  // pipelined, one round trip.
  const [all, displays, bd, table, courseCtx] = await Promise.all([
    db().select().from(printers).where(and(eq(printers.outletId, input.order.outletId), isNull(printers.archivedAt))),
    activeDestinations(input.order.outletId),
    ticketBusinessDay(input.order.outletId),
    input.order.tableId ? db().select({ name: tables.name }).from(tables).where(eq(tables.id, input.order.tableId)).limit(1) : Promise.resolve([]),
    courseContextForFire(input.order.merchantId, input.order.id),
  ]);
  // Each line's course as it is now, copied onto its display ticket and its print (dine-in and in the list only).
  const courses: LineCourses = new Map();
  for (const l of input.lines) {
    const c = sentCourse(l.courseNo, courseCtx.names, input.order.orderType);
    if (c) courses.set(l.id, c);
  }
  // The order's courses still held, by printer: each printer hears only of the held lines that would route to it.
  const sending = new Set(input.lines.map((l) => l.id));
  const held = courseCtx.held.filter((l) => !sending.has(l.id));
  const heldBy = new Map<string, string[]>();
  for (const r of routeLines(all, held, input.order, input.stationId)) heldBy.set(r.printer.id, [...new Set(r.lines.map((l) => l.course_no))].sort((a, b) => a - b).map((n) => courseCtx.names[n - 1]!));
  const routed = routeLines(all, input.lines, input.order, input.stationId);
  const shown = routeLines(displays, input.lines, input.order, null);
  const warnings: string[] = [];
  const routedIds = new Set([...routed, ...shown].flatMap((r) => r.lines.map((l) => l.id)));
  const unrouted = input.lines.filter((l) => !routedIds.has(l.id));
  if (unrouted.length) warnings.push(`${unrouted.length} item${unrouted.length === 1 ? "" : "s"} route to no printer and no default kitchen printer is set: ${unrouted.map((l) => l.name).join(", ")}`);
  await createKitchenTickets({ order: input.order, tableName: table[0]?.name ?? null, routed: shown, round: input.round, courses, principal: input.principal, correlationId: input.correlationId, operationId: input.operationId ?? "orders.fire", bd });
  const jobs: CreatedJob[] = [];
  for (const r of routed) {
    for (let copy = 1; copy <= Math.max(1, r.printer.copies); copy++) {
      const jobId = randomUUID();
      const h = await headerFor(input.order, { stationId: input.stationId, serverName: "name" in input.principal ? input.principal.name : null, jobId, round: input.round });
      const { outlet: _o, settings: _s, ...header } = h;
      const heldHere = heldBy.get(r.printer.id);
      const payload: PrintJobPayload = { template: "kitchen_ticket", data: { header, kind: "kitchen", lines: kitchenLines(r.lines, undefined, courses), ...(heldHere?.length && { held_courses: heldHere }), copy_no: copy, copies: r.printer.copies } };
      jobs.push(await insertJob({ merchantId: input.order.merchantId, outletId: input.order.outletId, printer: r.printer, kind: "kitchen", payload, orderId: input.order.id, copyNo: copy, copies: r.printer.copies, jobId, principal: input.principal, correlationId: input.correlationId }));
    }
  }
  return { jobs, warnings };
}

/** Void ticket to every printer that received the item (looked up from its kitchen jobs). */
export async function createVoidJobs(input: { order: typeof orders.$inferSelect; line: typeof orderLines.$inferSelect; quantity: number; principal: Principal; correlationId: string }): Promise<CreatedJob[]> {
  const previous = await db().select().from(printJobs).where(and(eq(printJobs.orderId, input.order.id), eq(printJobs.kind, "kitchen")));
  const name = input.line.kitchenName ?? input.line.name;
  const sentLines = (j: JobRow) => ((j.document as { data?: { lines?: KitchenTicket["lines"] } })?.data?.lines ?? []).filter((l) => l.name === name);
  const printerIds = new Set(previous.filter((j) => sentLines(j).length > 0).map((j) => j.printerId));
  // The void chit shows the line under the course it was sent with, as its kitchen ticket printed it (a rename since
  // does not change it). A line that reached no printer before takes the course its display ticket was sent with.
  const sentWith = previous.flatMap(sentLines).find((l) => l.course)?.course ?? (printerIds.size === 0 ? await displayedCourse(input.line.id) : undefined);
  if (printerIds.size === 0) {
    const all = await db().select().from(printers).where(and(eq(printers.outletId, input.order.outletId), isNull(printers.archivedAt)));
    for (const r of routeLines(all, [input.line], input.order, input.line.firedFromStationId)) printerIds.add(r.printer.id);
  }
  const targets = printerIds.size ? await db().select().from(printers).where(inArray(printers.id, [...printerIds])) : [];
  const jobs: CreatedJob[] = [];
  for (const p of targets) {
    const jobId = randomUUID();
    const h = await headerFor(input.order, { stationId: input.line.firedFromStationId, serverName: "name" in input.principal ? input.principal.name : null, jobId, round: input.line.fireRound ?? undefined });
    const { outlet: _o, settings: _s, ...header } = h;
    const payload: PrintJobPayload = { template: "kitchen_ticket", data: { header, kind: "void", banner: "VOID", lines: kitchenLines([input.line], new Map([[input.line.id, input.quantity]]), sentWith ? new Map([[input.line.id, sentWith]]) : undefined) } };
    jobs.push(await insertJob({ merchantId: input.order.merchantId, outletId: input.order.outletId, printer: p, kind: "void", payload, orderId: input.order.id, principal: input.principal, correlationId: input.correlationId }));
  }
  return jobs;
}

/** The course a line's kitchen display ticket was sent with, if it has one. */
async function displayedCourse(orderLineId: string): Promise<{ course_no: number; name: string } | undefined> {
  const [row] = await db().select({ courseNo: kitchenTicketLines.courseNo, courseName: kitchenTicketLines.courseName }).from(kitchenTicketLines).where(and(eq(kitchenTicketLines.orderLineId, orderLineId), isNotNull(kitchenTicketLines.courseNo))).limit(1);
  return row?.courseNo != null && row.courseName ? { course_no: row.courseNo, name: row.courseName } : undefined;
}

/**
 * Reprint a job on the same printer (REPRINT banner). A kitchen ticket reprints as it was sent, course headings
 * included, but without its "Held:" footer: that was true when it was sent and may not be now.
 */
export async function reprintJob(job: JobRow, principal: Principal, correlationId: string): Promise<CreatedJob> {
  const [printer] = await db().select().from(printers).where(eq(printers.id, job.printerId)).limit(1);
  if (!printer) throw AppError.notFound("printer", job.printerId);
  const doc = job.document as PrintJobPayload;
  const kitchenData = (d: KitchenTicket) => {
    const { held_courses: _held, ...rest } = d;
    return rest;
  };
  const payload: PrintJobPayload = doc.template === "kitchen_ticket" ? { template: "kitchen_ticket", data: { ...kitchenData(doc.data), kind: "reprint", banner: "REPRINT", header: { ...doc.data.header, printed_at: new Date().toISOString() } } } : { ...doc, data: { ...doc.data, header: { ...doc.data.header, printed_at: new Date().toISOString() } } } as PrintJobPayload;
  return insertJob({ merchantId: job.merchantId, outletId: job.outletId, printer, kind: "reprint", payload, orderId: job.orderId, checkId: job.checkId, refundId: job.refundId, reprintOf: job.id, requestedBy: principal.id, principal, correlationId });
}

/** Reroute unprinted jobs to a target printer (default: each job's printer's backup). */
export async function rerouteJobs(jobs: JobRow[], targetPrinterId: string | null, principal: Principal, correlationId: string): Promise<CreatedJob[]> {
  const out: CreatedJob[] = [];
  for (const job of jobs) {
    if (job.status === "printed" || job.status === "rerouted") throw AppError.state(`Job ${job.id} is already ${job.status}`, []);
    // Too old to print where it was going: a reprint is a new job, asked for on purpose.
    if (job.status === "expired") throw AppError.state(`Job ${job.id} expired before it printed`, ["print_jobs.reprint"], "Reprint it if it is still wanted.");
    const [source] = await db().select().from(printers).where(eq(printers.id, job.printerId)).limit(1);
    const targetId = targetPrinterId ?? source?.backupPrinterId ?? null;
    if (!targetId) throw AppError.invariant("no_backup_printer", `${source?.name ?? "The printer"} has no backup printer`, "Choose a printer to send the tickets to, or set a backup printer in the back office.");
    const [target] = await db().select().from(printers).where(and(eq(printers.id, targetId), isNull(printers.archivedAt))).limit(1);
    if (!target) throw AppError.notFound("printer", targetId);
    if (source && target.role !== source.role) throw AppError.invariant("printer_role_mismatch", `${target.name} is a ${target.role} printer`, "Choose a printer with the same role.");
    const doc = job.document as PrintJobPayload;
    const payload: PrintJobPayload = { ...doc, data: { ...doc.data, header: { ...doc.data.header, printed_at: new Date().toISOString() } } } as PrintJobPayload;
    const created = await insertJob({ merchantId: job.merchantId, outletId: job.outletId, printer: target, kind: job.kind, payload, orderId: job.orderId, checkId: job.checkId, refundId: job.refundId, copyNo: job.copyNo, copies: job.copies, reroutedFrom: job.id, requestedBy: principal.id, principal, correlationId });
    await db().update(printJobs).set({ status: "rerouted", reroutedTo: created.id }).where(eq(printJobs.id, job.id));
    out.push(created);
  }
  return out;
}

export async function testJob(printer: PrinterRow, principal: Principal, correlationId: string): Promise<CreatedJob> {
  const [outlet] = await db().select().from(outlets).where(eq(outlets.id, printer.outletId)).limit(1);
  const payload: PrintJobPayload = {
    template: "kitchen_ticket",
    data: {
      header: { outlet_name: outlet?.name ?? "Outlet", brand_name: "Sail", order_no: "TEST", order_type: "dine_in", printed_at: new Date().toISOString(), job_id: "pending", station_name: printer.name, server_name: "name" in principal ? principal.name : undefined, ...(await printLocale(printer.merchantId)) },
      kind: "kitchen",
      banner: "TEST PRINT",
      lines: [{ quantity: 1, name: `Test print on ${printer.name}`, modifiers: [`${printer.ip}:${printer.port}`, `${printer.paperWidth} paper`], notes: "If you can read this, the relay and printer are working." }],
    },
  };
  return insertJob({ merchantId: printer.merchantId, outletId: printer.outletId, printer, kind: "test", payload, requestedBy: principal.id, principal, correlationId });
}

/** Worker: re-queue claims that went stale (relay died mid-job). Returns the re-queued job IDs. */
export async function requeueStaleClaims(now = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - STALE_CLAIM_SECONDS * 1000);
  const rows = await db()
    .update(printJobs)
    .set({ status: "queued", claimedBy: null, claimedAt: null, lastError: "claim went stale; re-queued" })
    .where(and(eq(printJobs.status, "claimed"), lt(printJobs.claimedAt, cutoff)))
    .returning({ id: printJobs.id });
  return rows.map((r) => r.id);
}

/** The age past which a queued job is never printed: PRINT_JOB_MAX_AGE_HOURS (12 by default). */
export function maxJobAgeHours(): number {
  return config().PRINT_JOB_MAX_AGE_HOURS;
}

/**
 * A job young enough to print: made less than PRINT_JOB_MAX_AGE_HOURS ago by the database's clock, the clock
 * expireOldJobs reads too, so a job is never both too old to hand out and too young to expire. Relays are handed and
 * may claim only these.
 */
export function freshJob(hours = maxJobAgeHours()): SQL {
  return sql`${printJobs.createdAt} > now() - make_interval(secs => ${Math.round(hours * 3600)})`;
}

/** Jobs one expiry transaction takes, and how many of those transactions one worker run makes at most. */
export const EXPIRE_BATCH = 500;
export const EXPIRE_MAX_BATCHES = 20;
/** Job ids an expiry event or log line names at most; the count is always whole. */
export const EXPIRED_IDS_NAMED = 50;

export type ExpiredJob = { id: string; merchantId: string; outletId: string; orderId: string | null; kind: string };

/**
 * Worker, one batch in the caller's transaction: up to `limit` jobs still queued PRINT_JOB_MAX_AGE_HOURS after they
 * were made, oldest first, are marked expired, not failed: nothing went wrong with the printer, they were simply never
 * printed in time (a relay offline overnight). They are not printed when the relay comes back, so yesterday's kitchen
 * tickets do not print during service. A reason already on the job (a stale claim) is kept, with the expiry after it
 * (its own closing full stop dropped, so the two read as two sentences).
 *
 * Bounded so a backlog (retired relays, demo prints, a lowered limit) never holds locks for long: rows another
 * transaction holds are skipped (`skip locked`), and each outlet gets one `print_job.expired` event per batch, with the
 * count and the first EXPIRED_IDS_NAMED ids, so the outlet's sequence row is locked once per batch rather than once per
 * job. Ages are measured on the database's clock. A failed job never expires: it stays failed for staff to reprint or
 * reroute. A reprint or reroute asked for later is a new job, with an age of its own, so a receipt reprinted the next
 * day prints. Returns the jobs it expired.
 */
export async function expireOldJobs(opts: { hours?: number; limit?: number } = {}): Promise<ExpiredJob[]> {
  const hours = opts.hours ?? maxJobAgeHours();
  const limit = opts.limit ?? EXPIRE_BATCH;
  const note = `Not printed within ${hours === 1 ? "1 hour" : `${hours} hours`}`;
  const rows = await tx()<{ id: string; merchant_id: string; outlet_id: string; order_id: string | null; kind: string }[]>`
    with old as (
      select id from print_jobs
      where status = 'queued' and created_at < now() - make_interval(secs => ${Math.round(hours * 3600)})
      order by created_at
      limit ${limit}
      for update skip locked
    )
    update print_jobs j set status = 'expired', expired_at = now(), last_error = concat_ws('. ', nullif(rtrim(j.last_error, '. '), ''), ${note}::text)
    from old where j.id = old.id
    returning j.id, j.merchant_id, j.outlet_id, j.order_id, j.kind`;
  const expired = rows.map((r) => ({ id: r.id, merchantId: r.merchant_id, outletId: r.outlet_id, orderId: r.order_id, kind: r.kind }));
  for (const [outletId, jobs] of byOutletInLockOrder(expired)) {
    await appendEvent({
      merchantId: jobs[0]!.merchantId,
      outletId,
      type: "print_job.expired",
      aggregate: { kind: "outlet", id: outletId },
      operationId: "print_jobs.expire_old",
      payload: { count: jobs.length, job_ids: jobs.slice(0, EXPIRED_IDS_NAMED).map((j) => j.id), max_age_hours: hours },
      correlationId: randomUUID(),
    });
  }
  return expired;
}

/**
 * The expired jobs grouped by outlet, in outlet id order: each group's event locks that outlet's sequence row, and two
 * workers that take the locks in the same order cannot deadlock on them (one waits for the other instead).
 */
export function byOutletInLockOrder<J extends { outletId: string }>(jobs: J[]): [string, J[]][] {
  const byOutlet = new Map<string, J[]>();
  for (const j of jobs) (byOutlet.get(j.outletId) ?? byOutlet.set(j.outletId, []).get(j.outletId)!).push(j);
  return [...byOutlet].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Worker task: expiry batches, each in a short transaction of its own, until a batch comes back short or
 * EXPIRE_MAX_BATCHES have run; a larger backlog drains over the next runs. Returns the count and the first
 * EXPIRED_IDS_NAMED ids, for the log. `drained` means the last batch came back short: rows another transaction held
 * were skipped, so a few may still wait for the next run.
 */
export async function expireOldJobsRun(opts: { hours?: number; limit?: number; maxBatches?: number } = {}): Promise<{ count: number; ids: string[]; drained: boolean }> {
  const limit = opts.limit ?? EXPIRE_BATCH;
  let count = 0;
  const ids: string[] = [];
  for (let i = 0; i < (opts.maxBatches ?? EXPIRE_MAX_BATCHES); i++) {
    const batch = await withTransaction(() => expireOldJobs({ ...opts, limit }));
    count += batch.length;
    for (const j of batch) if (ids.length < EXPIRED_IDS_NAMED) ids.push(j.id);
    if (batch.length < limit) return { count, ids, drained: true };
  }
  return { count, ids, drained: false };
}

/**
 * Jobs not printed within LATE_JOB_SECONDS, for the POS alert. With `expiredSince`, also the jobs that expired since
 * then (the start of the business day) and have not been reprinted, for the back office: a kitchen ticket that never
 * printed is shown, not lost. A reprint, or the day's close, takes it off.
 */
export async function lateJobs(outletId: string, opts: { now?: Date; expiredSince?: Date } = {}) {
  const cutoff = new Date((opts.now ?? new Date()).getTime() - LATE_JOB_SECONDS * 1000);
  const waiting = and(sql`${printJobs.status} in ('queued','claimed','failed')`, lt(printJobs.createdAt, cutoff))!;
  const expired = opts.expiredSince
    ? sql`(${printJobs.status} = 'expired' and ${printJobs.expiredAt} >= ${opts.expiredSince.toISOString()}::timestamptz and not exists (select 1 from print_jobs r where r.reprint_of = ${printJobs.id}))`
    : null;
  return db()
    .select()
    .from(printJobs)
    .where(and(eq(printJobs.outletId, outletId), expired ? or(waiting, expired) : waiting));
}

export { tx };
