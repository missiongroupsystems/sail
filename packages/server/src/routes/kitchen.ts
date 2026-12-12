import type { OpenAPIHono } from "@hono/zod-openapi";
import { HeldCourseSchema, registerOperations, type OperationSpec } from "@sail/shared";
import { displayDestinations } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { compact, defineCrud } from "../lib/crud.js";
import { defineOp, errorResponses, jsonBody, jsonResponse, mutationResponse, z, untrusted } from "../lib/openapi.js";
import { outletVisible } from "../auth/principal.js";
import { actOnTicket, allDay, destinationScope, openTickets, orderTickets, type TicketAction } from "../services/kitchen.js";

const op = (o: Partial<OperationSpec> & { op: string; summary: string; description: string }): OperationSpec => ({ tier: "T0", minRole: null, overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "station", "agent"], emits: [], mcp: { expose: true, toolsets: ["kitchen", "pos.read"] }, ...o });

// Bumping is the kitchen's call: displays and staff only, never agents, and not on MCP.
const act = (action: TicketAction, summary: string, description: string, emits: string): OperationSpec => op({ op: `kitchen_tickets.${action}`, summary, description, tier: "T1", principals: ["station", "staff"], emits: [emits, "order.kitchen_progress"], mcp: { expose: false, toolsets: [] } });

registerOperations({
  "kitchen_tickets.list": op({ op: "kitchen_tickets.list", summary: "Kitchen display tickets of an outlet", description: "Tickets still on the kitchen display (not bumped), oldest fire first, with their lines (voided quantities struck), order, table and the `changed` flag, plus `last_bumped`, the latest ticket bumped today that recall accepts (something still to make), for the display's Recall. With `order_id`, every ticket of that order in any state (the POS shows a line as ready once its tickets are bumped). A display station sees only its assigned destinations. Tickets left from an earlier business day (the order finished or its day closed) are not on the board; `earlier` counts them, and `earlier=true` lists them instead. `done=true` lists today's bumped tickets instead, the latest first, so any of them can be recalled. While the merchant has course names (dine-in only), each line has the course it was sent with (`course_no`, and `course_name` as it was then) and each ticket has `held_courses`: the order's courses still held, counting only held items that would route to that ticket's destination (a guest's round still waiting for staff is not held). `held_courses` is read live, not kept on the ticket, so it changes without any `kitchen_ticket.*` event: when a line is added, held, released, sent, voided or moved to another course, a course is held or released, a guest's round is accepted, the order changes type, or the course names change. A display that shows it refetches on these events of the orders on its board: `course.held` and `course.released`, `order.fired` and `order.type_changed`, `line.*` and `round.*`; and on `menu.updated` (the course names). The shape is `HeldCourse` in `@sail/shared`: its `quantity` counts items, where an order's course `counts` count lines. Every ticket of one order at one destination carries the same `held_courses`, so a display shows it once per order per destination: on the open ticket with the highest round, never on a done or recalled ticket. With no course names these fields are absent. Never changes anything.", principals: ["staff", "station", "agent"] }),
  "kitchen_tickets.all_day": op({ op: "kitchen_tickets.all_day", summary: "All-day count of items on the kitchen display", description: "For each product, the quantity still to make across the open tickets (not bumped, not cancelled, voids subtracted), largest first." }),
  "kitchen_tickets.start": act("start", "Start a kitchen ticket", "Marks a new or recalled ticket in progress. Tapping it again changes nothing.", "kitchen_ticket.started"),
  "kitchen_tickets.bump": act("bump", "Bump a kitchen ticket (ready)", "Marks the ticket ready and takes it off the display; a cancelled ticket stays cancelled and only leaves the display. When it was the order's last ticket still on a display (and nothing waits to be sent), a sent order becomes ready. A second bump, from this display or another showing the same destination, returns the ticket unchanged.", "kitchen_ticket.bumped"),
  "kitchen_tickets.recall": act("recall", "Recall a bumped kitchen ticket", "Puts a ready ticket back on the display: any ticket bumped ready, as the display's Done list offers them, not only the last. Recalling a ticket already on the display changes nothing.", "kitchen_ticket.recalled"),
});

const DestinationSchema = z.object({ id: z.string(), outlet_id: z.string(), name: z.string(), include_tags: z.array(z.string()), exclude_tags: z.array(z.string()), order_types: z.array(z.string()), sources: z.array(z.string()), is_default: z.boolean(), archived: z.boolean() });
const DestinationCreate = z.object({
  id: z.uuid().optional(),
  outlet_id: z.uuid(),
  name: z.string().trim().min(1).max(80),
  include_tags: z.array(z.string()).optional(),
  exclude_tags: z.array(z.string()).optional(),
  order_types: z.array(z.enum(["dine_in", "takeaway", "pickup", "delivery"])).optional(),
  sources: z.array(z.enum(["pos", "guest"])).optional(),
  is_default: z.boolean().optional(),
});
const toDestination = (d: typeof displayDestinations.$inferSelect) => ({ id: d.id, outlet_id: d.outletId, name: d.name, include_tags: d.includeTags, exclude_tags: d.excludeTags, order_types: d.orderTypes, sources: d.sources, is_default: d.isDefault, archived: d.archivedAt != null });

const TicketLineSchema = z.object({
  id: z.string(),
  order_line_id: z.string(),
  product_id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  voided_quantity: z.number().int(),
  modifiers: z.array(z.string()),
  notes: untrusted(z.string().nullable()),
  /** A guest's allergies flagged on the line when it was sent (allergen codes). Empty: none. */
  allergy_flags: z.array(z.string()),
  seat_no: z.number().int().nullable(),
  /** The course the line was sent with, or null for none. Present only while the merchant has course names. */
  course_no: z.number().int().nullable().optional(),
  /** That course's name when the line was sent (a rename later does not change it), or null. Present only while the merchant has course names. */
  course_name: z.string().nullable().optional(),
  source: z.string(),
});
const TicketSchema = z.object({
  id: z.string(),
  outlet_id: z.string(),
  destination_id: z.string(),
  destination_name: z.string(),
  order_id: z.string(),
  order_no: z.string(),
  order_type: z.string(),
  table_name: z.string().nullable(),
  customer_name: untrusted(z.string().nullable()),
  /** The time a pickup or delivery order was taken for ("Ready by 9:15 pm"), or null. */
  ready_by: z.string().nullable(),
  pax: z.number().int().nullable(),
  round_no: z.number().int(),
  server_name: z.string().nullable(),
  status: z.enum(["new", "in_progress", "ready", "recalled", "cancelled"]),
  /** A later event (a void) changed the ticket after it reached the display. */
  changed: z.boolean(),
  fired_at: z.string(),
  started_at: z.string().nullable(),
  bumped_at: z.string().nullable(),
  recalled_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  lines: z.array(TicketLineSchema),
  /**
   * The order's courses still held whose held items would route to this ticket's destination, in course order, with
   * their current names: what the kitchen should expect next. Empty for an order that is not dine-in. Present only
   * while the merchant has course names.
   */
  held_courses: z.array(HeldCourseSchema).optional(),
});
const ListQuery = z.object({
  destination_id: z.uuid().optional(),
  order_id: z.uuid().optional(),
  earlier: z.enum(["true", "false"]).optional(),
  done: z.enum(["true", "false"]).optional().describe("true: today's bumped (ready) tickets instead, the latest bump first, at most 50, to recall any of them."),
});

export function kitchenRoutes(app: OpenAPIHono<AppEnv>) {
  defineCrud(app, {
    group: "display_destinations",
    path: "/v1/display-destinations",
    tag: "kitchen",
    noun: "kitchen display destination",
    table: displayDestinations,
    columns: { id: displayDestinations.id, merchantId: displayDestinations.merchantId, outletId: displayDestinations.outletId, archivedAt: displayDestinations.archivedAt, name: displayDestinations.name },
    api: DestinationSchema,
    create: DestinationCreate,
    patch: DestinationCreate.omit({ id: true, outlet_id: true }).partial(),
    aggregateKind: "display_destination",
    toApi: toDestination,
    fromCreate: (b) => ({ id: b.id, merchantId: "", outletId: b.outlet_id, name: b.name, includeTags: b.include_tags ?? [], excludeTags: b.exclude_tags ?? [], orderTypes: b.order_types ?? [], sources: b.sources ?? [], isDefault: b.is_default ?? false }),
    fromPatch: (b) => compact({ name: b.name, includeTags: b.include_tags, excludeTags: b.exclude_tags, orderTypes: b.order_types, sources: b.sources, isDefault: b.is_default }),
  });

  defineOp(
    app,
    { op: "kitchen_tickets.list", method: "get", path: "/v1/outlets/{id}/kitchen-tickets", tags: ["kitchen"], request: { params: z.object({ id: z.uuid() }), query: ListQuery }, responses: { 200: jsonResponse(z.object({ data: z.array(TicketSchema), next_cursor: z.string().nullable(), last_bumped: TicketSchema.nullable(), earlier: z.number().int() })), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const q = c.req.valid("query");
      if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
      const scope = await destinationScope(p);
      if (q.order_id) return c.json({ data: await orderTickets(id, q.order_id, scope), next_cursor: null, last_bumped: null, earlier: 0 }, 200);
      const { open, lastBumped, earlier } = await openTickets(id, scope, q.destination_id, { earlier: q.earlier === "true", done: q.done === "true" });
      return c.json({ data: open, next_cursor: null, last_bumped: lastBumped, earlier }, 200);
    },
  );

  defineOp(
    app,
    { op: "kitchen_tickets.all_day", method: "get", path: "/v1/outlets/{id}/kitchen-tickets/all-day", tags: ["kitchen"], request: { params: z.object({ id: z.uuid() }), query: ListQuery.pick({ destination_id: true }) }, responses: { 200: jsonResponse(z.object({ data: z.array(z.object({ product_id: z.string(), name: z.string(), quantity: z.number().int() })) })), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const q = c.req.valid("query");
      if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
      return c.json({ data: await allDay(id, await destinationScope(p), q.destination_id) }, 200);
    },
  );

  for (const action of ["start", "bump", "recall"] as const) {
    defineOp(app, { op: `kitchen_tickets.${action}`, method: "post", path: `/v1/kitchen-tickets/{id}/${action}`, tags: ["kitchen"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(TicketSchema)), ...errorResponses } }, async (c) => {
      const { id } = c.req.valid("param");
      const r = await actOnTicket(action, id, c.get("principal"), { correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") ?? null });
      return c.json({ data: r.ticket, events: r.events, warnings: [] }, 200);
    });
  }
}
