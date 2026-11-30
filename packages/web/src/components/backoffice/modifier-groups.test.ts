import assert from "node:assert/strict";
import { test } from "node:test";
import { groupDetail, sharedNames } from "./modifier-groups";

const names: Record<string, string> = { p1: "Oat milk", p2: "Soy milk", p3: "Almond milk", p4: "Rice milk" };
const nameOf = (id: string) => names[id];
const group = (id: string, name: string, ids: string[], archived = false) => ({ id, name, archived, options: ids.map((product_id, sort) => ({ product_id, sort })) });

test("one option reads '1 option', never '1 options'", () => {
  assert.equal(groupDetail(group("g", "Milk", ["p1"]), () => undefined), "1 option");
  assert.equal(groupDetail(group("g", "Milk", []), nameOf), "0 options");
  assert.equal(groupDetail(group("g", "Milk", ["p1", "p2"]), () => undefined), "2 options");
});

test("the detail names the first options in their order, so groups with one name differ", () => {
  const a = group("a", "Milk", ["p1", "p2"]);
  const b = group("b", "Milk", ["p3", "p4"]);
  assert.equal(groupDetail(a, nameOf), "2 options: Oat milk, Soy milk");
  assert.notEqual(groupDetail(a, nameOf), groupDetail(b, nameOf));
  const reordered = { ...a, options: [{ product_id: "p1", sort: 2 }, { product_id: "p2", sort: 1 }] };
  assert.equal(groupDetail(reordered, nameOf), "2 options: Soy milk, Oat milk");
  assert.equal(groupDetail(group("c", "Milk", ["p1", "p2", "p3", "p4"]), nameOf), "4 options: Oat milk, Soy milk, Almond milk, …");
});

test("only live groups that share a name are marked", () => {
  const ids = sharedNames([group("a", "Milk", []), group("b", " milk ", []), group("c", "Size", []), group("d", "Size", [], true)]);
  assert.deepEqual([...ids].sort(), ["a", "b"]);
});
