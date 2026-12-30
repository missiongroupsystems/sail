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

test("going back at once to the order just left is told to the register, not taken for a double click", async () => {
  const bodies: (string | null)[] = [];
  globalThis.fetch = async (input) => {
    bodies.push(((await (input as Request).json()) as { order_id: string | null }).order_id);
    return new Response(JSON.stringify({ data: { displays: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const page = globalThis as { window?: unknown };
  page.window = {}; // the double-click guard is for pages only
  try {
    const api = createPosApi({ baseUrl: "http://register.test", getToken: () => "t" });
    for (const order_id of ["a", null, "a"]) await showOnCustomerDisplay(api, { order_id, check_id: null, tender_type_id: null }, false);
  } finally {
    delete page.window;
  }
  assert.deepEqual(bodies, ["a", null, "a"]);
});
