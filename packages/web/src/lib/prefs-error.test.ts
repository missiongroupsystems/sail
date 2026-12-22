import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "./api";
import { prefsErrorResponse } from "./prefs-error";

test("the register refusing a scope is answered with its own error", async () => {
  const res = prefsErrorResponse(new ApiError({ code: "permission_denied", message: "Not your outlet", remedy: "Choose another." }, 403));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { code: "permission_denied", message: "Not your outlet", remedy: "Choose another." });
});

test("a register that cannot be reached, or anything else that goes wrong, is a clean 503, not an unhandled 500", async () => {
  const network = prefsErrorResponse(ApiError.network(new TypeError("fetch failed")));
  assert.equal(network.status, 503);
  assert.equal(((await network.json()) as { code: string }).code, "unavailable");
  const other = prefsErrorResponse(new TypeError("fetch failed"));
  assert.equal(other.status, 503);
  assert.deepEqual(await other.json(), { code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in", remedy: "Try again." });
});
