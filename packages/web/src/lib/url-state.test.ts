import assert from "node:assert/strict";
import { test } from "node:test";
import { urlStateKey, withUrlState } from "./url-state";

const follow = (href: string, values: Record<string, string | null | undefined>) => withUrlState(href, JSON.parse(urlStateKey(values)) as Record<string, string | null>);

test("a filter cleared to undefined leaves the address (Changes › Clear filters, user test T4 #2)", () => {
  const href = "https://office.test/audit?action=business_days.close&target=printer&keep=1";
  assert.equal(follow(href, { action: undefined, target: undefined }), "https://office.test/audit?keep=1");
});

test("clearing changes the key, so the address follows", () => {
  assert.notEqual(urlStateKey({ action: "orders.open" }), urlStateKey({ action: undefined }));
  assert.equal(urlStateKey({ action: undefined }), urlStateKey({ action: null }));
  assert.equal(urlStateKey({ action: "" }), urlStateKey({ action: null }));
});

test("a value sets its name and other names are kept", () => {
  assert.equal(follow("https://office.test/audit?outlet=o1", { from: "2026-06-01", to: null }), "https://office.test/audit?outlet=o1&from=2026-06-01");
});
