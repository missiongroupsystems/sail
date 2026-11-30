import assert from "node:assert/strict";
import { test } from "node:test";
import { courseState, type OrderCourse } from "@sail/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { CourseHeader } from "./CourseHeader";

const course = (counts: Partial<OrderCourse["counts"]>, name = "Starters"): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  const state = courseState(c)!;
  return { course_no: 1, name, state, fired_at: state === "unsent" || state === "held" ? null : "2026-11-30T19:00:00.000Z", ready_at: state === "ready" ? "2026-11-30T19:10:00.000Z" : null, counts: c };
};
const render = (c: OrderCourse, opts: { late?: boolean; closed?: boolean; offline?: boolean } = {}) => renderToStaticMarkup(<CourseHeader course={c} late={opts.late ?? false} closed={opts.closed ?? false} offline={opts.offline ?? false} onSend={() => {}} onHold={() => {}} onRelease={() => {}} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("a course with something to send: its name, Not sent, Send on the right and the quiet menu", () => {
  const html = render(course({ pending: 2 }));
  assert.equal(text(html), "Starters Not sent Send");
  assert.match(html, /aria-label="Send Starters"/);
  assert.match(html, /aria-label="More for Starters"/);
});

test("a held course: Held, Send, and the menu (Release)", () => {
  const html = render(course({ held: 2 }, "Mains"));
  assert.equal(text(html), "Mains Held Send");
  assert.match(html, /aria-label="More for Mains"/);
});

test("a sent course has no Send and no menu; Late replaces Sent when late; Ready", () => {
  assert.equal(text(render(course({ sent: 2 }))), "Starters Sent");
  assert.doesNotMatch(render(course({ sent: 2 })), /<button/);
  assert.equal(text(render(course({ sent: 2 }), { late: true })), "Starters Late");
  assert.match(render(course({ sent: 2 }), { late: true }), /text-status-alert/);
  assert.equal(text(render(course({ ready: 2 }))), "Starters Ready");
});

test("a sent course with a held remainder says how many are held and offers Send for them", () => {
  assert.equal(text(render(course({ sent: 1, held: 2 }))), "Starters Sent 2 held Send");
  assert.equal(text(render(course({ ready: 1, held: 1 }))), "Starters Ready 1 held Send");
});

test("a closed order's course shows its state and nothing to press; offline, its buttons are off", () => {
  assert.doesNotMatch(render(course({ pending: 1 }), { closed: true }), /<button/);
  const off = render(course({ pending: 1 }), { offline: true });
  assert.equal((off.match(/<button[^>]*disabled=""/g) ?? []).length, 2);
});

test("a long course name is cut with an ellipsis, never wrapped, and keeps its full name as a title", () => {
  const long = "Desserts and the chef's cheese board to share";
  const html = render(course({ pending: 1 }, long));
  assert.match(html, /class="[^"]*\btruncate\b[^"]*" title="Desserts and the chef&#x27;s cheese board to share"/);
});
