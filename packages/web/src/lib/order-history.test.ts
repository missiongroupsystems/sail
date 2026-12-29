import assert from "node:assert/strict";
import { test } from "node:test";
import { orderHistory } from "./order-history";

const at = (minute: number) => `2026-07-01T10:0${minute}:00.000Z`;
const event = (id: string, type: string, minute: number, more = {}) => ({ id, type, occurred_at: at(minute), actor: { name: "Sam" }, approval: null, reason: null, payload: {}, ...more });

test("an assistant's request turned down is in the order's history with its reason, at its time", () => {
  const rows = orderHistory(
    [event("e1", "order.opened", 0), event("e2", "order.repriced", 1), event("e3", "order.completed", 5)],
    [
      { id: "a3", action: "proposals.approve", occurred_at: at(6), actor_name: "Mia", details: { outcome: "approved" } },
      { id: "a4", action: "proposals.approve", occurred_at: at(7), actor_name: "Mia", details: { outcome: "failed" } },
      { id: "a2", action: "proposals.reject", occurred_at: at(3), actor_name: "Mia", reason: "Guest already ate it" },
      { id: "a1", action: "orders.open", occurred_at: at(0), actor_name: "Sam" },
    ],
  );
  assert.deepEqual(
    rows.map((r) => [r.label, r.about]),
    [
      ["Order opened", "Sam"],
      ["Turned down a proposal", "Mia · Guest already ate it"],
      ["Order completed", "Sam"],
      ["Approved a proposal", "Mia"],
      ["Approved a proposal, but it failed", "Mia"],
    ],
  );
});

test("an action an event tells is listed once, with who approved it and why", () => {
  const rows = orderHistory(
    [event("e1", "line.voided", 2, { approval: { approver_name: "Mia" }, reason: { text: "Spilt" }, payload: { after_firing: true } })],
    [{ id: "a1", action: "lines.void_fired", occurred_at: at(2), actor_name: "Sam", approver_name: "Mia", reason: "Spilt" }],
  );
  assert.deepEqual(rows.map((r) => [r.label, r.about]), [["Item voided", "Sam · approved by Mia · Spilt"]]);
});

test("an action the list does not know is shown, never dropped", () => {
  assert.equal(orderHistory([], [{ id: "a1", action: "orders.something_new", occurred_at: at(1) }]).length, 1);
});
