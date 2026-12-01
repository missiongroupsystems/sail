import { currentEventType } from "@sail/shared";
import type { events } from "../db/schema/index.js";
import { toEvent } from "../routes/events.js";
import type { ConsumerEvent } from "./registry.js";

/**
 * Personal data never reaches a consumer. Removed wherever they appear in a payload: a customer's reference (name and
 * mobile, `order.opened`, `order.details_updated`), name, email, phone, mobile and delivery address, a guest's name
 * (`round.submitted`) and an approver's name. From the staff events (`staff.created`, `staff.updated`) the person's
 * name and initials. From the actor and the approval, the staff member's name (their id and role stay). A deny-list by
 * key: free text that people type for the register's own use (`notes`, `delivery_notes`, `reason.text`) is passed as
 * typed, and extension authors are told to treat it as personal data (docs/extensions.md).
 */
export const PERSONAL_KEYS: ReadonlySet<string> = new Set(["customer_ref", "customer_name", "guest_name", "delivery_address", "email", "phone", "mobile", "approver_name"]);
export const PERSONAL_KEYS_BY_TYPE: Readonly<Record<string, readonly string[]>> = { "staff.created": ["name", "initials"], "staff.updated": ["name", "initials"] };

function strip(v: unknown, keys: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => strip(x, keys));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !keys.has(k)).map(([k, x]) => [k, strip(x, keys)]));
  return v;
}

export function toConsumerEvent(row: typeof events.$inferSelect, attempt: number): ConsumerEvent {
  const e = toEvent(row);
  const type = currentEventType(e.type);
  if (!type) throw new Error(`event ${e.id} has the type ${e.type}, which is not in EVENT_TYPES`);
  const byType = Object.hasOwn(PERSONAL_KEYS_BY_TYPE, type) ? PERSONAL_KEYS_BY_TYPE[type] : undefined;
  const payloadKeys = byType ? new Set([...PERSONAL_KEYS, ...byType]) : PERSONAL_KEYS;
  const { name: _actorName, ...actor } = e.actor;
  return {
    ...e,
    type,
    merchant_id: row.merchantId,
    actor,
    approval: e.approval ? (strip(e.approval, PERSONAL_KEYS) as Record<string, unknown>) : null,
    payload: strip(e.payload, payloadKeys),
    attempt,
  };
}
