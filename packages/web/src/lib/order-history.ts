import { auditActionLabel, eventLabel } from "@/lib/format";

/** The parts of an order's event, and of an audit entry about it, that its history shows. */
export type HistoryEvent = { id: string; type: string; payload?: unknown; occurred_at: string; actor?: unknown; approval?: unknown; reason?: unknown };
export type HistoryAudit = { id: string; action: string; details?: Record<string, unknown> | null; occurred_at: string; actor_name?: string | null; approver_name?: string | null; reason?: string | null };
/** `about`: who did it, who approved it, then why. */
export type HistoryRow = { id: string; at: string; label: string; about: string };

/**
 * The audited actions that write an event on the order as well, with the same person, approver and reason. Every other
 * action is shown from its audit entry, one added later included: turning down an assistant's request to void an item
 * leaves no event on the order, and its reason is kept nowhere else.
 */
const TOLD_BY_AN_EVENT = new Set([
  "orders.open", "orders.change_type", "orders.move_table", "orders.cancel", "orders.reopen",
  "lines.add_open_price", "lines.void", "lines.void_fired",
  "adjustments.apply_manual", "adjustments.remove",
  "payments.start", "payments.cancel", "payments.record", "payments.void", "refunds.create", "documents.issue_invoice",
  "rounds.accept", "rounds.reject",
]);

function field(o: unknown, key: string): string | null {
  const v = o && typeof o === "object" ? (o as Record<string, unknown>)[key] : null;
  return v ? String(v) : null;
}
function about(actor: string | null | undefined, approver: string | null | undefined, reason: string | null | undefined): string {
  return [actor, approver ? `approved by ${approver}` : null, reason].filter(Boolean).join(" · ");
}

/**
 * One list, oldest first: the order's events in the register's order, with the audit entries no event tells put in by
 * their time. A reprice is the register's bookkeeping between the things a person did, and is left out.
 */
export function orderHistory(events: HistoryEvent[], audit: HistoryAudit[]): HistoryRow[] {
  const extra: HistoryRow[] = audit
    .filter((a) => !TOLD_BY_AN_EVENT.has(a.action))
    .map((a) => ({ id: a.id, at: a.occurred_at, label: auditActionLabel(a.action, a.details), about: about(a.actor_name, a.approver_name, a.reason) }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const rows: HistoryRow[] = [];
  for (const e of events) {
    if (e.type === "order.repriced") continue;
    while (extra.length && Date.parse(extra[0]!.at) < Date.parse(e.occurred_at)) rows.push(extra.shift()!);
    rows.push({ id: e.id, at: e.occurred_at, label: eventLabel(e.type, e.payload), about: about(field(e.actor, "name"), field(e.approval, "approver_name"), field(e.reason, "text")) });
  }
  return [...rows, ...extra];
}
