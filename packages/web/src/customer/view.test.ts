import assert from "node:assert/strict";
import { test } from "node:test";
import type { CustomerScreen, ScreenLine, ScreenOrder } from "./api";
import { earlierItems, fitSize, follow, heldPaid, hiddenRows, itemCount, olderLines, PAID_HOLD_MS } from "./view";

const line = (id: string, over: Partial<ScreenLine> = {}): ScreenLine => ({ id, name: id, quantity: 1, share: null, modifiers: [], amount: 100, ...over });
const order = (lines: ScreenLine[], id = "o1"): ScreenOrder => ({ id, order_no: "P-0001", order_type: "takeaway", bill_label: null, item_count: lines.length, lines, subtotal: 0, adjustments: [], tax_mode: "exclusive", taxes: [], total: 0, due: 0 });
const names = (lines: ScreenLine[]) => lines.map((l) => l.id);

test("the item just keyed in is the large one, with the rest above it", () => {
  const one = follow(null, order([line("toast")]));
  assert.deepEqual([one.focus?.line.id, names(olderLines(one))], ["toast", []]);
  const two = follow(one, order([line("toast"), line("eggs")]));
  assert.deepEqual([two.focus?.line.id, names(olderLines(two))], ["eggs", ["toast"]]);
});

test("an earlier item whose quantity or choices change becomes the large one", () => {
  const before = follow(null, order([line("toast"), line("eggs")]));
  const more = follow(before, order([line("toast", { quantity: 2, amount: 200 }), line("eggs")]));
  assert.deepEqual([more.focus?.line.id, more.focus?.line.quantity, names(olderLines(more))], ["toast", 2, ["eggs"]]);
  const choice = follow(more, order([line("toast", { quantity: 2, amount: 200 }), line("eggs", { modifiers: [{ name: "Runny", price: 0 }] })]));
  assert.equal(choice.focus?.line.id, "eggs");
});

test("a removed item stays, struck through, until the next change", () => {
  const before = follow(null, order([line("toast"), line("eggs")]));
  const after = follow(before, order([line("toast")]));
  assert.deepEqual([after.focus?.line.id, after.focus?.removed, names(olderLines(after))], ["eggs", true, ["toast"]]);
  // Read again with nothing new: it is still there. The next item takes its place.
  assert.equal(follow(after, order([line("toast")])).focus?.line.id, "eggs");
  const next = follow(after, order([line("toast"), line("kopi")]));
  assert.deepEqual([next.focus?.line.id, next.focus?.removed], ["kopi", false]);
});

test("another order starts afresh: nothing of the last customer's shows as removed", () => {
  const before = follow(null, order([line("toast")]));
  const next = follow(before, order([line("kopi")], "o2"));
  assert.deepEqual([next.focus?.line.id, next.focus?.removed], ["kopi", false]);
});

test("the paid screen stays a while after the cashier moves on, and gives way to the next order", () => {
  const screen = (state: CustomerScreen["state"]): CustomerScreen => ({ state, order: state === "waiting" ? null : order([line("toast")]), payment: null, paid: null });
  const paid = { screen: screen("paid"), since: 1_000 };
  assert.equal(heldPaid(screen("waiting"), paid, 2_000), paid.screen);
  assert.equal(heldPaid(screen("waiting"), paid, 1_000 + PAID_HOLD_MS), null);
  assert.equal(heldPaid(screen("order"), paid, 2_000), null);
  assert.equal(heldPaid(screen("waiting"), null, 2_000), null);
});

test("a long amount is set smaller so it stays on one line", () => {
  assert.equal(fitSize("$14.93", 328, 96), 96);
  const long = fitSize("$1,234.56", 328, 96);
  assert.ok(long < 80 && long > 50, String(long));
  assert.ok(fitSize("1.234.567 ₫", 328, 96) < long);
});

test("a long order keeps its latest items and counts the rest", () => {
  assert.equal(hiddenRows([50, 50, 50], 150, 40), 0);
  // 170 of rows in 150: the count's line takes 40, which leaves room for the last two.
  assert.equal(hiddenRows([50, 70, 50], 160, 40), 1);
  assert.equal(hiddenRows([50, 50, 50, 50], 150, 40), 2);
  assert.equal(hiddenRows([400], 150, 40), 1);
});

test("counts read as words", () => {
  assert.deepEqual([itemCount(1), itemCount(5), earlierItems(1), earlierItems(3)], ["1 item", "5 items", "1 earlier item", "3 earlier items"]);
});
