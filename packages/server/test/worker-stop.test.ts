import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWorkerTask, runWorker, workerTasks } from "../src/worker/index.js";

/**
 * Stopping the worker waits for the tasks already running. Its callers close the database pool straight after the
 * stop, so a task still in flight would write to a closed connection: unhandled errors at random after a test file or
 * a real shutdown ended.
 */
describe("worker stop", () => {
  // The task list is the module's own: a task a test leaves in it would run in every later runWorker of this module.
  const unregister: (() => void)[] = [];
  const register = (task: Parameters<typeof registerWorkerTask>[0]) => unregister.push(registerWorkerTask(task));
  afterEach(() => {
    unregister.splice(0).forEach((u) => u());
    vi.useRealTimers();
  });

  it("resolves only once a task in flight has finished, so the pool closes after it", async () => {
    const steps: string[] = [];
    let started!: () => void;
    const inFlight = new Promise<void>((ok) => (started = ok));
    register({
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
    register({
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

  it("by default gives up after 8 s, inside docker stop's 10 s grace, so the pool still closes and the warning is logged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    let started!: () => void;
    const inFlight = new Promise<void>((ok) => (started = ok));
    register({
      name: "test.hangs-default",
      intervalMs: 60_000,
      run: async () => {
        started();
        await new Promise(() => {});
      },
    });
    const stop = await runWorker();
    await inFlight;
    let done = false;
    void stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(7_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("leaves no task of a test registered for a later test of this module", () => {
    expect(workerTasks().filter((n) => n.startsWith("test."))).toEqual([]);
  });
});
