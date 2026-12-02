import "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Button, Menu, MenuTrigger } from "@sail/ui";
import { archiveItem } from "./MenusView";

// T2 bug 2: Restore menu flips the menu to not archived while its More menu is still on screen (closing). The item
// that takes Restore's place must not reuse it: the collection throws "Cannot change the id of an item" and the page
// is replaced by the error page.
test("restoring a menu while its More menu is open swaps Restore for Archive without an error", async () => {
  const errors: unknown[] = [];
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el, { onUncaughtError: (e) => errors.push(e), onCaughtError: (e) => errors.push(e) });
  const ui = (archived: boolean) => (
    <MenuTrigger defaultOpen>
      <Button aria-label="More for this menu">More</Button>
      <Menu aria-label="Menu actions" onAction={() => undefined}>
        {archiveItem(archived)}
      </Menu>
    </MenuTrigger>
  );
  await act(async () => root.render(ui(true)));
  assert.ok(document.body.textContent?.includes("Restore menu"));
  await act(async () => root.render(ui(false)));
  assert.deepEqual(errors.map(String), []);
  assert.ok(document.body.textContent?.includes("Archive menu"));
  await act(async () => root.unmount());
});
