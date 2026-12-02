import assert from "node:assert/strict";
import { test } from "node:test";
import { GET } from "../app/brand-icon.svg/route";
import { INITIAL_ICON_PATH, PRODUCT_ICON, PRODUCT_NAME } from "./brand";

// Run with test/tsconfig.extension-initial.json, which maps @sail/extensions to test/extension-initial: a brand with no
// icon of its own.

test("a brand without an icon of its own gets its initial, never the sail", async () => {
  assert.equal(PRODUCT_NAME, "Quay");
  assert.equal(PRODUCT_ICON, INITIAL_ICON_PATH);
  const svg = await GET().text();
  assert.match(svg, />Q<\/text><\/svg>$/);
  assert.doesNotMatch(svg, /M118 392/);
});
