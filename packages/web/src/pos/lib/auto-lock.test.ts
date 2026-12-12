import assert from "node:assert/strict";
import { test } from "node:test";
import { idleLockSeconds, idleWarns, locksAfterOrder } from "./auto-lock";

test("the idle lock is the smaller of the station's timer and the register's limit", () => {
  assert.equal(idleLockSeconds(null, 900), 900);
  assert.equal(idleLockSeconds(undefined, 900), 900);
  assert.equal(idleLockSeconds(180, 900), 180);
  // The register's limit stays the ceiling, also when it was lowered after the station was set.
  assert.equal(idleLockSeconds(900, 300), 300);
  // After each order keeps the register's limit for a station left alone.
  assert.equal(idleLockSeconds(0, 900), 900);
});

test("a short timer locks without the dim warning", () => {
  assert.equal(idleWarns(15), false);
  assert.equal(idleWarns(29), false);
  assert.equal(idleWarns(30), true);
  assert.equal(idleWarns(900), true);
});

const sent = { status: "fired" } as const;
const unpaid = { status: "open", paid_total: 0, balance: 1200 } as const;
const paid = { status: "paid", paid_total: 1200, balance: 0 } as const;

test("after each order locks once the order is sent, paid or left with nothing unsent", () => {
  assert.equal(locksAfterOrder(0, "sent", { lines: [sent], checks: [unpaid] }), true);
  assert.equal(locksAfterOrder(0, "left", { lines: [sent, { status: "held" }], checks: [unpaid] }), true);
  assert.equal(locksAfterOrder(0, "paid", { lines: [sent], checks: [paid] }), true);
});

test("after each order never locks in the middle of an unsent order or a payment", () => {
  // A line added while the Send was on the wire, or left unsent on the way back to the floor.
  assert.equal(locksAfterOrder(0, "sent", { lines: [sent, { status: "pending" }], checks: [unpaid] }), false);
  assert.equal(locksAfterOrder(0, "left", { lines: [{ status: "pending" }], checks: [unpaid] }), false);
  // A bill part paid, and another bill still to pay after this one (Next bill).
  assert.equal(locksAfterOrder(0, "sent", { lines: [sent], checks: [{ status: "open", paid_total: 500, balance: 700 }] }), false);
  assert.equal(locksAfterOrder(0, "paid", { lines: [sent], checks: [paid, unpaid] }), false);
});

test("only a station set to After each order locks on these steps", () => {
  const order = { lines: [sent], checks: [paid] };
  for (const seconds of [null, undefined, 30, 900]) assert.equal(locksAfterOrder(seconds, "paid", order), false);
  assert.equal(locksAfterOrder(0, "sent", null), false);
});
