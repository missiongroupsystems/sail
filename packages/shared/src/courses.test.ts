import { describe, expect, it } from "vitest";
import { courseHasUnsent, courseState, nextCourseNo, OrderCourseSchema } from "./courses.js";

const c = (pending: number, held: number, sent: number, ready: number) => courseState({ pending, held, sent, ready });

describe("courseState", () => {
  it("is unsent while anything is to send, whatever else has happened", () => {
    expect([c(1, 0, 0, 0), c(1, 2, 0, 0), c(1, 0, 3, 0), c(1, 1, 1, 1)]).toEqual(["unsent", "unsent", "unsent", "unsent"]);
  });
  it("is held when only held lines are left and nothing is sent", () => {
    expect(c(0, 2, 0, 0)).toBe("held");
  });
  it("is sent while a sent line is not ready, and ready once all are, a held remainder beside either", () => {
    expect([c(0, 0, 1, 0), c(0, 0, 1, 1), c(0, 1, 1, 0)]).toEqual(["sent", "sent", "sent"]);
    expect([c(0, 0, 0, 1), c(0, 2, 0, 1)]).toEqual(["ready", "ready"]);
  });
  it("is none for a course with no counted line", () => {
    expect(c(0, 0, 0, 0)).toBeNull();
  });
});

const counts = (pending: number, held: number, sent = 0, ready = 0) => ({ pending, held, sent, ready });

describe("courseHasUnsent", () => {
  it("is true while a line is pending or held, so a Send for the course is shown", () => {
    expect([courseHasUnsent({ counts: counts(1, 0) }), courseHasUnsent({ counts: counts(0, 1, 2) })]).toEqual([true, true]);
  });
  it("is false once nothing is pending or held, whatever was sent", () => {
    expect([courseHasUnsent({ counts: counts(0, 0, 1) }), courseHasUnsent({ counts: counts(0, 0, 0, 3) })]).toEqual([false, false]);
  });
});

describe("nextCourseNo", () => {
  it("is the lowest course with a pending line, in any order of the list", () => {
    expect(nextCourseNo([{ course_no: 3, counts: counts(1, 0) }, { course_no: 2, counts: counts(2, 0) }])).toBe(2);
  });
  it("skips a course with only held lines, and a sent course with a held remainder", () => {
    expect(nextCourseNo([{ course_no: 1, counts: counts(0, 1, 1) }, { course_no: 2, counts: counts(0, 3) }, { course_no: 3, counts: counts(1, 0) }])).toBe(3);
  });
  it("is null when no course has a pending line", () => {
    expect(nextCourseNo([{ course_no: 1, counts: counts(0, 2) }])).toBeNull();
    expect(nextCourseNo([])).toBeNull();
  });
});

describe("OrderCourseSchema", () => {
  const ok = { course_no: 2, name: "Mains", state: "held", fired_at: null, counts: counts(0, 1) };
  it("takes an entry the register returns", () => {
    expect(OrderCourseSchema.safeParse(ok).success).toBe(true);
  });
  it("refuses an unknown field, a state that does not match the counts, and a number beyond the list's limit", () => {
    expect(OrderCourseSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(OrderCourseSchema.safeParse({ ...ok, state: "sent" }).success).toBe(false);
    expect(OrderCourseSchema.safeParse({ ...ok, course_no: 7 }).success).toBe(false);
  });
});
