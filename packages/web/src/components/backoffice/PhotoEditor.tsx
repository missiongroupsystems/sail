"use client";

import { Button, Dialog, FilterTabs, Icon, cx } from "@sail/ui";
import { ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type PointerEvent } from "react";
import { Slider, SliderThumb, SliderTrack } from "react-aria-components";
import { greyPill } from "@/components/office/parts";
import { ASPECTS, clampCrop, cropRect, DEFAULT_ASPECT, initialCrop, MAX_ZOOM, MIN_ZOOM, panBy, placement, ratioOf, zoomTo, type AspectId, type Crop, type Rect } from "@/lib/photo-crop";
import { savePhoto as defaultSave, type OpenedPhoto, type SavedPhoto } from "@/lib/photo-file";

export type PhotoEditorProps = {
  /** The opened photo; null closes the editor. */
  photo: OpenedPhoto | null;
  onCancel: () => void;
  onDone: (saved: SavedPhoto) => void;
  /** How the crop is saved (tests stand in for the canvas). */
  save?: (photo: OpenedPhoto, rect: Rect) => Promise<SavedPhoto>;
};

const STEP = 8;
const ZOOM_STEP = 1.15;

/**
 * The photo editor: the frame shows exactly what is kept. Drag (or the arrow keys) moves the photo; a pinch, the wheel,
 * the slider or + and − zoom. The shape is 1:1, 4:3 or 16:9. Done saves the crop in the browser.
 */
export function PhotoEditor({ photo, onCancel, onDone, save = defaultSave }: PhotoEditorProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The crop as it stands, from the editor below.
  const current = useRef<(() => Rect) | null>(null);
  useEffect(() => {
    setSaving(false);
    setError(null);
  }, [photo]);
  const done = async () => {
    if (!photo || !current.current) return;
    setSaving(true);
    setError(null);
    try {
      onDone(await save(photo, current.current()));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      isOpen={photo !== null}
      onOpenChange={(open) => !open && onCancel()}
      isDismissable={!saving}
      title="Adjust photo"
      className="max-w-[560px]"
      footer={
        <>
          <Button variant="secondary" className={greyPill} onPress={onCancel} isDisabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onPress={() => void done()} isPending={saving}>
            Done
          </Button>
        </>
      }
    >
      {photo ? <Editor key={photo.url} photo={photo} current={current} /> : null}
      {error ? (
        <p role="alert" className="mt-3 text-caption text-status-alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

function Editor({ photo, current }: { photo: OpenedPhoto; current: MutableRefObject<(() => Rect) | null> }) {
  const [aspect, setAspect] = useState<AspectId>(DEFAULT_ASPECT);
  const ratio = ratioOf(aspect);
  const [crop, setCrop] = useState<Crop>(() => initialCrop(photo.size));
  const [frameWidth, setFrameWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const img = photo.size;

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setFrameWidth(el.getBoundingClientRect().width);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The wheel zooms about the pointer; the page does not scroll under the frame.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const focus = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      // A trackpad pinch arrives as a wheel with Ctrl held, in finer steps.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
      setCrop((c) => zoomTo(img, ratioRef.current, c, c.zoom * factor, focus));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
    };
  }, [img]);
  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;

  const choose = (id: AspectId) => {
    setAspect(id);
    setCrop((c) => clampCrop(img, ratioOf(id), c));
  };
  const zoom = (z: number) => setCrop((c) => zoomTo(img, ratio, c, z));

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const all = pointers.current;
    const was = all.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    if (all.size === 1) {
      setCrop((c) => panBy(img, ratio, c, now.x - was.x, now.y - was.y, frameWidth));
    } else {
      // A pinch: the other finger stays where it was; the gap between the two sets the zoom, their midpoint the pan.
      const other = [...all.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const before = Math.hypot(was.x - other.x, was.y - other.y);
        const after = Math.hypot(now.x - other.x, now.y - other.y);
        const r = e.currentTarget.getBoundingClientRect();
        const mid = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
        const focus = { x: (mid.x - r.left) / r.width, y: (mid.y - r.top) / r.height };
        setCrop((c) => panBy(img, ratio, before > 0 ? zoomTo(img, ratio, c, (c.zoom * after) / before, focus) : c, (now.x - was.x) / 2, (now.y - was.y) / 2, frameWidth));
      }
    }
    all.set(e.pointerId, now);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? STEP * 5 : STEP;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (move[e.key]) {
      const [dx, dy] = move[e.key]!;
      setCrop((c) => panBy(img, ratio, c, dx, dy, frameWidth));
    } else if (e.key === "+" || e.key === "=") setCrop((c) => zoomTo(img, ratio, c, c.zoom * ZOOM_STEP));
    else if (e.key === "-" || e.key === "_") setCrop((c) => zoomTo(img, ratio, c, c.zoom / ZOOM_STEP));
    else return;
    e.preventDefault();
  };

  current.current = () => cropRect(img, ratio, crop);

  const at = frameWidth ? placement(img, ratio, crop, frameWidth) : null;
  return (
    <div className="flex flex-col gap-4">
      {/* The frame keeps the chosen shape and fits a laptop's height. */}
      <div
        ref={frame}
        tabIndex={0}
        role="group"
        aria-label="Photo position"
        aria-roledescription="photo crop"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight + -"
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        className="group relative mx-auto touch-none overflow-hidden rounded-field bg-surface-2 outline-none select-none cursor-grab data-[dragging]:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        style={{ aspectRatio: String(ratio), width: `min(100%, calc(58vh * ${ratio}))` }}
      >
        {at ? (
          <img src={photo.preview ?? photo.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ left: at.x, top: at.y, width: at.width, height: at.height }} />
        ) : null}
        {/* Thirds, while the photo moves. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-150 group-data-[dragging]:opacity-100">
          {[1, 2].map((n) => (
            <span key={`v${n}`} className="absolute inset-y-0 w-px bg-white/45" style={{ left: `${(n * 100) / 3}%` }} />
          ))}
          {[1, 2].map((n) => (
            <span key={`h${n}`} className="absolute inset-x-0 h-px bg-white/45" style={{ top: `${(n * 100) / 3}%` }} />
          ))}
        </span>
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-field ring-1 ring-black/5 ring-inset" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <FilterTabs<AspectId> aria-label="Shape" options={ASPECTS.map((a) => ({ id: a.id, label: a.id }))} selectedId={aspect} onSelect={choose} />
        <div className="flex min-w-[200px] flex-1 items-center gap-1 sm:max-w-[260px]">
          <Button variant="quiet" size="sm" iconOnly aria-label="Zoom out" isDisabled={crop.zoom <= MIN_ZOOM} onPress={() => zoom(crop.zoom / ZOOM_STEP)} className="text-ink-2!">
            <Icon icon={ZoomOut} size={18} />
          </Button>
          <Slider aria-label="Zoom" minValue={MIN_ZOOM} maxValue={MAX_ZOOM} step={0.01} value={crop.zoom} onChange={(v) => zoom(Array.isArray(v) ? v[0]! : v)} className="flex-1">
            <SliderTrack className="relative h-7 w-full">
              {({ state }) => (
                <>
                  <span aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-surface-3" />
                  <span aria-hidden className="absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full bg-ink" style={{ width: `${state.getThumbPercent(0) * 100}%` }} />
                  <SliderThumb className={cx("top-1/2 size-5 rounded-full border border-rule-strong bg-surface shadow-segment outline-none", "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus data-[dragging]:scale-110 transition-transform duration-100")} />
                </>
              )}
            </SliderTrack>
          </Slider>
          <Button variant="quiet" size="sm" iconOnly aria-label="Zoom in" isDisabled={crop.zoom >= MAX_ZOOM} onPress={() => zoom(crop.zoom * ZOOM_STEP)} className="text-ink-2!">
            <Icon icon={ZoomIn} size={18} />
          </Button>
        </div>
      </div>

    </div>
  );
}
