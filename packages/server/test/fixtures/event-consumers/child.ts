import { startServer } from "../../../src/public.js";

/** The consumers role with the fake module, as a downstream start file would run it (`SAIL_ROLE=consumers`). */
await startServer({ modules: [() => import("./module.js")] });
process.stdout.write("STARTED\n");
