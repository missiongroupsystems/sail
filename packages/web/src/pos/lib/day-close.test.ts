import assert from "node:assert/strict";
import { test } from "node:test";
import { dayPanelClosed, dayToClose } from "./day-close";

test("the day panel reads a closed day from the register, not only from the close it made itself (review U6)", () => {
  const closedAt = "2026-11-29T22:05:00.000Z";
  // Opened after the close (a reload, another iPad): the floor already reads the next day and names the closed one.
  assert.deepEqual(dayPanelClosed(null, { business_date: "2026-11-30", day_closed: { business_date: "2026-11-29", closed_at: closedAt } }), { at: closedAt, day: "2026-11-29" });
  // This panel just closed it and the floor has moved on: still closed, by the register's word.
  assert.deepEqual(dayPanelClosed({ at: closedAt, day: "2026-11-29" }, { business_date: "2026-11-30", day_closed: { business_date: "2026-11-29", closed_at: closedAt } }), { at: closedAt, day: "2026-11-29" });
  // Just closed, floor not read again yet.
  assert.deepEqual(dayPanelClosed({ at: closedAt, day: "2026-11-29" }, { business_date: "2026-11-29", day_closed: null }), { at: closedAt, day: "2026-11-29" });
  // Past the cutoff the new day has started and may be closed in turn.
  assert.equal(dayPanelClosed({ at: closedAt, day: "2026-11-29" }, { business_date: "2026-11-30", day_closed: null }), null);
  assert.equal(dayPanelClosed(null, undefined), null);
});

test("just after the cutoff the panel offers last night, until it is closed (the POS day close after the cutoff)", () => {
  const closedAt = "2026-12-12T20:10:00.000Z";
  // 04:10: the floor is on the new day, the register still has last night to close.
  const night = { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-12" };
  assert.equal(dayToClose(night), "2026-12-12");
  assert.equal(dayPanelClosed(null, night), null);
  // Closed from this panel: shown closed until the floor is read again...
  assert.deepEqual(dayPanelClosed({ at: closedAt, day: "2026-12-12" }, night), { at: closedAt, day: "2026-12-12" });
  // ...which then offers the new day.
  const after = { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-13" };
  assert.equal(dayToClose(after), "2026-12-13");
  assert.equal(dayPanelClosed({ at: closedAt, day: "2026-12-12" }, after), null);
  // The clock's day closed early, but an earlier day is still open: that one is offered, not "closed".
  assert.equal(dayPanelClosed(null, { business_date: "2026-12-14", day_closed: { business_date: "2026-12-13", closed_at: closedAt }, day_to_close: "2026-12-12" }), null);
  // An older register without day_to_close: the floor's business day, as before.
  assert.equal(dayToClose({ business_date: "2026-12-13" }), "2026-12-13");
  assert.equal(dayToClose(undefined), null);
});
