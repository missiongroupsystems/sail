import { mount, settle } from "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SetupForm } from "./SetupForm";

/**
 * A device whose time zone matches no region: the zone is filled in, and currency and language stay empty with plain
 * examples, not a guess from the device that would look filled in.
 */

const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

test("a time zone with no region: zone filled in, currency and language empty with static examples", async () => {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  Intl.DateTimeFormat.prototype.resolvedOptions = function () {
    return { ...real.call(this), timeZone: "America/Lima", locale: "en-US" };
  };
  try {
    const view = await mount(
      <AppRouterContext.Provider value={router as never}>
        <SetupForm withPassword />
      </AppRouterContext.Provider>,
    );
    await settle(50);
    const field = (label: string) => {
      const l = [...document.querySelectorAll("label")].find((x) => x.textContent?.trim() === label)!;
      return document.getElementById(l.htmlFor) as HTMLInputElement;
    };
    assert.equal(field("Time zone").value, "America/Lima");
    assert.equal(field("Currency").value, "");
    assert.equal(field("Currency").placeholder, "GBP");
    assert.equal(field("Language and number format").value, "");
    assert.equal(field("Language and number format").placeholder, "en-GB");
    await view.unmount();
  } finally {
    Intl.DateTimeFormat.prototype.resolvedOptions = real;
  }
});
