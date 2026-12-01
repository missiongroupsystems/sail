import { setConsumerLimitsForTests } from "../../../src/consumers/delivery.js";
import { startServer } from "../../../src/public.js";

/**
 * The consumers role, as a downstream start file would run it (`SAIL_ROLE=consumers`): with the fake module, or with no
 * module at all when `FAKE_CONSUMER_MODE` is "none". It says on stdout when it has started, a moment later whether it is
 * still running, and if it ever ends because nothing keeps it running (rather than by a signal or `process.exit`).
 * `FAKE_CONSUMER_LIMITS` (JSON) shortens the delivery limits, as `setConsumerLimitsForTests` does in the test process.
 */
if (process.env.FAKE_CONSUMER_LIMITS) setConsumerLimitsForTests(JSON.parse(process.env.FAKE_CONSUMER_LIMITS) as Record<string, number>);
process.on("beforeExit", () => process.stdout.write("EXITED BY ITSELF\n"));
await startServer({ modules: process.env.FAKE_CONSUMER_MODE === "none" ? [] : [() => import("./module.js")] });
process.stdout.write("STARTED\n");
// A timer that does not itself keep the process running: it fires only if something else does.
setTimeout(() => process.stdout.write("STILL RUNNING\n"), 200).unref();
