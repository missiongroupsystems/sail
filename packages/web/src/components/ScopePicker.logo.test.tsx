import { mount, options, press, settle } from "../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ScopePicker } from "@sail/ui";

/** The scope picker's brand list sets each brand's logo before its name; a brand without one is its name alone. */

const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";

test("the brand list shows a brand's logo beside its name, and nothing for a brand without one", async () => {
  const view = await mount(
    <ScopePicker
      merchantName="Orchard Group"
      brands={[{ id: "a", name: "Juniper Kitchen", logoUrl: LOGO }, { id: "b", name: "Pebble Coffee", logoUrl: null }]}
      outlets={[{ id: "a1", name: "Juniper Kitchen · Quay", brandId: "a" }, { id: "b1", name: "Pebble Coffee · Square", brandId: "b" }]}
      value={{ brandId: "a", outletId: null }}
      onChange={() => {}}
    />,
  );
  await settle(20);
  await press(document.querySelector<HTMLElement>('button[aria-label^="Scope:"]')!);
  const brandSelect = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent?.includes("Juniper Kitchen"))!;
  await press(brandSelect);
  const byName = new Map(options().map((o) => [o.textContent?.trim(), o]));
  const logos = byName.get("Juniper Kitchen")?.querySelectorAll("img[data-brand-logo]");
  assert.equal(logos?.length, 1);
  assert.equal(logos![0]!.getAttribute("src"), LOGO);
  assert.equal(byName.get("Pebble Coffee")?.querySelectorAll("img").length, 0);
  // The closed trigger names the brand alone.
  assert.equal(brandSelect.querySelector("img"), null);
  await view.unmount();
});
