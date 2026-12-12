import { button, mount, press, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, useState } from "react";
import type { OpenedPhoto, SavedPhoto } from "@/lib/photo-file";
import type { Rect } from "@/lib/photo-crop";
import { PhotoField, type PhotoValue } from "./PhotoField";

/** The product form's photo field: choose a file and the editor opens at once; its shape and zoom set what is saved. */

const opened: OpenedPhoto = { source: {} as CanvasImageSource, url: "blob:opened", size: { width: 4000, height: 3000 } };

async function render(initial: PhotoValue = null, { isDisabled = false } = {}) {
  const changes: PhotoValue[] = [];
  const saves: Rect[] = [];
  const opens: string[] = [];
  function Host() {
    const [value, setValue] = useState<PhotoValue>(initial);
    return (
      <PhotoField
        value={value}
        isDisabled={isDisabled}
        onChange={(v) => {
          changes.push(v);
          setValue(v);
        }}
        open={async (file) => {
          opens.push(file.name);
          return opened;
        }}
        save={async (_photo, rect): Promise<SavedPhoto> => {
          saves.push(rect);
          const out = rect.width >= rect.height ? { width: 1600, height: Math.round((1600 * rect.height) / rect.width) } : { width: Math.round((1600 * rect.width) / rect.height), height: 1600 };
          return { blob: new Blob(["webp"], { type: "image/webp" }), ...out };
        }}
      />
    );
  }
  const view = await mount(<Host />);
  return { view, changes, saves, opens };
}

const editor = () => document.querySelector<HTMLElement>('[role="dialog"]');
const frame = () => editor()!.querySelector<HTMLElement>('[aria-label="Photo position"]')!;
async function chooseFile(file: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(30);
}
const key = async (k: string) => {
  await act(async () => {
    frame().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });
};

test("with no photo: one button to add one, which takes JPEG, PNG, WebP and HEIC", async () => {
  const { view } = await render();
  assert.ok(button("Add photo", view.container));
  assert.equal(view.container.querySelectorAll("img").length, 0);
  assert.equal(document.querySelector('input[type="file"]')!.getAttribute("accept"), "image/jpeg,image/png,image/webp,image/heic,image/heif");
  assert.equal(editor(), null);
});

test("a file that is not a photo is said, and no editor opens", async () => {
  const { opens } = await render();
  await chooseFile(new File(["GIF89a"], "moving.gif", { type: "image/gif" }));
  assert.equal(document.querySelector('[role="alert"]')?.textContent, "Choose a JPEG, PNG, WebP or HEIC photo");
  assert.deepEqual(opens, []);
  assert.equal(editor(), null);
});

test("choosing a photo opens the editor at 4:3; Done saves the crop and puts it in the form", async () => {
  const { view, changes, saves } = await render();
  await chooseFile(new File(["x"], "dish.jpg", { type: "image/jpeg" }));
  assert.match(editor()?.textContent ?? "", /Adjust photo/);
  const shapes = [...editor()!.querySelectorAll<HTMLButtonElement>('[aria-label="Shape"] button')];
  assert.deepEqual(shapes.map((b) => b.textContent), ["1:1", "4:3", "16:9"]);
  assert.equal(shapes.find((b) => b.getAttribute("aria-pressed") === "true")?.textContent, "4:3");
  await press(button("Done", editor()!));
  await settle(30);
  assert.deepEqual(saves, [{ x: 0, y: 0, width: 4000, height: 3000 }], "the whole 4:3 photo at first");
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.kind, "new");
  assert.equal(editor(), null);
  const img = view.container.querySelector("img")!;
  assert.equal(img.getAttribute("height"), "96");
  assert.equal(img.getAttribute("width"), "128", "the preview has the crop's shape");
  const named = (label: string) => [...view.container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label);
  assert.equal(named("Replace photo")?.textContent, "Replace", "named for a screen reader, shown as before");
  assert.equal(named("Remove photo")?.textContent, "Remove");
});

test("a file refused earlier is no longer said once the photo changes", async () => {
  const { view } = await render({ kind: "stored", url: "/v1/products/p-1/image/0123456789abcdef", width: 1600, height: 900 });
  await chooseFile(new File(["GIF89a"], "moving.gif", { type: "image/gif" }));
  assert.equal(document.querySelector('[role="alert"]')?.textContent, "Choose a JPEG, PNG, WebP or HEIC photo");
  await press(button("Remove photo", view.container));
  assert.equal(document.querySelector('[role="alert"]'), null);
});

test("the shape, the keys and the zoom buttons set the crop: square and zoomed in, inside the photo", async () => {
  const { saves } = await render();
  await chooseFile(new File(["x"], "dish.heic", { type: "" }));
  await press(button("1:1", editor()!));
  await key("+");
  await key("+");
  await press(button("Zoom in", editor()!));
  await press(button("Done", editor()!));
  await settle(30);
  const [r] = saves;
  assert.ok(r);
  assert.equal(Math.round(r.width), Math.round(r.height), "square");
  assert.ok(r.width < 3000 / 1.5, `zoomed in: ${r.width}`);
  assert.ok(r.x >= 0 && r.x + r.width <= 4000 && r.y >= 0 && r.y + r.height <= 3000, "inside the photo");
});

test("Cancel leaves the form as it was", async () => {
  const { changes } = await render();
  await chooseFile(new File(["x"], "dish.png", { type: "image/png" }));
  await press(button("Cancel", editor()!));
  await settle(30);
  assert.deepEqual(changes, []);
  assert.ok(button("Add photo"));
});

test("a stored photo shows from the register, with Replace and Remove one press each", async () => {
  const { view, changes, opens } = await render({ kind: "stored", url: "/v1/products/p-1/image/0123456789abcdef", width: 1600, height: 900 });
  const img = view.container.querySelector("img")!;
  assert.equal(img.getAttribute("src"), "/api/v1/products/p-1/image/0123456789abcdef");
  assert.equal(img.getAttribute("width"), String(Math.round((96 * 1600) / 900)));
  await chooseFile(new File(["x"], "better.webp", { type: "image/webp" }));
  assert.deepEqual(opens, ["better.webp"], "Replace opens the editor with the new file");
  await press(button("Cancel", editor()!));
  await settle(30);
  await press(button("Remove photo", view.container));
  assert.deepEqual(changes, [null]);
  assert.ok(button("Add photo", view.container));
});

test("locked: nothing can be added", async () => {
  const { view } = await render(null, { isDisabled: true });
  assert.equal(button("Add photo", view.container).disabled, true);
  assert.equal(document.querySelector('input[type="file"]'), null, "no file input to choose with");
});
