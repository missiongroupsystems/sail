import { mount, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { courseState, type OrderCourse } from "@sail/shared";
import type { OrderSnapshot } from "../api/types";
import { useSessionStore } from "../state/session";
import { useLateCourses } from "./queries";

/**
 * Late is judged only on an order with a sent course: an order screen with courses off, or with courses on and nothing
 * sent, reads neither the floor (the register's clock) nor the merchant (the late minutes), so it costs what it cost
 * before courses existed.
 */

const course = (course_no: number, counts: Partial<OrderCourse["counts"]>): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  return { course_no, name: `Course ${course_no}`, state: courseState(c)!, fired_at: c.sent ? "2026-11-30T11:00:00.000Z" : null, ready_at: null, counts: c };
};
const order = (courses: OrderCourse[] | undefined, order_type = "dine_in") => ({ id: "order-1", order_type, status: "open", round_count: 1, lines: [], courses }) as unknown as OrderSnapshot;

let paths: string[] = [];
beforeEach(() => {
  paths = [];
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Mia", role: "manager" } } as never);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    paths.push(new URL(req.url).pathname);
    const path = new URL(req.url).pathname;
    const body = path.endsWith("/floor") ? { data: { as_of: new Date().toISOString(), areas: [], tables: [] } } : path.endsWith("/merchant") ? { data: { settings: { kitchen_late_minutes: 15 } } } : { data: [], next_cursor: null };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

function Probe({ snap }: { snap: OrderSnapshot }) {
  useLateCourses("outlet-1", "order-1", snap);
  return null;
}
async function reads(snap: OrderSnapshot) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <Probe snap={snap} />
    </QueryClientProvider>,
  );
  await settle(30);
  return { floor: paths.some((p) => p.endsWith("/floor")), merchant: paths.some((p) => p.endsWith("/merchant")) };
}

test("courses off: no floor read and no merchant read", async () => {
  assert.deepEqual(await reads(order(undefined)), { floor: false, merchant: false });
});

test("courses on with nothing sent: no floor read and no merchant read", async () => {
  assert.deepEqual(await reads(order([course(1, { pending: 1 }), course(2, { held: 1 })])), { floor: false, merchant: false });
});

test("a sent course is judged on the register's clock and the late minutes: both are read", async () => {
  assert.deepEqual(await reads(order([course(1, { sent: 1 })])), { floor: true, merchant: true });
});
