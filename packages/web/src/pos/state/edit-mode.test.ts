import assert from "node:assert/strict";
import { test } from "node:test";
import { useNavStore } from "./nav";
import { endEditModeUnlessOpen, useUiStore } from "./ui";

/* Edit mode, and the Manager's approval it holds, last only while the editor is on screen for its open order. */

const editing = () => useUiStore.getState().editingButtons;

test("edit mode belongs to one order: another order opens in normal mode, without the approval", () => {
  useNavStore.getState().openOrder("o-1");
  useUiStore.getState().setEditingButtons({ orderId: "o-1", overrideId: "grant-1" });
  useNavStore.getState().openOrder("o-2");
  assert.equal(editing(), null);
});

test("leaving the order (a tab, Back) ends edit mode", () => {
  useNavStore.getState().openOrder("o-1");
  useUiStore.getState().setEditingButtons({ orderId: "o-1", overrideId: "grant-1" });
  useNavStore.getState().go({ kind: "floor" });
  assert.equal(editing(), null);
});

test("the order closing under the editor (paid elsewhere) ends edit mode and drops the approval", () => {
  useNavStore.getState().openOrder("o-3");
  useUiStore.getState().setEditingButtons({ orderId: "o-3", overrideId: "grant-3" });
  endEditModeUnlessOpen("o-3", false);
  assert.equal(editing(), null);
  // While the order is open it stays.
  useUiStore.getState().setEditingButtons({ orderId: "o-3", overrideId: "grant-3" });
  endEditModeUnlessOpen("o-3", true);
  assert.deepEqual(editing(), { orderId: "o-3", overrideId: "grant-3" });
});

test("a lock clears edit mode", () => {
  useNavStore.getState().openOrder("o-4");
  useUiStore.getState().setEditingButtons({ orderId: "o-4", overrideId: null });
  useUiStore.getState().clearForLock();
  assert.equal(editing(), null);
});
