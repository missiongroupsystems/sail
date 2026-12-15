import { describe, expect, it } from "vitest";
import { layoutAccessViolation, type AccessPage, type AccessTile } from "./layout-access.js";

const t = (id: string, product: string, level = "everyone"): AccessTile => ({ id, kind: "product", product_id: product, access_level: level });
const folder = (id: string, tiles: AccessTile[], level = "everyone"): AccessTile => ({ id, kind: "folder", access_level: level, tiles });
const page = (...tiles: AccessTile[]): AccessPage[] => [{ tiles }];

// What a Manager (or a lower role with a Manager's approval) saves: [case, stored, submitted, accepted].
const cases: [string, AccessPage[], AccessPage[], boolean][] = [
  ["an unchanged save passes", page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("a", "laksa", "admin"), t("b", "kopi")), true],
  ["an existing id pointed at a restricted product at the default is refused", page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("b", "laksa")), false],
  ["a swap of products between two ids is refused", page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("a", "kopi", "admin"), t("b", "laksa")), false],
  ["removing every tile of a restricted product is refused", page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("b", "kopi")), false],
  ["adding it back at the default after that is refused", page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("a-new", "laksa"), t("b", "kopi")), false],
  ["a duplicate at a level the product already has passes", page(t("a", "laksa", "admin"), t("a2", "laksa"), t("b", "kopi")), page(t("a", "laksa", "admin"), t("a2", "laksa"), t("a3", "laksa"), t("b", "kopi")), true],
  ["a move into a folder keeps the level", page(t("a", "laksa", "manager"), folder("f", [t("b", "kopi")])), page(folder("f", [t("b", "kopi"), t("a", "laksa", "manager")])), true],
  ["a duplicate of a restricted tile to another section passes at the same level", page(t("a", "laksa", "admin")), [...page(t("a", "laksa", "admin")), ...page(t("x", "laksa", "admin"))], true],
  ["a duplicate of a restricted tile at the default is refused", page(t("a", "laksa", "admin")), [...page(t("a", "laksa", "admin")), ...page(t("x", "laksa"))], false],
  ["raising a level is refused", page(t("a", "laksa")), page(t("a", "laksa", "manager")), false],
  ["lowering a level is refused", page(t("a", "laksa", "manager"), t("a2", "laksa")), page(t("a", "laksa"), t("a2", "laksa")), false],
  ["a product new to the layout at the default passes", page(t("a", "laksa")), page(t("a", "laksa"), t("w", "wine")), true],
  ["a product new to the layout above the default is refused", page(t("a", "laksa")), page(t("a", "laksa"), t("w", "wine", "cashier")), false],
  ["a folder keeps its stored level; a new one takes the default", page(folder("f", [], "manager")), page(folder("f", [], "manager"), folder("g", [])), true],
  ["a folder's level cannot be changed", page(folder("f", [], "manager")), page(folder("f", [])), false],
  ["a new folder above the default is refused", page(), page(folder("g", [], "cashier")), false],
  ["a product at the default only can lose all its tiles", page(t("a", "laksa"), t("b", "kopi")), page(t("b", "kopi")), true],
  ["a new layout: everything at the default passes", [], page(t("a", "laksa"), folder("f", [t("b", "kopi")])), true],
  ["a new layout: a restricted tile is refused", [], page(t("a", "laksa", "admin")), false],
];

describe("layoutAccessViolation (below Admin)", () => {
  it.each(cases)("%s", (_, stored, next, ok) => {
    expect(layoutAccessViolation(stored, next) == null).toBe(ok);
  });
  it("names the tile, or the product that lost its last tile", () => {
    expect(layoutAccessViolation(page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("b", "laksa")))).toEqual({ tile_id: "b" });
    expect(layoutAccessViolation(page(t("a", "laksa", "admin"), t("b", "kopi")), page(t("b", "kopi")))).toEqual({ product_id: "laksa" });
  });
});
