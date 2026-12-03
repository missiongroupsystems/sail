import assert from "node:assert/strict";
import { test } from "node:test";
import { compact } from "./AuditView";

/** A printer save in the Changes list reads in the sheet's own words (user test T4 #10). */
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
