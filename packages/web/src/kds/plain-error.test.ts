import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/api";
import { plainError } from "./plain-error";

const answer = (status: number, message: string, remedy?: string) => ApiError.from(status, { code: "x", message, remedy });

test("the register's own words about itself, or a ticket's id, never reach the cook", () => {
  const raw = [answer(503, "The register is busy and could not finish this in time"), answer(404, "kitchen ticket 3f0c was not found"), answer(403, "This station may not read tickets"), ApiError.from(503, ""), new TypeError("Cannot read properties of undefined")];
  for (const e of raw) for (const doing of ["read", "tap"] as const) assert.doesNotMatch(Object.values(plainError(e, doing)!).join(" "), /register|3f0c|station|status|undefined/);
});

test("a tap that may have gone through asks the cook to look first; a failed read says tickets may be missing", () => {
  assert.deepEqual(plainError(answer(503, "m"), "tap"), { message: "That may not have worked", remedy: "Check the ticket, then try again." });
  assert.deepEqual(plainError(answer(503, "m"), "read"), { message: "Tickets aren't loading", remedy: "New tickets may be missing." });
  assert.deepEqual(plainError(answer(404, "m"), "tap"), { message: "This ticket is no longer on the board" });
});

test("no reply and a refusal about the ticket keep their words; no error says nothing", () => {
  assert.equal(plainError(ApiError.network(new TypeError("Failed to fetch")), "tap")?.message, "Can't connect");
  assert.deepEqual(plainError(answer(409, "Only a ticket bumped today can be recalled.", "Send the items again from the POS."), "tap"), { message: "Only a ticket bumped today can be recalled.", remedy: "Send the items again from the POS." });
  assert.equal(plainError(null, "read"), null);
});
