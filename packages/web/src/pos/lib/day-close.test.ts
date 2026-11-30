import assert from "node:assert/strict";
import { test } from "node:test";
import { dayPanelClosed } from "./day-close";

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
