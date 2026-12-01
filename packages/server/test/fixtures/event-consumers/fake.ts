import { registerEventConsumer, type ConsumerContext, type ConsumerEvent } from "../../../src/public.js";

/**
 * A fake extension consumer for the event-consumer tests. It records every call (the event and its context) and can be
 * told to fail a number of times, fail for one aggregate, hang until aborted, ignore the abort and settle only when the
 * test says, throw before it returns a promise, or wait at a gate (to hold a call while the test acts).
 */
export type FakeConsumer = {
  name: string;
  calls: { event: ConsumerEvent; ctx: ConsumerContext }[];
  running: number;
  maxRunning: number;
  failTimes: number;
  failAggregates: Set<string>;
  mode: "ok" | "hang" | "ignore-abort" | "throw-sync" | "reject-with";
  /** What a "reject-with" call rejects with: any value, not only an Error. */
  rejectWith: unknown;
  /** Calls wait for this before they do anything else. */
  gate: Promise<void> | null;
  /** Settles an "ignore-abort" call: resolve or reject. */
  settle: { resolve: () => void; reject: (e: Error) => void } | null;
  unregister: () => void;
};

export function fakeConsumer(name: string, types: string[]): FakeConsumer {
  const f: FakeConsumer = { name, calls: [], running: 0, maxRunning: 0, failTimes: 0, failAggregates: new Set(), mode: "ok", rejectWith: undefined, gate: null, settle: null, unregister: () => {} };
  f.unregister = registerEventConsumer({
    name,
    types,
    handle: (event, ctx) => {
      f.calls.push({ event, ctx });
      if (f.mode === "throw-sync") throw new Error("thrown before a promise");
      if (f.mode === "reject-with") return Promise.reject(f.rejectWith);
      return (async () => {
        f.running++;
        f.maxRunning = Math.max(f.maxRunning, f.running);
        try {
          if (f.gate) await f.gate;
          if (f.mode === "hang") await new Promise((_, no) => ctx.signal.addEventListener("abort", () => no(ctx.signal.reason as Error)));
          if (f.mode === "ignore-abort") await new Promise<void>((ok, no) => (f.settle = { resolve: ok, reject: no }));
          if (f.failTimes > 0) {
            f.failTimes--;
            throw new Error("told to fail");
          }
          if (f.failAggregates.has(event.aggregate.id)) throw new Error(`fails for ${event.aggregate.id}`);
        } finally {
          f.running--;
        }
      })();
    },
  });
  return f;
}

/** A gate the test opens later. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((ok) => (open = ok));
  return { promise, open };
}
