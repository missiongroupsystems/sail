import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductLogo } from "./ProductLogo";

test("a slot gives the logo its width and fits the name to it; without one the logo is as before", () => {
  const slotted = renderToStaticMarkup(<ProductLogo size="bar" className="pr-3" slot="w-34" />);
  assert.match(slotted, /^<span role="img" aria-label="Sail" title="Sail" class="[^"]* pr-3 w-34">/);
  assert.ok(slotted.includes('<span class="flex shrink-0"><svg'));
  assert.ok(slotted.includes("min-w-0 truncate"));

  const plain = renderToStaticMarkup(<ProductLogo size="bar" className="pr-3" />);
  assert.match(plain, /^<span role="img" aria-label="Sail" class="[^"]* pr-3">/);
  assert.ok(!plain.includes("w-34"));
  assert.ok(!plain.includes("title="));
  assert.ok(!plain.includes('<span class="flex shrink-0">'));
  assert.ok(!plain.includes("truncate"));
});
