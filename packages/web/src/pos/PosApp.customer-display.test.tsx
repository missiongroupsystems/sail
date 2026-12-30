import { mount } from "../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "./api/types";

const { act } = await import("react");
const { useStationStore } = await import("./state/station");
const { default: PosApp } = await import("./PosApp");

test("a POS opened on its lock screen says nothing to the register about a customer display", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: Request | string) => {
    asked.push(new URL(typeof input === "string" ? input : input.url).pathname);
    return new Response(JSON.stringify({ code: "not_found", message: "Not here" }), { status: 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  useStationStore.setState({ token: "station-token", station: { id: "s", outlet_id: "o", name: "Counter 1" } as Station });
  const { container } = await mount(<PosApp />);
  await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
  assert.match(container.textContent ?? "", /Counter 1/);
  assert.deepEqual(asked.filter((p) => p === "/v1/customer-screen"), []);
});
