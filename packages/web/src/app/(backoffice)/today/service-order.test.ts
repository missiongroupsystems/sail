import assert from "node:assert/strict";
import { test } from "node:test";
import type { FloorTable } from "@/components/backoffice/register";
import { orderServiceTables } from "./service-order";

const OPENED = "2026-12-03T11:01:00.000Z";
function table(id: string, name: string, status: string, order: { opened_at?: string; elapsed_seconds?: number; pending_rounds?: number } | null = {}, requests_waiting = 0): FloorTable {
  return {
    id, area_id: "a", name, seats: 4, shape: "square", x: 0, y: 0, w: 1, h: 1, status, requests_waiting,
    order: order ? { id: `o-${id}`, order_no: "1", status: "open", pax: 2, opened_at: order.opened_at ?? OPENED, elapsed_seconds: order.elapsed_seconds ?? 3540, total: 0, version: 1, pending_rounds: order.pending_rounds ?? 0 } : null,
  };
}
const names = (ts: FloorTable[]) => ts.map((t) => t.name);

test("two tables open equally long come out in one order, by name, whatever order they arrive in", () => {
  const one = table("id-b", "Table 1", "seated");
  const three = table("id-a", "Table 3", "sent");
  assert.deepEqual(names(orderServiceTables([three, one])), ["Table 1", "Table 3"]);
  assert.deepEqual(names(orderServiceTables([one, three])), ["Table 1", "Table 3"]);
});

test("names compare as a person reads them: Table 2 before Table 10", () => {
  const ten = table("id-1", "Table 10", "seated");
  const two = table("id-2", "Table 2", "seated");
  assert.deepEqual(names(orderServiceTables([ten, two])), ["Table 2", "Table 10"]);
});

test("the longest open table leads even when both read the same whole seconds, so the order does not depend on when the page asked", () => {
  // Table 3 opened 400 ms before Table 1; truncated to whole seconds both can read 3540 s, or 3541 and 3540, depending on the moment.
  const one = table("id-1", "Table 1", "seated", { opened_at: "2026-12-03T11:01:00.600Z", elapsed_seconds: 3540 });
  const three = table("id-3", "Table 3", "sent", { opened_at: "2026-12-03T11:01:00.200Z", elapsed_seconds: 3540 });
  assert.deepEqual(names(orderServiceTables([one, three])), ["Table 3", "Table 1"]);
  assert.deepEqual(names(orderServiceTables([three, one])), ["Table 3", "Table 1"]);
});

test("tables with the same name fall back to their id", () => {
  const x = table("id-2", "Patio", "seated");
  const y = table("id-1", "Patio", "seated");
  assert.deepEqual(orderServiceTables([x, y]).map((t) => t.id), ["id-1", "id-2"]);
  assert.deepEqual(orderServiceTables([y, x]).map((t) => t.id), ["id-1", "id-2"]);
});

test("requests, then QR rounds, then time open still lead the order", () => {
  const quiet = table("id-1", "Table 1", "seated", { opened_at: "2026-12-03T10:00:00.000Z" });
  const newer = table("id-2", "Table 2", "seated", { opened_at: "2026-12-03T11:00:00.000Z" });
  const round = table("id-3", "Table 3", "seated", { pending_rounds: 1 });
  const asking = table("id-4", "Table 4", "seated", {}, 2);
  assert.deepEqual(names(orderServiceTables([newer, quiet, round, asking])), ["Table 4", "Table 3", "Table 1", "Table 2"]);
});
