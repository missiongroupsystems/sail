import { logger } from "../logger.js";

/**
 * The worker process (`--role=worker`): long jobs never run in request
 * transactions. Phase modules register tasks with an interval.
 */
export type WorkerTask = { name: string; intervalMs: number; run: () => Promise<void> };

const tasks: WorkerTask[] = [];
export function registerWorkerTask(task: WorkerTask) {
  tasks.push(task);
}

/** How long a stop waits for the tasks already running before it gives up on them. */
const STOP_WAIT_MS = 10_000;

/**
 * Starts every registered task. The returned stop ends the intervals and then waits for the tasks still running (up to
 * `timeoutMs`), so a caller that closes the database pool after it never has a task write to a closed connection.
 */
export async function runWorker(): Promise<(opts?: { timeoutMs?: number }) => Promise<void>> {
  const timers: NodeJS.Timeout[] = [];
  const running = new Map<string, Promise<void>>();
  let stopped = false;
  for (const task of tasks) {
    const tick = async () => {
      if (stopped || running.has(task.name)) return;
      const run = (async () => {
        try {
          await task.run();
        } catch (e) {
          logger.error({ err: e, task: task.name }, "worker task failed");
        }
      })();
      running.set(task.name, run);
      await run;
      running.delete(task.name);
    };
    void tick();
    timers.push(setInterval(() => void tick(), task.intervalMs));
  }
  logger.info({ tasks: tasks.map((t) => t.name) }, "worker started");
  return async ({ timeoutMs = STOP_WAIT_MS } = {}) => {
    stopped = true;
    for (const t of timers) clearInterval(t);
    let bound: NodeJS.Timeout | undefined;
    const gaveUp = await Promise.race([
      Promise.all(running.values()).then(() => false),
      new Promise<boolean>((ok) => (bound = setTimeout(() => ok(true), timeoutMs))),
    ]);
    clearTimeout(bound);
    if (gaveUp) logger.warn({ tasks: [...running.keys()], timeoutMs }, "worker stopped with tasks still running");
  };
}

/** For tests: run every registered task once. */
export async function runAllTasksOnce() {
  for (const t of tasks) await t.run();
}
export function workerTasks() {
  return tasks.map((t) => t.name);
}
