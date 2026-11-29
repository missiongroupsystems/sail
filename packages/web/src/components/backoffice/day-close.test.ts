import assert from "node:assert/strict";
import { test } from "node:test";
import { dayClosedAt, dayCloseState } from "./day-close";

const closedReport = { data: { closed: { closed_at: "2026-11-28T15:00:00.000Z" } }, isPlaceholderData: false };
const openReport = { data: { closed: null }, isPlaceholderData: false };

test("a day the register says is closed reads closed, though this page did not close it", () => {
  assert.equal(dayClosedAt("2026-11-28", null, closedReport), "2026-11-28T15:00:00.000Z");
});

test("an open day, a report still loading, and another day's report on screen all read open", () => {
  assert.equal(dayClosedAt("2026-11-29", null, openReport), null);
  assert.equal(dayClosedAt("2026-11-29", null, { data: undefined, isPlaceholderData: false }), null);
  assert.equal(dayClosedAt("2026-11-29", null, { ...closedReport, isPlaceholderData: true }), null);
});

test("the close just made counts at once, for its own day only", () => {
  const just = { business_date: "2026-11-29", closed_at: "2026-11-29T16:00:00.000Z" };
  assert.equal(dayClosedAt("2026-11-29", just, openReport), just.closed_at);
  assert.equal(dayClosedAt("2026-11-30", just, openReport), null);
});

test("the close is offered only once the shown day's own report has loaded and says it is open", () => {
  assert.equal(dayCloseState("2026-11-29", null, openReport), "open");
  assert.equal(dayCloseState("2026-11-28", null, closedReport), "closed");
  // First load, and the previous day's report kept on screen while this one loads: not yet known.
  assert.equal(dayCloseState("2026-11-29", null, { data: undefined, isPlaceholderData: false }), "loading");
  assert.equal(dayCloseState("2026-11-29", null, { ...openReport, isPlaceholderData: true }), "loading");
  assert.equal(dayCloseState("2026-11-29", { business_date: "2026-11-29", closed_at: "2026-11-29T16:00:00.000Z" }, { data: undefined, isPlaceholderData: false }), "closed");
});
