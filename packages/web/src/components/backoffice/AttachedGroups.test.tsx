import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachedGroups } from "./AttachedGroups";

const products = new Map([["p-oat", "Oat milk"], ["p-soy", "Soy milk"], ["p-whole", "Whole milk"]]);
const long = "Milk choices for the long coffee list served all day at the counter and on the terrace";
const groups = [
  { id: "g1", name: "Milk", options: [{ product_id: "p-oat", sort: 0 }, { product_id: "p-soy", sort: 1 }] },
  { id: "g2", name: " milk ", options: [{ product_id: "p-whole", sort: 0 }] },
  { id: "g3", name: long, options: [{ product_id: "p-oat", sort: 0 }] },
];
const render = (ids: string[]) => renderToStaticMarkup(<AttachedGroups ids={ids} groups={groups} productName={(id) => products.get(id)} disabled={false} onChange={() => {}} />);
const rows = (html: string) => html.match(/<li[^>]*>.*?<\/li>/g) ?? [];

test("two attached groups with one name each carry the options that tell them apart; a unique name carries none", () => {
  const [a, b, c] = rows(render(["g1", "g2", "g3"]));
  assert.ok(a?.includes(">2 options: Oat milk, Soy milk<"), a);
  assert.ok(b?.includes(">1 option: Whole milk<"), b);
  assert.ok(c && !c.includes("option"), c);
});

test("a long group name truncates, the caption gives way first, and the row's buttons keep their place", () => {
  const [row] = rows(render(["g1"]));
  const name = row!.match(/<span class="([^"]*)" title="Milk">Milk<\/span>/)?.[1];
  assert.ok(name, row);
  assert.match(name, /\btruncate\b/);
  assert.match(name, /\bmin-w-0\b/);
  assert.doesNotMatch(name, /\bshrink-0\b/, "a name that never shrinks pushes the caption and buttons out of the row");
  const caption = row!.match(/<span class="([^"]*)"[^>]*>2 options/)?.[1];
  assert.ok(caption, row);
  assert.match(caption, /\btruncate\b/);
  assert.match(caption, /\bshrink-\[\d+\]/, "the caption shrinks before the name");
  assert.match(caption, /\bmin-w-\[7rem\]/, "but keeps enough of itself to tell two groups of one name apart");
  for (const label of ["Move up", "Move down", "Remove Milk"]) assert.ok(row!.includes(`aria-label="${label}"`), label);
  // The long name is kept whole in a title, so a clipped name can still be read.
  assert.ok(rows(render(["g3"]))[0]!.includes(`title="${long}"`));
});
