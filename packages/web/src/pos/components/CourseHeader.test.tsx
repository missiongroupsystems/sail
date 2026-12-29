import { buttons, mount, press, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { courseState, type OrderCourse } from "@sail/shared";
import { CourseHeader } from "./CourseHeader";

const course = (counts: Partial<OrderCourse["counts"]>, name = "Starters", course_no = 1): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  const state = courseState(c)!;
  return { course_no, name, state, fired_at: state === "unsent" || state === "held" ? null : "2026-11-30T19:00:00.000Z", ready_at: state === "ready" ? "2026-11-30T19:10:00.000Z" : null, counts: c };
};
type Opts = { late?: boolean; closed?: boolean; offline?: boolean; courses?: OrderCourse[] };
async function render(c: OrderCourse, opts: Opts = {}) {
  const pressed: string[] = [];
  const view = await mount(<CourseHeader course={c} courses={opts.courses ?? [c]} late={opts.late ?? false} closed={opts.closed ?? false} offline={opts.offline ?? false} onSend={() => pressed.push("send")} onMenu={(k) => pressed.push(k)} />);
  const text = () => view.container.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { view, pressed, text: text() };
}
/** The ⋯ menu's items, opened as a person opens it. */
async function menuItems(root: HTMLElement, name: string) {
  const trigger = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === `More for ${name}`);
  if (!trigger) return null;
  await press(trigger);
  await settle(20);
  return [...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent?.trim());
}

test("a course with something to send: its name, the pill, Send and ⋯ on the right, no filled backgrounds", async () => {
  const { view, text } = await render(course({ pending: 2 }));
  assert.equal(text, "Starters Not sent Send");
  assert.deepEqual(buttons(view.container), ["Send Starters", "More for Starters"]);
  for (const b of view.container.querySelectorAll("button")) {
    assert.match(b.className, /\bbg-transparent\b/, "an unfilled button");
    assert.match(b.className, /\bmin-h-11\b/, "a 44pt hit area");
  }
  assert.match(view.container.querySelector("button")!.parentElement!.className, /\bgap-2\b/);
});

test("the ⋯ menu holds only what applies to each course", async () => {
  const starters = course({ pending: 1 }, "Starters", 1);
  const mains = course({ pending: 2 }, "Mains", 2);
  const desserts = course({ held: 1 }, "Desserts", 3);
  const all = [starters, mains, desserts];
  for (const [c, items] of [
    [starters, ["Send and hold the rest", "Hold for later"]],
    [mains, ["Hold for later"]],
  ] as const) {
    const { view } = await render(c, { courses: all });
    assert.deepEqual(await menuItems(view.container, c.name), items, c.name);
    await view.unmount();
  }
  // Held only: Send sends it, so there is no ⋯ (no Release).
  const r0 = await render(desserts, { courses: all });
  assert.deepEqual(buttons(r0.view.container), ["Send Desserts"]);
  assert.match(r0.text, /Desserts Held Send$/);
  await r0.view.unmount();
  // Pending and held: Hold.
  const both = course({ pending: 1, held: 1 }, "Mains", 2);
  const r = await render(both, { courses: [course({ sent: 1 }), both] });
  assert.deepEqual(await menuItems(r.view.container, "Mains"), ["Hold for later"]);
});

test("a menu item sends what it says", async () => {
  const starters = course({ pending: 1 }, "Starters", 1);
  const { view, pressed } = await render(starters, { courses: [starters, course({ pending: 1 }, "Mains", 2)] });
  await menuItems(view.container, "Starters");
  await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent === "Send and hold the rest")!);
  assert.deepEqual(pressed, ["hold-rest"]);
});

test("a sent or ready course has no Send and no ⋯; Late takes the pill's place, with Send kept on a partly sent course", async () => {
  let r = await render(course({ sent: 2 }));
  assert.equal(r.text, "Starters Sent");
  assert.deepEqual(buttons(r.view.container), []);
  await r.view.unmount();
  r = await render(course({ sent: 2 }), { late: true });
  assert.equal(r.text, "Starters Late");
  assert.match(r.view.container.innerHTML, /text-status-alert/);
  await r.view.unmount();
  r = await render(course({ ready: 2 }));
  assert.equal(r.text, "Starters Ready");
  await r.view.unmount();
  // A course with a new line not sent, whose first lines went out long ago: Late, and its Send.
  r = await render(course({ sent: 1, pending: 1 }), { late: true });
  assert.equal(r.text, "Starters Late Send");
  assert.equal(r.view.container.textContent?.includes("Not sent"), false);
});

test("a sent course with a held remainder says how many are held and offers Send alone", async () => {
  const r = await render(course({ sent: 1, held: 2 }));
  assert.equal(r.text, "Starters Sent 2 held Send");
  assert.deepEqual(buttons(r.view.container), ["Send Starters"]);
  await r.view.unmount();
  assert.equal((await render(course({ ready: 1, held: 1 }))).text, "Starters Ready 1 held Send");
});

test("a closed order's course shows its state and nothing to press; offline, its buttons are off", async () => {
  const closed = await render(course({ pending: 1 }), { closed: true });
  assert.deepEqual(buttons(closed.view.container), []);
  await closed.view.unmount();
  const off = await render(course({ pending: 1 }), { offline: true });
  assert.equal(off.view.container.querySelectorAll("button[disabled]").length, 2);
});

test("a long course name is never cut to an ellipsis or left to a hover title: it takes two lines", async () => {
  const long = "Mains from the charcoal grills";
  const { view } = await render(course({ pending: 1, held: 1 }, long));
  const name = [...view.container.querySelectorAll("span")].find((s) => s.textContent === long)!;
  assert.match(name.className, /\bline-clamp-2\b/);
  assert.doesNotMatch(name.className, /\btruncate\b/);
  assert.equal(view.container.querySelector("[title]"), null);
});

test("after 'Send and hold the rest' empties the course's ⋯ menu, the focus stays on the course's header, not the page", async () => {
  const starters = course({ pending: 1 }, "Starters", 1);
  const mains = course({ pending: 1 }, "Mains", 2);
  const picked: string[] = [];
  const header = (c: OrderCourse, all: OrderCourse[]) => <CourseHeader course={c} courses={all} late={false} closed={false} offline={false} onSend={() => {}} onMenu={(k) => picked.push(k)} />;
  const view = await mount(header(starters, [starters, mains]));
  await menuItems(view.container, "Starters");
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.trim() === "Send and hold the rest")!;
  await press(item);
  await settle(20);
  assert.deepEqual(picked, ["hold-rest"]);
  // The register answers: Starters sent, Mains held. Starters has nothing left to send, hold or release.
  const sent = course({ sent: 1 }, "Starters", 1);
  await view.rerender(header(sent, [sent, course({ held: 1 }, "Mains", 2)]));
  await settle(20);
  assert.deepEqual(buttons(view.container), [], "no Send and no ⋯ left on Starters");
  const focused = document.activeElement as HTMLElement | null;
  assert.ok(focused && focused !== document.body && view.container.contains(focused), `focus went to ${focused?.tagName} ${focused?.className}`);
  assert.match(focused!.textContent ?? "", /Starters/);
});
