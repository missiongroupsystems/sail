import assert from "node:assert/strict";
import { test } from "node:test";
import { dayPanelClosed, dayPanelDay, dayToClose } from "./day-close";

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

test("just after the cutoff the panel offers last night; once closed it shows the night closed until the new day is traded", () => {
  const closedAt = "2026-12-12T20:10:00.000Z";
  // 04:10: the floor is on the new day, the register still has last night to close.
  const night = { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-12", prior_day_closed: null };
  assert.equal(dayToClose(night), "2026-12-12");
  assert.equal(dayPanelClosed(null, night), null);
  assert.equal(dayPanelDay(null, night), "2026-12-12");
  // Closed from this panel: shown closed until the floor is read again...
  assert.deepEqual(dayPanelClosed({ at: closedAt, day: "2026-12-12" }, night), { at: closedAt, day: "2026-12-12" });
  // ...which, while the new day has no trading, names the night's close: still closed, the empty day not offered (a
  // reload or another iPad shows the same).
  const empty = { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-13", prior_day_closed: { business_date: "2026-12-12", closed_at: closedAt } };
  for (const just of [{ at: closedAt, day: "2026-12-12" }, null]) {
    assert.deepEqual(dayPanelClosed(just, empty), { at: closedAt, day: "2026-12-12" });
    assert.equal(dayPanelDay(just, empty), "2026-12-12");
  }
  // Once the new day is traded, it is offered as before.
  const traded = { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-13", prior_day_closed: null };
  assert.equal(dayPanelClosed({ at: closedAt, day: "2026-12-12" }, traded), null);
  assert.equal(dayPanelDay(null, traded), "2026-12-13");
  // The night not closed and the new day empty (nothing closed to show): the clock's day is offered, as before.
  assert.equal(dayPanelClosed(null, { business_date: "2026-12-13", day_closed: null, day_to_close: "2026-12-13", prior_day_closed: null }), null);
  // The clock's day closed early, but an earlier day is still open: that one is offered, not "closed".
  const early = { business_date: "2026-12-14", day_closed: { business_date: "2026-12-13", closed_at: closedAt }, day_to_close: "2026-12-12", prior_day_closed: null };
  assert.equal(dayPanelClosed(null, early), null);
  assert.equal(dayPanelDay(null, early), "2026-12-12");
  // The clock's day closed early and nothing earlier is open: that day shows closed and its figures are named.
  const earlyOnly = { business_date: "2026-12-14", day_closed: { business_date: "2026-12-13", closed_at: closedAt }, day_to_close: "2026-12-13", prior_day_closed: null };
  assert.equal(dayPanelDay(null, earlyOnly), "2026-12-13");
  // An older register without day_to_close: the floor's business day, as before.
  assert.equal(dayToClose({ business_date: "2026-12-13" }), "2026-12-13");
  assert.equal(dayToClose(undefined), null);
  assert.equal(dayPanelDay(null, undefined), null);
});

test("with prior_day_closed and day_closed both set, the clock's day closed early is the one shown", () => {
  // Fails if prior_day_closed were read first: the panel would name the night before, not the day closed early.
  const night = { business_date: "2026-12-12", closed_at: "2026-12-12T20:10:00.000Z" };
  const early = { business_date: "2026-12-13", closed_at: "2026-12-13T14:00:00.000Z" };
  const floor = { business_date: "2026-12-14", day_to_close: "2026-12-13", day_closed: early, prior_day_closed: night };
  assert.deepEqual(dayPanelClosed(null, floor), { at: early.closed_at, day: "2026-12-13" });
  assert.equal(dayPanelDay(null, floor), "2026-12-13");
});
