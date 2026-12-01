import { registerEventConsumer } from "../../../src/public.js";

/**
 * Loaded by `child.ts` in a process of its own: `ext.fake` takes `order.fired` and says on stdout which event it is
 * handling. Then, by `FAKE_CONSUMER_MODE`: "hang" (the default) never finishes, so the test can kill the process in the
 * middle of a handler; "exit" ends the process from inside the handler, as a crash or `process.exit` would;
 * "exit-on" ends it only for the event whose id is `FAKE_CONSUMER_EXIT_EVENT` and handles every other one at once;
 * "fail" fails every event at once (a downstream outage), and says nothing on stdout.
 */
registerEventConsumer({
  name: "ext.fake",
  types: ["order.fired"],
  handle: async (event) => {
    if (process.env.FAKE_CONSUMER_MODE === "fail") throw new Error("downstream unavailable");
    process.stdout.write(`HANDLING ${event.id} ${event.attempt}\n`);
    if (process.env.FAKE_CONSUMER_MODE === "exit") process.exit(3);
    if (process.env.FAKE_CONSUMER_MODE === "exit-on") {
      if (event.id === process.env.FAKE_CONSUMER_EXIT_EVENT) process.exit(3);
      return;
    }
    await new Promise(() => {});
  },
});
