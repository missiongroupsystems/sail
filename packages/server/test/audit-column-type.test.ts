import { describe, expect, it } from "vitest";
import { auditLog } from "../src/db/schema/index.js";

/**
 * The audit log's action column carries the shared AuditAction type, so a direct insert (sign-in, pairing) with an
 * action outside the list fails the type check. The checks are the type check's: the test only needs to compile.
 */
type Insert = typeof auditLog.$inferInsert;
const base = { merchantId: "m", actorType: "staff", actorId: "s", targetKind: "staff" } as const;

describe("audit log action column", () => {
  it("takes only the shared actions", () => {
    const ok: Insert = { ...base, action: "stations.pair" };
    // @ts-expect-error an action the shared list does not name
    const wrong: Insert = { ...base, action: "stations.paired" };
    expect([ok.action, wrong.action]).toEqual(["stations.pair", "stations.paired"]);
  });
});
