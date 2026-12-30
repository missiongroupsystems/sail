import assert from "node:assert/strict";
import { test } from "node:test";
import { pairingCopy } from "./pairing-copy";

test("the button names no device, for a till or a kitchen display, paired or not", () => {
  for (const kind of ["pos", "display", "customer"]) {
    for (const paired of [false, true]) {
      const { button } = pairingCopy({ kind, paired });
      assert.equal(button, "Pair a device");
      assert.doesNotMatch(button, /iPad|screen|another/);
    }
  }
});

test("a paired station says that pairing a new device signs the current one out", () => {
  assert.equal(pairingCopy({ kind: "display", paired: true, device_label: "Pass screen" }).replaces, "Pairing a new device signs out Pass screen.");
  assert.equal(pairingCopy({ kind: "pos", paired: true }).replaces, "Pairing a new device signs out the device paired now.");
  assert.equal(pairingCopy({ kind: "pos", paired: false }).replaces, null);
});

test("each kind of station is opened at its own address", () => {
  assert.equal(pairingCopy({ kind: "display", paired: false }).address, "/kds");
  assert.equal(pairingCopy({ kind: "customer", paired: false }).address, "/customer");
  assert.equal(pairingCopy({ kind: "pos", paired: false }).address, "/pos");
});
