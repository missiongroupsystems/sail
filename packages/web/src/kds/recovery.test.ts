import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/api";
import { registerUnreachable, retryDelay } from "./recovery";

const answer = (status: number) => ApiError.from(status, { code: "x", message: "m" });

test("an outage is told apart from the register's refusal (T9-2)", () => {
  // No reply, a timeout, rate limiting and any 5xx: the register will answer again, so the screen keeps its pairing.
  for (const s of [0, 408, 429, 500, 502, 503, 504]) assert.equal(registerUnreachable(answer(s)), true, `status ${s}`);
  assert.equal(registerUnreachable(ApiError.timeout(15_000)), true);
  assert.equal(registerUnreachable(new TypeError("Failed to fetch")), true);
  // The register answered and refused: a 401 (the pairing is gone), a 403 or a 404 is not retried by itself.
  for (const s of [400, 401, 403, 404, 409]) assert.equal(registerUnreachable(answer(s)), false, `status ${s}`);
});

test("the screen tries again after 1 s, then backs off to every 30 s", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map(retryDelay), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
});
