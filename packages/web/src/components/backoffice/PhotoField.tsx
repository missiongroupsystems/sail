"use client";

import { Button, Icon, cx, fieldError, fieldLabel, fieldWrap } from "@sail/ui";
import { ImagePlus } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { greyPill } from "@/components/office/parts";
import { openPhoto as defaultOpen, photoFileProblem, photoSrc, PHOTO_ACCEPT, type OpenedPhoto, type SavedPhoto } from "@/lib/photo-file";
import { PhotoEditor } from "./PhotoEditor";

/** The photo as the form holds it: the stored one (by its address), a new crop to send on save, or none. */
export type PhotoValue = { kind: "stored"; url: string; width: number; height: number } | { kind: "new"; saved: SavedPhoto; url: string } | null;

export const storedPhoto = (image: { url: string; width: number; height: number } | null | undefined): PhotoValue => (image ? { kind: "stored", ...image } : null);

/** The preview's height; its width follows the photo's shape. */
const PREVIEW_H = 96;

export type PhotoFieldProps = {
  value: PhotoValue;
  onChange: (value: PhotoValue) => void;
  isDisabled?: boolean;
  /** How a file is opened and a crop saved (tests stand in for the browser's decoder and canvas). */
  open?: (file: File) => Promise<OpenedPhoto>;
  save?: (photo: OpenedPhoto, rect: { x: number; y: number; width: number; height: number }) => Promise<SavedPhoto>;
};

/**
 * A product's photo on its form: choose or drop a file and the editor opens at once; Done puts the crop in the form,
 * to be sent when the product is saved. Replace and Remove are one press each.
 */
export function PhotoField({ value, onChange, isDisabled = false, open = defaultOpen, save }: PhotoFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const [editing, setEditing] = useState<OpenedPhoto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [opening, setOpening] = useState(false);

  // An opened photo's address is let go once the editor is done with it.
  useEffect(
    () => () => {
      if (editing) for (const u of [editing.url, editing.preview]) if (u) URL.revokeObjectURL(u);
    },
    [editing],
  );
  // So is a new crop's, once it is replaced or the form goes.
  const newUrl = value?.kind === "new" ? value.url : null;
  useEffect(() => () => void (newUrl && URL.revokeObjectURL(newUrl)), [newUrl]);
  // A file refused earlier is no longer the question once the photo changes.
  const [shownFor, setShownFor] = useState(value);
  if (shownFor !== value) {
    setShownFor(value);
    setError(null);
  }

  const pick = async (file: File | undefined) => {
    if (!file || isDisabled) return;
    const problem = photoFileProblem(file);
    if (problem) return setError(problem);
    setError(null);
    setOpening(true);
    try {
      setEditing(await open(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpening(false);
    }
  };
  const choose = () => input.current?.click();
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (isDisabled || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      if (isDisabled) return;
      e.preventDefault();
      setOver(false);
      void pick(e.dataTransfer.files[0]);
    },
  };

  const shown = value ? (value.kind === "stored" ? { src: photoSrc(value.url), width: value.width, height: value.height } : { src: value.url, width: value.saved.width, height: value.saved.height }) : null;
  return (
    <div role="group" aria-labelledby={labelId} className={fieldWrap}>
      <span id={labelId} className={fieldLabel}>
        Photo
      </span>
      {shown ? (
        <div className="flex flex-wrap items-center gap-3" {...drop}>
          <img
            src={shown.src}
            alt=""
            width={Math.round((PREVIEW_H * shown.width) / shown.height)}
            height={PREVIEW_H}
            className={cx("rounded-field bg-surface-2 object-cover ring-1 ring-rule-subtle transition-opacity", over && "opacity-60")}
            style={{ height: PREVIEW_H, width: Math.round((PREVIEW_H * shown.width) / shown.height) }}
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" className={greyPill} aria-label="Replace photo" isDisabled={isDisabled} isPending={opening} onPress={choose}>
              Replace
            </Button>
            <Button size="sm" variant="quiet" aria-label="Remove photo" isDisabled={isDisabled} onPress={() => onChange(null)}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={isDisabled || opening}
          onClick={choose}
          {...drop}
          className={cx(
            "flex h-24 w-32 flex-col items-center justify-center gap-1.5 rounded-field border border-dashed border-rule-strong text-[13px] font-medium text-ink-2 outline-none transition-colors duration-[120ms]",
            "hover:border-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:text-ink-disabled",
            over && "border-ink bg-surface-2 text-ink",
          )}
        >
          <Icon icon={ImagePlus} size={20} />
          Add photo
        </button>
      )}
      {/* Locked, there is nothing to choose: no file input at all, so no disabled control without the locked cursor. */}
      {isDisabled ? null : (
        <input
          ref={input}
          type="file"
          accept={PHOTO_ACCEPT}
          hidden
          aria-label="Photo file"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            // The same file chosen again is a new choice.
            e.target.value = "";
          }}
        />
      )}
      {error ? (
        <p role="alert" className={fieldError}>
          {error}
        </p>
      ) : null}
      <PhotoEditor
        photo={editing}
        save={save}
        onCancel={() => setEditing(null)}
        onDone={(saved) => {
          setEditing(null);
          onChange({ kind: "new", saved, url: URL.createObjectURL(saved.blob) });
        }}
      />
    </div>
  );
}
