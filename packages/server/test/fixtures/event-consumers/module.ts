import { registerEventConsumer } from "../../../src/public.js";

/**
 * Loaded by `child.ts` in a process of its own: `ext.fake` takes `order.fired`, says on stdout which event it is
 * handling, and then never finishes, so the test can kill the process in the middle of a handler.
 */
registerEventConsumer({
  name: "ext.fake",
  types: ["order.fired"],
  handle: async (event) => {
    process.stdout.write(`HANDLING ${event.id} ${event.attempt}\n`);
    await new Promise(() => {});
  },
});
