import assert from "node:assert/strict";
import { test } from "node:test";
import type { PricingRuleVersion } from "@/lib/api/types";
import { emptyForm, formFrom, RuleFormSchema, toBody } from "./rule-form";

const TZ = "UTC";
const version = (scope: Record<string, unknown>) => ({ rule_key: "promo", body: { kind: "discount", name: "Promo", calc: "percent", value: { type: "fixed", amount: 1000 }, scope, priority: 50, application: "auto", report_class: "promo" } }) as unknown as PricingRuleVersion;

test("a tags scope saves match all only when chosen; any is left out, as stored rules have it", () => {
  const form = { ...emptyForm("discount"), name: "Promo", rule_key: "promo", amount: 1000, scope_type: "tags" as const, scope_tags: ["vegan", "spicy"] };
  assert.deepEqual(toBody(form, TZ).scope, { type: "tags", tags: ["vegan", "spicy"] });
  assert.deepEqual(toBody({ ...form, scope_tag_match: "all" }, TZ).scope, { type: "tags", tags: ["vegan", "spicy"], match: "all" });
});

test("a stored tags scope opens with its match, any when it has none", () => {
  assert.equal(formFrom(version({ type: "tags", tags: ["vegan"] }), TZ).scope_tag_match, "any");
  assert.equal(formFrom(version({ type: "tags", tags: ["vegan", "spicy"], match: "all" }), TZ).scope_tag_match, "all");
});

test("the internal ID says what is wrong in its own words", () => {
  const r = RuleFormSchema.safeParse({ ...emptyForm("discount"), name: "Promo", amount: 1000, rule_key: "" });
  assert.equal(r.success, false);
  const messages = Object.fromEntries((r.error?.issues ?? []).toReversed().map((i) => [i.path.join("."), i.message]));
  assert.equal(messages.rule_key, "Enter an internal ID");
});

test("a saved rule carries no priority: the register keeps an edited rule's place and puts a new one last", () => {
  assert.equal("priority" in toBody({ ...emptyForm("discount"), name: "Promo", rule_key: "promo", amount: 1000 }, TZ), false);
  assert.equal("priority" in toBody(formFrom(version({ type: "all" }), TZ), TZ), false);
});
