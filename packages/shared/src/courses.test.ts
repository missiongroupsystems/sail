import { describe, expect, it } from "vitest";
import { courseState } from "./courses.js";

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
