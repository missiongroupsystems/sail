import { currentEventType, EVENT_TYPE_ALIASES, type EventType } from "@sail/shared";
import { logger, type Logger } from "../logger.js";
import type { ConsumerRecords } from "./records.js";

/**
 * Event consumers: an extension's server module names the event types it wants and a handler, and the `consumers`
 * process role hands it the register's events of each merchant that enabled it, in order within each stream, at least
 * once (docs/extensions.md, "Event consumers").
 */

/**
 * What a handler receives: the event as `events.list` returns it, plus its merchant and which attempt this is (1 for the
 * first delivery). Personal data is removed first (`toConsumerEvent`): a customer's name, mobile, email and address,
 * a guest's name, and the names of staff in the actor, approval and staff events.
 */
export type ConsumerEvent = {
  id: string;
  merchant_id: string;
  outlet_id: string | null;
  seq: number;
  business_date: string;
  occurred_at: string;
  type: EventType;
  aggregate: { kind: string; id: string; version: number };
  operation_id: string;
  actor: Record<string, unknown>;
  approval: Record<string, unknown> | null;
  reason: Record<string, unknown> | null;
  causation_id: string | null;
  correlation_id: string;
  payload: unknown;
  /** 1 on the first delivery; higher on a retry, a delivery after a lost lease, or a replay. */
  attempt: number;
};

export type ConsumerContext = {
  merchantId: string;
  /** Aborted when the call passes its time limit, or when the process stops or loses the stream's lease. */
  signal: AbortSignal;
  /** A logger that names the consumer, merchant, stream and seq. */
  log: Logger;
  /**
   * Read records: the merchant's own rows in a versioned shape (`records.order(id)`: an order as the register stores
   * it), each read in a short read-only transaction of its own under row-level security as the event's merchant.
   */
  records: ConsumerRecords;
};

export type EventConsumer = {
  /** Unique, and prefixed like an extension's operation keys: `ext.stock`. */
  name: string;
  /** Names from `EVENT_TYPES` (`@sail/shared`). Events of other types only move the consumer's place on. */
  types: readonly string[];
  /** Must be idempotent: an event can arrive more than once. `event.id` is a natural key. */
  handle: (event: ConsumerEvent, ctx: ConsumerContext) => Promise<void>;
};

export type RegisteredConsumer = {
  name: string;
  /** The current names it asked for. */
  types: ReadonlySet<EventType>;
  /** The stored names that match: the current names and any old name of each, for one release after a rename. */
  storedTypes: string[];
  handle: EventConsumer["handle"];
};

const NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const consumers = new Map<string, RegisteredConsumer>();

/**
 * Registers a consumer when its module is imported, at start-up. Throws, so start-up fails, on a name that is not
 * prefixed or is taken, no types, or a type that is not a Sail event type. Returns how to remove it again (tests).
 */
export function registerEventConsumer(c: EventConsumer): () => void {
  if (typeof c.name !== "string" || !NAME.test(c.name) || c.name.length > 100) throw new Error(`Event consumer name "${c.name}" must be lowercase and prefixed like an operation key, for example "ext.stock"`);
  if (consumers.has(c.name)) throw new Error(`Event consumer ${c.name} is already registered`);
  if (typeof c.handle !== "function") throw new Error(`Event consumer ${c.name} has no handle function`);
  if (!Array.isArray(c.types) || c.types.length === 0) throw new Error(`Event consumer ${c.name} names no event types`);
  const types = new Set<EventType>();
  for (const t of c.types) {
    const now = currentEventType(t);
    if (!now) throw new Error(`Event consumer ${c.name}: "${t}" is not a Sail event type (EVENT_TYPES in @sail/shared)`);
    if (now !== t) logger.warn({ consumer: c.name, old: t, now }, "event consumer names an event type by its old name; use the new one before the next release");
    types.add(now);
  }
  const storedTypes = [...types, ...Object.entries(EVENT_TYPE_ALIASES).filter(([, now]) => types.has(now)).map(([old]) => old)];
  const entry: RegisteredConsumer = { name: c.name, types, storedTypes, handle: c.handle };
  consumers.set(c.name, entry);
  return () => {
    if (consumers.get(c.name) === entry) consumers.delete(c.name);
  };
}

export function eventConsumer(name: string): RegisteredConsumer | undefined {
  return consumers.get(name);
}

export function eventConsumers(): RegisteredConsumer[] {
  return [...consumers.values()];
}
