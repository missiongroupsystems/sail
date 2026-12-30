import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onOutcomeUnknown } from "@/lib/api";
import { createPosApi } from "./client";
import { showOnCustomerDisplay } from "./register";

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

test("a customer display the register did not answer for is asked once, and the POS does not read everything again", async () => {
  let asked = 0;
  globalThis.fetch = async () => {
    asked++;
    throw new TypeError("Failed to fetch");
  };
  let readAgain = 0;
  const off = onOutcomeUnknown(() => readAgain++);
  const api = createPosApi({ baseUrl: "http://register.test", getToken: () => "t" });
  await assert.rejects(showOnCustomerDisplay(api, { order_id: "a", check_id: null, tender_type_id: null }, false), { code: "unavailable" });
  off();
  assert.deepEqual({ asked, readAgain }, { asked: 1, readAgain: 0 });
});
