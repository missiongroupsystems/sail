import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { consumerRecords, type ConsumerRecords } from "../src/public.js";

/**
 * A downstream layer reads order records the way a consumer's `ctx.records` does, through `@sail/server` (src/public.ts)
 * rather than the internal module's path. These need no database: they stop before any read.
 */
describe("consumerRecords from the public entry", () => {
  it("is exported, and gives the ConsumerRecords reader", async () => {
    expect(typeof consumerRecords).toBe("function");
    const records: ConsumerRecords = consumerRecords(randomUUID(), new AbortController().signal);
    // An id that is not a UUID is no order at all, without a query.
    await expect(records.order("not-an-id")).resolves.toBeNull();
  });

  it("refuses a read once its signal is aborted, with the signal's reason", async () => {
    const ctl = new AbortController();
    const records = consumerRecords(randomUUID(), ctl.signal);
    const reason = new Error("handler timed out");
    ctl.abort(reason);
    await expect(records.order(randomUUID())).rejects.toBe(reason);
  });
});
