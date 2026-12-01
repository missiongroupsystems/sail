import type { OpenAPIHono } from "@hono/zod-openapi";
import { registerOperations, type OperationSpec } from "@sail/shared";
import { tx } from "../db/client.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, untrusted, z } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { brandScopeFor, outletScopeFor, type Principal } from "../auth/principal.js";
import { adminLockKey, replayLockKey } from "../consumers/delivery.js";
import { eventConsumer, eventConsumers } from "../consumers/registry.js";

/**
 * Admin operations on event consumers: an extension registers them in code; a merchant's Admin turns them on and off,
 * pauses them, sees where each stream is, and replays parked events. Admin only, staff only and not on MCP, like
 * Sail's other Admin-only configuration (payment providers, staff, merchant settings): an agent never decides what
 * an extension receives, and a replay repeats an extension's side effects in another system.
 */
const op = (o: Partial<OperationSpec> & { op: string; summary: string; description: string }): OperationSpec => ({ tier: "T3", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: [], mcp: { expose: false, toolsets: [] }, permission: "config.edit", ...o });

registerOperations({
  "event_consumers.list": op({ op: "event_consumers.list", summary: "Event consumers and where they are", description: "Every event consumer an extension registered (and any the merchant enabled that this register no longer has), with the event types it takes, whether it is enabled and paused, when a consumers process last looked for its work (`last_tick_at`), and per stream (an outlet, or `outlet_id: null` for merchant-level events): the last seq done, the latest seq, how many events it is behind, the last error and how many events are parked. Then the parked events by aggregate, oldest first, at most 100. An Admin limited to some outlets sees only their streams and parked events (and the merchant-level stream), and `other_outlets_hidden` says so.", tier: "T0" }),
  "event_consumers.enable": op({ op: "event_consumers.enable", summary: "Turn an event consumer on", description: "The consumer receives the merchant's events from now: each stream that already has events starts after its latest one, and a stream that starts later (a new outlet) from its first event. Needs an Admin with every outlet and brand, since it covers them all.", emits: ["event_consumer.enabled"] }),
  "event_consumers.disable": op({ op: "event_consumers.disable", summary: "Turn an event consumer off", description: "Stops delivery to the consumer for the merchant and deletes its place in every stream and its parked events. What it had not delivered yet (the events each stream was behind) and its parked events are lost: no operation brings them back, and enabling it again starts after the latest event. The audit row and the `event_consumer.disabled` event record how many streams were behind, by how many events in all, and how many parked events were dropped. Reason required. Needs an Admin with every outlet and brand.", reasonRequired: true, emits: ["event_consumer.disabled"] }),
  "event_consumers.pause": op({ op: "event_consumers.pause", summary: "Pause an event consumer", description: "No handler is called while paused; each stream keeps its place, and on resume the consumer catches up from there. Needs an Admin with every outlet and brand.", emits: ["event_consumer.paused"] }),
  "event_consumers.resume": op({ op: "event_consumers.resume", summary: "Resume a paused event consumer", description: "Delivery carries on from where each stream stopped. Needs an Admin with every outlet and brand.", emits: ["event_consumer.resumed"] }),
  "event_consumers.replay": op({ op: "event_consumers.replay", summary: "Replay parked events", description: "Delivers an aggregate's parked events again, in order (or every parked event of the consumer, without `aggregate`). When all of an aggregate's succeed, its events flow again; at the first failure the replay stops and the rest stay parked. Reason required. Needs an Admin with every outlet and brand.", reasonRequired: true, emits: ["event_consumer.replay_requested"] }),
});

const Name = z.string().min(3).max(100).regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
const Stream = z.object({ outlet_id: z.string().nullable(), last_seq: z.number().int(), latest_seq: z.number().int(), behind: z.number().int(), attempts: z.number().int(), last_error: z.string().nullable(), parked: z.number().int() });
const Parked = z.object({ aggregate: z.object({ kind: z.string(), id: z.string() }), events: z.number().int(), first_seq: z.number().int(), outlet_id: z.string().nullable(), error: z.string(), attempts: z.number().int(), parked_at: z.string(), replay_requested: z.boolean() });
const Consumer = z.object({
  name: z.string(),
  registered: z.boolean(),
  types: z.array(z.string()),
  enabled: z.boolean(),
  enabled_at: z.string().nullable(),
  paused: z.boolean(),
  last_tick_at: z.string().nullable().describe("When a consumers process last looked for this consumer's work at this merchant: about once a minute while one runs, paused or not. Null before the first. Older than a few minutes while enabled: no consumers process is running it."),
  streams: z.array(Stream),
  parked: z.array(Parked),
});
const State = z.object({ name: z.string(), enabled: z.boolean(), paused: z.boolean() });

/**
 * Every operation but `list` acts on every outlet's streams of the merchant (disable's delete cascades by foreign key,
 * which row-level security does not limit), so it needs an Admin who works with every outlet and brand: not one
 * limited to some outlets, or signed in by PIN at one outlet's till.
 */
function requireEveryOutlet(p: Principal, what: string) {
  if (outletScopeFor(p) !== "*" || brandScopeFor(p) !== "*") throw AppError.state(`${what} covers every outlet and brand`, [], "Ask an Admin who works with every outlet and brand, signed in to the back office.");
}

type EnabledRow = { consumer: string; enabled_at: Date | string; paused: boolean; last_tick_at?: Date | string | null };
/**
 * The enable row, locked: FOR UPDATE to change or delete it (pause, resume, disable), KEY SHARE to keep it while the
 * request changes the consumer's other rows (replay). Taken first, as delivery takes it (lock order:
 * `consumers/delivery.ts`, `claimStreamOnce`), so a request and delivery never deadlock. FOR UPDATE comes after the
 * consumer's Admin lock at the merchant, taken exclusively: delivery only tries that lock and backs off while an Admin
 * request wants it, so this waits only for the delivery transactions already under way, and the new KEY SHARE lockers
 * of a busy consumer cannot keep it waiting until the lock timeout (or past it, one short wait after another).
 */
async function enabledRow(merchantId: string, name: string, lock: "update" | "key share"): Promise<EnabledRow | null> {
  const sql = tx();
  if (lock === "update") await sql`select pg_advisory_xact_lock(hashtextextended(${adminLockKey(name, merchantId)}, 0))`;
  const [r] =
    lock === "update"
      ? await sql<EnabledRow[]>`select consumer, enabled_at, paused from event_consumer_merchants where consumer = ${name} and merchant_id = ${merchantId} for update`
      : await sql<EnabledRow[]>`select consumer, enabled_at, paused from event_consumer_merchants where consumer = ${name} and merchant_id = ${merchantId} for key share`;
  return r ?? null;
}

async function emit(c: { get: (k: "correlationId" | "idempotencyKey") => string | undefined }, p: Principal, type: string, payload: Record<string, unknown>, reason?: string) {
  return appendEvent({ merchantId: p.merchantId, outletId: null, type, aggregate: { kind: "event_consumer", id: p.merchantId }, operationId: type === "event_consumer.replay_requested" ? "event_consumers.replay" : `event_consumers.${type.split(".")[1]}`, payload, reason: reason ? { text: reason } : null, correlationId: c.get("correlationId")!, idempotencyKey: c.get("idempotencyKey") ?? null }, p);
}

export function eventConsumerRoutes(app: OpenAPIHono<AppEnv>) {
  const params = z.object({ name: Name });
  const empty = jsonBody(z.object({}));

  defineOp(app, { op: "event_consumers.list", method: "get", path: "/v1/event-consumers", tags: ["event consumers"], responses: { 200: jsonResponse(listResponse(Consumer).extend({ other_outlets_hidden: z.boolean().describe("True when the caller works with only some outlets: the streams and parked events of the others are not shown.") })), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const sql = tx();
    // Row-level security shows a caller limited to some outlets only theirs (and the merchant-level stream).
    const hidden = outletScopeFor(p) !== "*";
    const enabled = await sql<EnabledRow[]>`select consumer, enabled_at, paused, last_tick_at from event_consumer_merchants where merchant_id = ${p.merchantId} order by consumer`;
    const names = [...new Set([...eventConsumers().map((x) => x.name), ...enabled.map((e) => e.consumer)])].sort();
    if (!names.length) return c.json({ data: [], next_cursor: null, other_outlets_hidden: hidden }, 200);
    const streams = await sql<{ consumer: string; outlet_id: string | null; last_seq: number; latest_seq: number | null; attempts: number; last_error: string | null; parked: number }[]>`
      select c.consumer, c.outlet_id, c.last_seq, coalesce(os.next_seq, ms.next_seq) - 1 as latest_seq, c.attempts, c.last_error,
        (select count(*)::int from event_consumer_parked q where q.consumer = c.consumer and q.merchant_id = c.merchant_id and q.outlet_id is not distinct from c.outlet_id and q.replayed_at is null) as parked
      from event_consumer_cursors c
      left join outlet_sequences os on c.outlet_id is not null and os.outlet_id = c.outlet_id
      left join merchant_sequences ms on c.outlet_id is null and ms.merchant_id = c.merchant_id
      where c.merchant_id = ${p.merchantId}
      order by c.consumer, c.outlet_id nulls first`;
    const parked = await sql<{ consumer: string; aggregate_kind: string; aggregate_id: string; events: number; first_seq: number; outlet_id: string | null; error: string; attempts: number; parked_at: Date | string; replay_requested: boolean }[]>`
      select distinct on (consumer, aggregate_kind, aggregate_id) consumer, aggregate_kind, aggregate_id,
        count(*) over (partition by consumer, aggregate_kind, aggregate_id)::int as events, seq as first_seq, outlet_id, error, attempts, parked_at, replay_requested_at is not null as replay_requested
      from event_consumer_parked where merchant_id = ${p.merchantId} and replayed_at is null
      order by consumer, aggregate_kind, aggregate_id, id`;
    const data = names.map((name) => {
      const reg = eventConsumer(name);
      const en = enabled.find((e) => e.consumer === name);
      return {
        name,
        registered: !!reg,
        types: reg ? [...reg.types].sort() : [],
        enabled: !!en,
        enabled_at: en ? new Date(en.enabled_at).toISOString() : null,
        paused: en?.paused ?? false,
        last_tick_at: en?.last_tick_at ? new Date(en.last_tick_at).toISOString() : null,
        streams: streams
          .filter((s) => s.consumer === name)
          .map((s) => {
            const latest = s.latest_seq ?? 0;
            return { outlet_id: s.outlet_id, last_seq: s.last_seq, latest_seq: latest, behind: Math.max(0, latest - s.last_seq), attempts: s.attempts, last_error: s.last_error, parked: s.parked };
          }),
        parked: parked
          .filter((x) => x.consumer === name)
          .sort((a, b) => new Date(a.parked_at).getTime() - new Date(b.parked_at).getTime())
          .slice(0, 100)
          .map((x) => ({ aggregate: { kind: x.aggregate_kind, id: x.aggregate_id }, events: x.events, first_seq: x.first_seq, outlet_id: x.outlet_id, error: x.error, attempts: x.attempts, parked_at: new Date(x.parked_at).toISOString(), replay_requested: x.replay_requested })),
      };
    });
    return c.json({ data, next_cursor: null, other_outlets_hidden: hidden }, 200);
  });

  defineOp(app, { op: "event_consumers.enable", method: "post", path: "/v1/event-consumers/{name}/enable", tags: ["event consumers"], request: { params, body: empty }, responses: { 200: jsonResponse(mutationResponse(State)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { name } = c.req.valid("param");
    if (!eventConsumer(name)) throw AppError.notFound("event consumer", name);
    // It covers every stream of the merchant, and the cursors below are written under the caller's row-level security.
    requireEveryOutlet(p, "Enabling an event consumer");
    const sql = tx();
    const [row] = await sql`insert into event_consumer_merchants (consumer, merchant_id) values (${name}, ${p.merchantId}) on conflict do nothing returning consumer`;
    if (!row) throw AppError.state(`${name} is already enabled`, ["disable", "pause", "resume"]);
    // Each stream that has events starts after the latest one. The counter is read in this same statement, so an event
    // committing now is either at or below the start (committed before this statement's snapshot) or after it
    // (delivered): never lost, never twice. A stream with no counter yet starts at 0 when the consumers role finds it.
    await sql`insert into event_consumer_cursors (consumer, merchant_id, outlet_id, last_seq)
      select ${name}, merchant_id, outlet_id, next_seq - 1 from outlet_sequences where merchant_id = ${p.merchantId}
      union all
      select ${name}, merchant_id, null, next_seq - 1 from merchant_sequences where merchant_id = ${p.merchantId}`;
    await recordAudit(p, { action: "event_consumers.enable", targetKind: "event_consumer", targetId: name });
    const ev = await emit(c, p, "event_consumer.enabled", { consumer: name });
    return c.json({ data: { name, enabled: true, paused: false }, events: [ev], warnings: [] }, 200);
  });

  defineOp(app, { op: "event_consumers.disable", method: "post", path: "/v1/event-consumers/{name}/disable", tags: ["event consumers"], request: { params, body: jsonBody(z.object({ reason: untrusted(z.string().trim().min(1).max(200)) })) }, responses: { 200: jsonResponse(mutationResponse(State)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { name } = c.req.valid("param");
    const b = c.req.valid("json");
    requireEveryOutlet(p, "Turning off an event consumer");
    if (!(await enabledRow(p.merchantId, name, "update"))) throw AppError.notFound("enabled event consumer", name);
    // What is lost, counted as the list shows it: each stream's latest seq less its place, and the parked events.
    const [lost] = await tx()<{ streams_behind: number; events_behind: number; parked_dropped: number }[]>`
      select count(*) filter (where s.latest > c.last_seq)::int as streams_behind, coalesce(sum(greatest(s.latest - c.last_seq, 0)), 0)::int as events_behind,
        (select count(*)::int from event_consumer_parked where consumer = ${name} and merchant_id = ${p.merchantId} and replayed_at is null) as parked_dropped
      from event_consumer_cursors c
      cross join lateral (select coalesce((select next_seq from outlet_sequences where c.outlet_id is not null and outlet_id = c.outlet_id), (select next_seq from merchant_sequences where c.outlet_id is null and merchant_id = c.merchant_id), 1) - 1 as latest) s
      where c.consumer = ${name} and c.merchant_id = ${p.merchantId}`;
    const dropped = { streams_behind: lost?.streams_behind ?? 0, events_behind: lost?.events_behind ?? 0, parked_dropped: lost?.parked_dropped ?? 0 };
    // The cursors and parked events go with it (foreign keys, on delete cascade).
    await tx()`delete from event_consumer_merchants where consumer = ${name} and merchant_id = ${p.merchantId}`;
    await recordAudit(p, { action: "event_consumers.disable", targetKind: "event_consumer", targetId: name, reason: b.reason, details: dropped });
    const ev = await emit(c, p, "event_consumer.disabled", { consumer: name, ...dropped }, b.reason);
    return c.json({ data: { name, enabled: false, paused: false }, events: [ev], warnings: [] }, 200);
  });

  for (const [verb, paused] of [["pause", true], ["resume", false]] as const) {
    defineOp(app, { op: `event_consumers.${verb}`, method: "post", path: `/v1/event-consumers/{name}/${verb}`, tags: ["event consumers"], request: { params, body: empty }, responses: { 200: jsonResponse(mutationResponse(State)), ...errorResponses } }, async (c) => {
      const p = c.get("principal");
      const { name } = c.req.valid("param");
      requireEveryOutlet(p, `${paused ? "Pausing" : "Resuming"} an event consumer`);
      const row = await enabledRow(p.merchantId, name, "update");
      if (!row) throw AppError.notFound("enabled event consumer", name);
      if (row.paused === paused) throw AppError.state(`${name} is already ${paused ? "paused" : "running"}`, [paused ? "resume" : "pause"]);
      await tx()`update event_consumer_merchants set paused = ${paused}, updated_at = now() where consumer = ${name} and merchant_id = ${p.merchantId}`;
      await recordAudit(p, { action: `event_consumers.${verb}`, targetKind: "event_consumer", targetId: name });
      const ev = await emit(c, p, paused ? "event_consumer.paused" : "event_consumer.resumed", { consumer: name });
      return c.json({ data: { name, enabled: true, paused }, events: [ev], warnings: [] }, 200);
    });
  }

  defineOp(
    app,
    {
      op: "event_consumers.replay",
      method: "post",
      path: "/v1/event-consumers/{name}/replay",
      tags: ["event consumers"],
      request: { params, body: jsonBody(z.object({ reason: untrusted(z.string().trim().min(1).max(200)), aggregate: z.object({ kind: z.string().min(1).max(60), id: z.uuid() }).optional() })) },
      responses: { 200: jsonResponse(mutationResponse(z.object({ name: z.string(), replaying: z.number().int() }))), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const { name } = c.req.valid("param");
      const b = c.req.valid("json");
      requireEveryOutlet(p, "Replaying an event consumer's parked events");
      if (!(await enabledRow(p.merchantId, name, "key share"))) throw AppError.notFound("enabled event consumer", name);
      const sql = tx();
      const only = b.aggregate ? sql`and aggregate_kind = ${b.aggregate.kind} and aggregate_id = ${b.aggregate.id}` : sql``;
      // The consumer's replay lock at this merchant first, as parking takes it: a claim parking an event behind a parked
      // one has then either committed (and the update below marks its row too) or waits, and copies the request when it
      // parks. Otherwise that event would stay parked behind a replay that stops before it. One lock however many
      // aggregates are parked, so replaying thousands of them does not fill the lock table.
      await sql`select pg_advisory_xact_lock(hashtextextended(${replayLockKey(name, p.merchantId)}, 0))`;
      const rows = await sql`update event_consumer_parked set replay_requested_at = now() where consumer = ${name} and merchant_id = ${p.merchantId} and replayed_at is null ${only}`;
      if (!rows.count) throw AppError.state(b.aggregate ? `Nothing of that ${b.aggregate.kind} is parked for ${name}` : `Nothing is parked for ${name}`, []);
      await recordAudit(p, { action: "event_consumers.replay", targetKind: "event_consumer", targetId: name, reason: b.reason, details: { aggregate: b.aggregate ?? null, events: rows.count } });
      const ev = await emit(c, p, "event_consumer.replay_requested", { consumer: name, aggregate: b.aggregate ?? null, events: rows.count }, b.reason);
      return c.json({ data: { name, replaying: rows.count }, events: [ev], warnings: [] }, 200);
    },
  );
}
