import { mount, options, press, settle } from "../../test/dom";
import { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ScopePicker } from "@sail/ui";

/**
 * The scope picker's brand list sets each brand's logo before its name; a brand without one is its name alone. Closed,
 * the picker (and its Brand select) wears the logo of the brand in scope beside its text; with the whole merchant in
 * scope, no brand's. A logo that fails to load leaves no slot behind.
 */

// A logo with a size: the test DOM reads an image with no width as one that failed to load, as a browser does.
const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIvPg==";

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
  await press(document.querySelector<HTMLElement>('button[aria-label^="Brand and outlet:"]')!);
  const brandSelect = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent?.includes("Juniper Kitchen"))!;
  await press(brandSelect);
  const byName = new Map(options().map((o) => [o.textContent?.trim(), o]));
  const logos = byName.get("Juniper Kitchen")?.querySelectorAll("img[data-brand-logo]");
  assert.equal(logos?.length, 1);
  assert.equal(logos![0]!.getAttribute("src"), LOGO);
  assert.equal(byName.get("Pebble Coffee")?.querySelectorAll("img").length, 0);
  // The closed Brand select wears the chosen brand's logo before its name.
  assert.equal(brandSelect.querySelector("img[data-brand-logo]")?.getAttribute("src"), LOGO);
  await view.unmount();
});

const brands = [{ id: "a", name: "Juniper Kitchen", logoUrl: LOGO }, { id: "b", name: "Pebble Coffee", logoUrl: null }];
const outlets = [{ id: "a1", name: "Juniper Kitchen · Quay", brandId: "a" }, { id: "b1", name: "Pebble Coffee · Square", brandId: "b" }];
const closed = async (value: { brandId: string | null; outletId: string | null }) => {
  const view = await mount(<ScopePicker merchantName="Orchard Group" brands={brands} outlets={outlets} value={value} onChange={() => {}} />);
  await settle(20);
  return { view, trigger: document.querySelector<HTMLElement>('button[aria-label^="Brand and outlet:"]')! };
};

test("closed, with a brand or one of its outlets in scope: the trigger wears that brand's logo, decorative, and keeps its name", async () => {
  for (const value of [{ brandId: "a", outletId: null }, { brandId: "a", outletId: "a1" }]) {
    const { view, trigger } = await closed(value);
    const logos = trigger.querySelectorAll("img[data-brand-logo]");
    assert.equal(logos.length, 1);
    assert.equal(logos[0]!.getAttribute("src"), LOGO);
    assert.equal(logos[0]!.getAttribute("alt"), "");
    assert.ok(trigger.getAttribute("aria-label")!.startsWith("Brand and outlet: Orchard Group ▸ Juniper Kitchen ▸ "));
    await view.unmount();
  }
});

test("closed, with a brand without a logo or the whole merchant in scope: no logo and no empty slot", async () => {
  for (const value of [{ brandId: "b", outletId: null }, { brandId: null, outletId: null }]) {
    const { view, trigger } = await closed(value);
    assert.equal(trigger.querySelectorAll("img").length, 0);
    assert.ok(!trigger.querySelector("[data-scope-logo]"), "no logo slot");
    await view.unmount();
  }
});


test("closed, with a logo that fails to load: the trigger drops the logo's slot, as for a brand without one", async () => {
// Decodes in the test DOM, so it is on the page when its error event fires; the test DOM reads an address it does not
  // load as already failed when it mounts.
  const dead = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  const view = await mount(<ScopePicker merchantName="Orchard Group" brands={[{ ...brands[0]!, logoUrl: dead }, brands[1]!]} outlets={outlets} value={{ brandId: "a", outletId: null }} onChange={() => {}} />);
  await settle(20);
  const trigger = document.querySelector<HTMLElement>('button[aria-label^="Brand and outlet:"]')!;
  const img = trigger.querySelector("img[data-brand-logo]")!;
  assert.ok(trigger.querySelector("[data-scope-logo]"), "the slot while it loads");
  await act(async () => {
    img.dispatchEvent(new Event("error"));
  });
  assert.equal(trigger.querySelectorAll("img").length, 0);
  assert.ok(!trigger.querySelector("[data-scope-logo]"), "no logo slot");
  assert.ok(trigger.textContent?.includes("Juniper Kitchen"));
  await view.unmount();
});

test("closed, with a logo that failed before the page ran (its error event came before hydration): no logo and no slot", async () => {
  // The test DOM does not load this address: the image is done with no width when it mounts, as a dead one is.
  const view = await mount(<ScopePicker merchantName="Orchard Group" brands={[{ ...brands[0]!, logoUrl: "https://images.example.com/gone.png" }, brands[1]!]} outlets={outlets} value={{ brandId: "a", outletId: null }} onChange={() => {}} />);
  await settle(20);
  const trigger = document.querySelector<HTMLElement>('button[aria-label^="Brand and outlet:"]')!;
  assert.equal(trigger.querySelectorAll("img").length, 0);
  assert.ok(!trigger.querySelector("[data-scope-logo]"), "no logo slot");
  assert.ok(trigger.textContent?.includes("Juniper Kitchen"));
  await view.unmount();
});
