import assert from "node:assert/strict";
import { test } from "node:test";
import { actionLabel, compact, detailsLine } from "./AuditView";

/** A printer save in the Activity list reads in the sheet's own words (user test T4 #10). */
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

test("a printer's address reads as IP address, not Ip", () => {
  const text = compact({ details: { ip: "192.168.1.50", port: 9100 }, target_label: "Kitchen", value_kind: null }, money);
  assert.equal(text, "IP address: 192.168.1.50 · Port: 9100");
});

test("the printer's switches read as the sheet labels them", () => {
  const text = compact({ details: { is_default_kitchen: true, code_page_cjk: true }, target_label: "Kitchen", value_kind: null }, money);
  assert.equal(text, "Default kitchen printer · Chinese, Japanese, Korean names");
});

test("a brand's logo reads as the fact, never its bytes or size", () => {
  assert.equal(compact({ details: { name: "Juniper Kitchen", logo: "set", logo_bytes: 2048 }, target_label: "Juniper", value_kind: null }, money), "Name: Juniper Kitchen · Logo set");
  assert.equal(compact({ details: { logo: "removed" }, target_label: "Juniper", value_kind: null }, money), "Logo removed");
});

test("a payment image says which one was set, so a swapped code can be told from one saved again", () => {
  assert.equal(compact({ details: { payment_image: "set", payment_image_fingerprint: "3f2a9c1b5d6e7f80" }, target_label: "Screen", value_kind: null }, money), "Payment image set (fingerprint 3f2a9c1b5d6e7f80)");
  assert.equal(compact({ details: { payment_image: "removed" }, target_label: "Screen", value_kind: null }, money), "Payment image removed");
});

test("nested details are counted in words, never as +3 more", () => {
  const text = compact({ details: { a: { x: 1 }, b: [1], c: { y: 2 }, port: 9100 }, target_label: null, value_kind: null }, money);
  assert.equal(text, "Port: 9100 · and 3 more");
});

test("the keys the reviewer saw fall through read as words", () => {
  const text = compact({ details: { provider_ref: "pi_123", reversed_payments: 2, takeaway_ref: "Ann" }, target_label: null, value_kind: null }, money);
  assert.equal(text, "Provider reference: pi_123 · Payments reversed: 2 · Takeaway reference: Ann");
  assert.equal(compact({ details: { sections_replaced: true }, target_label: null, value_kind: null }, money), "Menu sections changed");
  // A menu saved without new sections says nothing about them.
  assert.equal(compact({ details: { sections_replaced: false }, target_label: null, value_kind: null }, money), "—");
});

test("a shift close names its cash difference as the reports do", () => {
  // The register's order (counted, expected, difference, reason).
  const text = compact({ details: { counted: 9_500, expected: 10_000, variance: -500, variance_reason: "Short at close" }, target_label: null, value_kind: null }, money);
  assert.equal(text, "Counted: $95.00 · Expected: $100.00 · Cash difference: $5.00 short · Reason: Short at close");
  assert.equal(compact({ details: { variance: 250 }, target_label: null, value_kind: null }, money), "Cash difference: $2.50 over");
  assert.equal(compact({ details: { variance: 0 }, target_label: null, value_kind: null }, money), "Cash difference: $0.00");
});

test("a cancelled order's reason stands alone, and an order type reads as the app says it", () => {
  assert.equal(detailsLine("Guest left", compact({ details: { order_no: "P-0007" }, target_label: null, value_kind: null }, money)), "Guest left");
  assert.equal(detailsLine(null, "—"), "—");
  assert.equal(detailsLine("Wrong table", "Port: 9100"), "Wrong table · Port: 9100");
  assert.equal(compact({ details: { order_type: "dine_in" }, target_label: null, value_kind: null }, money), "Type: Dine-in");
});

test("long details are shown whole, never cut short", () => {
  const description = "A slow-cooked broth with noodles, herbs and a soft egg, served with a small dish of pickled chillies and lime on the side";
  assert.equal(compact({ details: { description, port: 9100 }, target_label: null, value_kind: null }, money), `Description: ${description} · Port: 9100`);
});

test("an approved proposal that then failed says so in the action, once", () => {
  const entry = (outcome: string) => ({ action: "proposals.approve", target_kind: "check", target_label: "P-0007 · Bill 1", value_kind: null, details: { proposal_id: "p1", operation_id: "refunds.create", outcome } });
  assert.equal(actionLabel(entry("failed")), "Approved a proposal, but it failed");
  assert.equal(actionLabel(entry("approved")), "Approved a proposal");
  assert.equal(compact(entry("failed"), money), "—");
});
