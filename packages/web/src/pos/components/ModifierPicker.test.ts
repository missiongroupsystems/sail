import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledMenu, CompiledProduct, SnapshotLine } from "../api/types";
import { selectionFromLine, toModifiers, unmetRequirement } from "./ModifierPicker";

// A box of four: four flavours in all, each up to three times.
const option = (id: string, name: string) => ({ product_id: id, name, price: 0, child_group_id: null, is_default: false, sort: 0 });
const menu = { modifier_groups: { g: { id: "g", name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [option("ondeh", "Ondeh ondeh"), option("pandan", "Pandan")] } } } as unknown as CompiledMenu;
const box = { id: "box", name: "Kueh box of four", modifier_groups: ["g"] } as unknown as CompiledProduct;

test("every unit of an option counts towards its group's choices, as the register counts them", () => {
  assert.equal(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }] }), "Choose 1 more: Flavours");
  assert.equal(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }, { id: "pandan", quantity: 1 }] }), null);
});

test("a line's counts survive editing it: read back from the line, sent with their quantities", () => {
  const line = { modifiers: [{ modifier_id: "g:ondeh", group_id: "g", product_id: "ondeh", name: "Ondeh ondeh", quantity: 3, price: 0 }, { modifier_id: "g:pandan", group_id: "g", product_id: "pandan", name: "Pandan", quantity: 1, price: 0 }] } as unknown as SnapshotLine;
  assert.deepEqual(
    toModifiers(menu, box, selectionFromLine(line)).map((m) => [m.product_id, m.quantity]),
    [["ondeh", 3], ["pandan", 1]],
  );
});

test("an option is sent at most its maximum, as on the guest's phone", () => {
  assert.deepEqual(
    toModifiers(menu, box, { g: [{ id: "ondeh", quantity: 5 }] }).map((m) => m.quantity),
    [3],
  );
});
