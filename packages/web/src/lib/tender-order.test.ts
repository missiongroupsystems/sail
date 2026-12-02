import assert from "node:assert/strict";
import { test } from "node:test";
import { listTenderTypes } from "../pos/api/register";
import type { PosApi } from "../pos/api/client";
import { placeError, tenderPlaces } from "./tender-order";

type T = { id: string; name: string; sort: number; archived: boolean };
// Stored numbers as imports, the dev seed and archiving leave them: gaps (0, 10), repeats (11, 11) and an archived row.
// The register lists them by number, then name.
const stored: T[] = [
  { id: "cash", name: "Cash", sort: 0, archived: false },
  { id: "card", name: "Card", sort: 10, archived: false },
  { id: "old", name: "Old", sort: 11, archived: true },
  { id: "room", name: "Room", sort: 11, archived: false },
  { id: "voucher", name: "Voucher", sort: 11, archived: false },
];

test("the list numbers the live payment methods 1..n whatever the stored numbers, and an archived one has no place", () => {
  const places = tenderPlaces(stored);
  assert.deepEqual(stored.map((t) => places.get(t.id)), [1, 2, undefined, 3, 4]);
});

test("a place is from 1 to the number of places; 0, 00 and beyond are refused with the field's message", () => {
  assert.equal(placeError("", 4), null);
  assert.equal(placeError("1", 4), null);
  assert.equal(placeError("4", 4), null);
  assert.equal(placeError("0", 4), "From 1 to 4");
  assert.equal(placeError("00", 4), "From 1 to 4");
  assert.equal(placeError("5", 4), "From 1 to 4");
  assert.equal(placeError("x", 4), "A whole number");
});

test("the POS offers the methods in the same order the list numbers them", async () => {
  const api = { GET: async () => ({ data: { data: stored, next_cursor: null } }) } as unknown as PosApi;
  const pos = await listTenderTypes(api, "outlet");
  const places = tenderPlaces(stored);
  assert.deepEqual(pos.map((t) => t.id), ["cash", "card", "room", "voucher"]);
  assert.deepEqual(pos.map((t) => places.get(t.id)), [1, 2, 3, 4]);
});
