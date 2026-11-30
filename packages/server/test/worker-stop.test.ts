import { describe, expect, it } from "vitest";
import { registerWorkerTask, runWorker } from "../src/worker/index.js";

/**
 * Stopping the worker waits for the tasks already running. Its callers close the database pool straight after the
 * stop, so a task still in flight would write to a closed connection: unhandled errors at random after a test file or
 * a real shutdown ended.
 */
describe("worker stop", () => {
  it("resolves only once a task in flight has finished, so the pool closes after it", async () => {
    const steps: string[] = [];
    let started!: () => void;
    const inFlight = new Promise<void>((ok) => (started = ok));
    registerWorkerTask({
      name: "test.slow",
      intervalMs: 60_000,
      run: async () => {
        started();
        await new Promise((ok) => setTimeout(ok, 300));
        steps.push("task wrote");
      },
    });
    const stop = await runWorker();
    await inFlight;
    await stop();
    steps.push("pool closed");
    expect(steps).toEqual(["task wrote", "pool closed"]);
  });

  it("gives up waiting after its bound, so a task that hangs cannot hold a shutdown for ever", async () => {
    let started!: () => void;
    const inFlight = new Promise<void>((ok) => (started = ok));
    registerWorkerTask({
      name: "test.hangs",
      intervalMs: 60_000,
      run: async () => {
        started();
        await new Promise(() => {});
      },
    });
    const stop = await runWorker();
    await inFlight;
    const t0 = Date.now();
    await stop({ timeoutMs: 200 });
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});
