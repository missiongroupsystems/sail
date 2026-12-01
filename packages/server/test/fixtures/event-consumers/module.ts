import { registerEventConsumer } from "../../../src/public.js";

/**
 * Loaded by `child.ts` in a process of its own: `ext.fake` takes `order.fired` and says on stdout which event it is
 * handling. Then, by `FAKE_CONSUMER_MODE`: "hang" (the default) never finishes, so the test can kill the process in the
 * middle of a handler; "exit" ends the process from inside the handler, as a crash or `process.exit` would.
 */
registerEventConsumer({
  name: "ext.fake",
  types: ["order.fired"],
  handle: async (event) => {
    process.stdout.write(`HANDLING ${event.id} ${event.attempt}\n`);
    if (process.env.FAKE_CONSUMER_MODE === "exit") process.exit(3);
    await new Promise(() => {});
  },
});
