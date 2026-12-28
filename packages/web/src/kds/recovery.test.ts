import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, toApiError } from "@/lib/api";
import { registerUnreachable, retryDelay, unpairedBy } from "./recovery";

const answer = (status: number) => ApiError.from(status, { code: "x", message: "m" });

test("an outage is told apart from the register's refusal (T9-2)", () => {
  // No reply, a timeout, rate limiting and any 5xx: the register will answer again, so the screen keeps its pairing.
  for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(registerUnreachable(answer(s)), true, `status ${s}`);
  assert.equal(registerUnreachable(ApiError.network(new TypeError("Failed to fetch"))), true, "no network reply");
  assert.equal(registerUnreachable(ApiError.timeout(15_000)), true, "a timeout");
  assert.equal(registerUnreachable(ApiError.noAnswer()), true, "no answer");
  // The register answered and refused: a 401 (the pairing is gone), a 403 or a 404 is not retried by itself.
  for (const s of [400, 401, 403, 404, 409]) assert.equal(registerUnreachable(answer(s)), false, `status ${s}`);
});

test("an error on the screen itself, or an ended session, is not an outage: it is shown, with re-pairing (review of #32)", () => {
  // Thrown while reading the answer (a parse error, a code error), raw or narrowed by the client.
  assert.equal(registerUnreachable(new SyntaxError("Unexpected token < in JSON")), false, "a raw parse error");
  assert.equal(registerUnreachable(new TypeError("Cannot read properties of undefined")), false, "a raw code error");
  assert.equal(registerUnreachable(toApiError(new TypeError("Cannot read properties of undefined"))), false, "a narrowed code error");
  assert.equal(registerUnreachable("odd"), false, "something that is not an error");
  assert.equal(registerUnreachable(ApiError.sessionEnded()), false, "the session has ended");
  assert.equal(registerUnreachable(new ApiError({ code: "validation", message: "m" }, 0)), false, "another status-0 error");
});

test("the screen tries again after 1 s, then backs off to every 30 s", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map(retryDelay), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
});

test("only a 401 says the pairing is gone; any other refusal or a screen error does not", () => {
  assert.equal(unpairedBy(answer(401)), true);
  for (const s of [400, 403, 404, 409, 500, 503]) assert.equal(unpairedBy(answer(s)), false, `status ${s}`);
  assert.equal(unpairedBy(new TypeError("x")), false, "a screen error");
  assert.equal(unpairedBy(ApiError.network(new TypeError("Failed to fetch"))), false, "no reply");
});
