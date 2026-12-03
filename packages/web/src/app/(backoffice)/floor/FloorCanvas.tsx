"use client";

import { Icon, cx } from "@sail/ui";
import { Users } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Table } from "@/lib/api/types";
import { PAD, cellSize, clampTable, clampTravel, growToward, inView, inset, joinViews, liveSize, nearestFree, planNeeds, planView, sameView, snapMove, snapResize, tableRect, type Box, type Preset, type View } from "./plan";

/** How long a table takes to ease into its cell after a drop or a nudge. */
const SETTLE_MS = 150;
const EASE_OUT = "cubic-bezier(0.2, 0.8, 0.2, 1)";

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How often the window takes a step towards a table dragged past its edge. */
const GROW_MS = 120;
/** How close (px) to the screen's or the frame's edge a held pointer scrolls it. */
const EDGE = 32;

/**
 * A drag in progress, by one pointer: where it took the table (in grid units, so a window that changes mid-drag keeps
 * the table under the pointer) and where the pointer is now; `landing` once it is let go, until the plan holds the cell.
 */
type Drag = { id: string; kind: "move" | "resize"; origin: Box; from: { x: number; y: number }; startX: number; startY: number; clientX: number; clientY: number; landing?: Box };
/** A drag with its travel in cells. */
type Live = Drag & { dx: number; dy: number };
/** A ready-made table on its way from the palette: where the pointer is now. */
export type Incoming = { preset: Preset; clientX: number; clientY: number };
/** What the palette asks of the plan: the cell a preset dropped at this point lands on, or null off the plan. */
export type PlanHandle = { cellAt: (clientX: number, clientY: number, preset: Preset) => { x: number; y: number } | null };

/** The element that scrolls `el`'s page up and down: the nearest ancestor that scrolls, or the document. */
function scroller(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** How far (px) to scroll, this frame, for a pointer at `at` on a scroller from `lo` to `hi`: faster the nearer the edge, none away from it. */
function edgeStep(at: number, lo: number, hi: number) {
  if (at < lo + EDGE) return -Math.ceil(((lo + EDGE - Math.max(lo, at)) / EDGE) * 14);
  if (at > hi - EDGE) return Math.ceil(((Math.min(hi, at) - (hi - EDGE)) / EDGE) * 14);
  return 0;
}

/**
 * The floor plan editor. It shows the part of the grid the tables use, with a margin, at a size that fits the width.
 * A dragged or resized table follows the pointer; a quiet outline shows the cell it will land on, and on release it
 * eases into that cell. A table taken towards the window's edge can go anywhere on the grid: the window grows ahead of
 * it while the drag lasts, and the page or frame scrolls when the pointer is held at its edge. Saved values stay whole
 * grid units.
 */
export function FloorCanvas({ label, tables, selected, canEdit, onSelect, onChange, incoming, adding, handle, empty }: { label: string; tables: Table[]; selected: string | null; canEdit: boolean; onSelect: (id: string | null) => void; onChange: (id: string, box: Box) => void; incoming: Incoming | null; adding: boolean; handle: MutableRefObject<PlanHandle | null>; empty: ReactNode }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    // The room inside the frame's padding: what the drawing may take before it scrolls.
    const room = () => {
      const cs = getComputedStyle(el);
      return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    };
    setWidth(room());
    const ro = new ResizeObserver(() => setWidth(room()));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // At rest the window only grows while an area is open: a table dragged outward widens it, one dragged back in leaves
  // it be, so the plan never slides under a table just dropped. Another area (the canvas is keyed by it) starts afresh.
  // Until the area has a table, the window is the empty one; tables that arrive outside it (still loading when the
  // canvas opened) get the window that fits them, and a first table dropped inside it leaves it as it is.
  const [kept, setKept] = useState<View | null>(null);
  const empty0 = planView([]);
  const base = kept ?? (tables.length && !sameView(joinViews(empty0, planNeeds(tables, empty0)), empty0) ? planView(tables) : empty0);
  const rest = joinViews(base, planNeeds(tables, base));
  if (tables.length && (!kept || !sameView(rest, kept))) setKept(rest);
  const [drag, setDrag] = useState<Drag | Live | null>(null);
  // The pointer that holds the drag. Every other pointer (a second finger on a tablet) is ignored until it ends.
  const holder = useRef<number | null>(null);
  // While a table is dragged, resized or brought in from the palette, the window grows ahead of it (`reach`). Once it
  // is down (a preset: once it is on the plan), the window is the layout and its margin again, in the same render as
  // the table's own settle, so the two ease together.
  const [reach, setReach] = useState<View | null>(null);
  const busy = drag !== null || incoming !== null || adding;
  const view = reach && busy ? joinViews(rest, reach) : rest;
  const cell = cellSize(view, width || 800);
  const gridW = view.cols * cell;
  const gridH = view.rows * cell;
  // The drawing sits in the middle of the frame; a plan wider than the frame at the smallest cell scrolls inside it.
  const left = Math.max(PAD, Math.floor(((width || gridW + 2 * PAD) - gridW) / 2));
  /** A point on screen in grid units, as the plan is drawn now (the window and the cell size may have changed since the drag began). */
  const toGrid = (clientX: number, clientY: number) => {
    const r = planRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
    return { x: view.x0 + (clientX - r.left - left) / cell, y: view.y0 + (clientY - r.top - PAD) / cell };
  };

  const start = (e: ReactPointerEvent, t: Table, kind: Drag["kind"]) => {
    e.stopPropagation();
    if (holder.current !== null) return;
    // A tap always opens the table's details, for a role that may only read them too (L1); only a drag needs the right.
    onSelect(t.id);
    if (t.archived || !canEdit || e.button !== 0) return;
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer tracks: the drag still follows its events on the plan.
    }
    holder.current = e.pointerId;
    setDrag({ id: t.id, kind, origin: { x: t.x, y: t.y, w: t.w, h: t.h }, from: toGrid(e.clientX, e.clientY), startX: e.clientX, startY: e.clientY, clientX: e.clientX, clientY: e.clientY });
  };
  const live = (d: Drag, clientX = d.clientX, clientY = d.clientY): Live => {
    const at = toGrid(clientX, clientY);
    return { ...d, clientX, clientY, dx: at.x - d.from.x, dy: at.y - d.from.y };
  };
  const move = (e: ReactPointerEvent) => {
    if (drag && !drag.landing && e.pointerId === holder.current) setDrag({ ...drag, clientX: e.clientX, clientY: e.clientY });
  };
  const landing = (d: Live) => (d.kind === "move" ? snapMove(d.origin, d.dx, d.dy) : snapResize(d.origin, d.dx, d.dy));
  const end = (e: ReactPointerEvent) => {
    if (e.pointerId !== holder.current) return;
    holder.current = null;
    if (!drag || drag.landing) return;
    const d = live(drag, e.clientX, e.clientY);
    const next = landing(d);
    if (next.x === d.origin.x && next.y === d.origin.y && next.w === d.origin.w && next.h === d.origin.h) return setDrag(null);
    // The table stays where it was let go until the plan has the new cell, then eases into it in one go (the change and
    // the end of the drag reach the plan in two renders, and the table would flash back to where it started between them).
    setDrag({ ...d, landing: next });
    onChange(d.id, next);
  };
  // A drag the browser takes away (the touch becomes a gesture, the capture is lost) puts the table back where it was.
  const cancel = (e: ReactPointerEvent) => {
    if (e.pointerId !== holder.current) return;
    holder.current = null;
    setDrag(null);
  };
  const landed = drag?.landing ? tables.find((t) => t.id === drag.id) : undefined;
  const arrived = landed !== undefined && drag?.landing !== undefined && landed.x === drag.landing.x && landed.y === drag.landing.y && landed.w === drag.landing.w && landed.h === drag.landing.h;
  // Before the next paint, so the table starts its ease in the frame the plan takes the new cell.
  useLayoutEffect(() => {
    if (!drag?.landing) return;
    if (arrived) return setDrag(null);
    // A change the plan never shows (refused at once) still ends the drag.
    const t = setTimeout(() => setDrag(null), 400);
    return () => clearTimeout(t);
  }, [drag, arrived]);

  handle.current = {
    cellAt: (clientX, clientY, preset) => {
      const r = planRef.current?.getBoundingClientRect();
      if (!r || clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
      // The preset is held by its middle; on a table, it goes to the nearest free place instead.
      const g = toGrid(clientX, clientY);
      return nearestFree(tables, { x: Math.round(g.x - preset.w / 2), y: Math.round(g.y - preset.h / 2) }, preset.w, preset.h);
    },
  };
  const now = drag && !drag.landing ? live(drag) : null;
  const incomingCell = incoming ? handle.current.cellAt(incoming.clientX, incoming.clientY, incoming.preset) : null;
  // Where the table in hand lands if it is let go now: anywhere on the grid.
  const target = now ? landing(now) : incoming && incomingCell ? { ...incomingCell, w: incoming.preset.w, h: incoming.preset.h } : null;
  // Drawn inside the window, which grows towards it.
  const ghost = !target || (now && !now.dx && !now.dy) ? null : now?.kind === "resize" ? { ...target, w: Math.min(target.w, Math.max(now.origin.w, view.x0 + view.cols - target.x)), h: Math.min(target.h, Math.max(now.origin.h, view.y0 + view.rows - target.y)) } : inView(target, view);
  const viewKey = `${view.x0},${view.y0},${view.cols},${view.rows}`;

  // The window grows a step at a time towards what the table in hand needs, so the plan opens out calmly (in one go with
  // reduced motion). It never shrinks during a drag.
  const needs = target ? joinViews(view, planNeeds([target], view)) : view;
  const needsKey = `${needs.x0},${needs.y0},${needs.cols},${needs.rows}`;
  useEffect(() => {
    if (needsKey === viewKey) return;
    const t = setTimeout(() => setReach((r) => joinViews(r ?? view, reducedMotion() ? needs : growToward(view, needs))), GROW_MS);
    return () => clearTimeout(t);
    // The step depends only on the window and what it needs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsKey, viewKey]);
  useEffect(() => {
    if (!busy) setReach(null);
  }, [busy]);

  // Held at the edge of the screen (or of the frame, when the plan is wider than it), the pointer scrolls it, so rows
  // below the fold are in reach though the plan takes the touch (the page cannot scroll under a finger mid-drag).
  const pointer = now && (now.clientX !== now.startX || now.clientY !== now.startY) ? { x: now.clientX, y: now.clientY } : incoming ? { x: incoming.clientX, y: incoming.clientY } : null;
  const [, rescroll] = useState(0);
  useEffect(() => {
    const frame = frameRef.current;
    if (!pointer || !frame) return;
    const page = scroller(frame);
    let raf = 0;
    const tick = () => {
      const f = frame.getBoundingClientRect();
      const p = page === document.scrollingElement || page === document.documentElement ? { top: 0, bottom: window.innerHeight } : page.getBoundingClientRect();
      const x0 = frame.scrollLeft;
      const y0 = page.scrollTop;
      if (frame.scrollWidth > frame.clientWidth) frame.scrollLeft += edgeStep(pointer.x, f.left, f.right);
      page.scrollTop += edgeStep(pointer.y, p.top, p.bottom);
      // The plan moved under a still pointer: draw the table where the pointer now is.
      if (frame.scrollLeft !== x0 || page.scrollTop !== y0) rescroll((n) => n + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pointer?.x, pointer?.y]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // On a phone the plan keeps a workable size and scrolls sideways inside its frame.
    <div ref={frameRef} className="overflow-x-auto rounded-panel bg-surface-2 p-2 sm:p-3">
      <div
        ref={planRef}
        role="application"
        aria-label={label}
        data-cell={cell}
        data-view={viewKey}
        className="relative select-none rounded-[10px] bg-surface touch-none shadow-[inset_0_0_0_1px_var(--line-subtle)]"
        style={{ height: gridH + 2 * PAD, minWidth: gridW + 2 * PAD }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onPointerDown={() => holder.current === null && onSelect(null)}
      >
        {/* A dot on every cell corner, the edges included (the layer reaches 2px past the drawing so none is cut). */}
        <div
          aria-hidden
          className="pointer-events-none absolute transition-[left,width,height,background-size,background-position,opacity] duration-150 ease-out motion-reduce:transition-none"
          style={{
            left: left - 2,
            top: PAD - 2,
            width: gridW + 4,
            height: gridH + 4,
            backgroundImage: "radial-gradient(circle, var(--line-strong) 1.2px, transparent 1.4px)",
            backgroundSize: `${cell}px ${cell}px`,
            backgroundPosition: `${2 - cell / 2}px ${2 - cell / 2}px`,
            // An empty area is a calm, plain frame with its message; the grid shows once a table is on its way in.
            opacity: tables.length || incoming ? 1 : 0,
          }}
        />
        <div className="absolute" style={{ left, top: PAD, width: gridW, height: gridH }}>
          {ghost ? <span aria-hidden data-ghost className={cx("pointer-events-none absolute border border-dashed border-ink-3/50", (drag ? tables.find((t) => t.id === drag.id)?.shape : incoming?.preset.shape) === "round" ? "rounded-full" : "rounded-[12px]")} style={tableRect(ghost, view, cell)} /> : null}
          {tables.map((t) => (
            <Tile key={t.id} t={t} view={view} viewKey={viewKey} cell={cell} drag={drag?.id === t.id ? (now ?? { dx: 0, dy: 0, ...drag }) : null} selected={t.id === selected} canEdit={canEdit} onStart={start} onSelect={onSelect} onNudge={(box) => onChange(t.id, box)} />
          ))}
        </div>
        {/* The ready-made table being dragged in, held by its middle, at the plan's scale. */}
        {incoming ? (
          <span
            aria-hidden
            className={cx("pointer-events-none fixed z-50 border border-ink-3/70 bg-surface/70", incoming.preset.shape === "round" ? "rounded-full" : "rounded-[12px]")}
            style={{ left: incoming.clientX - (incoming.preset.w * cell) / 2 + inset(cell), top: incoming.clientY - (incoming.preset.h * cell) / 2 + inset(cell), width: incoming.preset.w * cell - 2 * inset(cell), height: incoming.preset.h * cell - 2 * inset(cell) }}
          />
        ) : null}
        {tables.length === 0 && !incoming ? <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">{empty}</div> : null}
      </div>
    </div>
  );
}

type Rect = { left: number; top: number; width: number; height: number };

function Tile({ t, view, viewKey, cell, drag, selected, canEdit, onStart, onSelect, onNudge }: { t: Table; view: View; viewKey: string; cell: number; drag: Live | null; selected: boolean; canEdit: boolean; onStart: (e: ReactPointerEvent, t: Table, kind: Drag["kind"]) => void; onSelect: (id: string) => void; onNudge: (box: Box) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const base = tableRect(drag ? drag.origin : t, view, cell);
  // While dragged, the table follows the pointer (kept inside the drawing); while resized, its corner does.
  const cells = drag?.kind === "move" ? clampTravel(drag.origin, drag.dx, drag.dy, view) : { dx: 0, dy: 0 };
  const travel = { dx: cells.dx * cell, dy: cells.dy * cell };
  const size = drag?.kind === "resize" ? liveSize(drag.origin, drag.dx, drag.dy, cell, view) : { width: base.width, height: base.height };
  const shown: Rect = { left: base.left + travel.dx, top: base.top + travel.dy, ...size };

  // On a drop, a nudge, or the window on the grid moving, the table eases from where it was drawn to its cell. Nothing
  // eases when only the cell size changes (the browser window resized), and nothing at all with reduced motion.
  const last = useRef<{ rect: Rect; key: string; dragging: boolean } | null>(null);
  const key = `${t.x},${t.y},${t.w},${t.h}|${viewKey}`;
  useLayoutEffect(() => {
    const prev = last.current;
    last.current = { rect: shown, key, dragging: drag !== null };
    const el = ref.current;
    if (!el || !prev || drag || (prev.key === key && !prev.dragging) || reducedMotion()) return;
    const { rect } = prev;
    if (Math.abs(rect.left - shown.left) < 0.5 && Math.abs(rect.top - shown.top) < 0.5 && Math.abs(rect.width - shown.width) < 0.5 && Math.abs(rect.height - shown.height) < 0.5) return;
    el.animate(
      [
        { transform: `translate(${rect.left - shown.left}px, ${rect.top - shown.top}px)`, width: `${rect.width}px`, height: `${rect.height}px` },
        { transform: "translate(0px, 0px)", width: `${shown.width}px`, height: `${shown.height}px` },
      ],
      { duration: SETTLE_MS, easing: EASE_OUT },
    );
  });

  const nameSize = Math.round(Math.min(15, Math.max(11, cell * 0.3)));
  const roomy = shown.height >= 40 && shown.width >= 40;
  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      data-table-id={t.id}
      data-x={drag?.landing?.x ?? t.x}
      data-y={drag?.landing?.y ?? t.y}
      data-w={drag?.landing?.w ?? t.w}
      data-h={drag?.landing?.h ?? t.h}
      aria-label={`${t.name}, ${t.seats} ${t.seats === 1 ? "seat" : "seats"}, ${t.shape}${t.archived ? ", archived" : ""}`}
      aria-pressed={selected}
      onPointerDown={(e) => onStart(e, t, "move")}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(t.id);
        }
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (d && !t.archived && canEdit) {
          e.preventDefault();
          const next = clampTable({ x: t.x + d[0]!, y: t.y + d[1]!, w: t.w, h: t.h });
          if (next.x !== t.x || next.y !== t.y) onNudge(next);
        }
      }}
      className={cx(
        "absolute flex items-center justify-center border p-1 text-center outline-none",
        t.shape === "round" ? "rounded-full" : "rounded-[12px]",
        t.archived ? "border-dashed border-rule-dashed bg-surface-2/60 text-ink-3" : "border-dashed border-ink-3/60 bg-surface text-ink hover:border-ink-2",
        selected && "border-solid border-ink outline-solid outline-2 outline-offset-2 outline-ink",
        drag && "z-10 cursor-grabbing",
        !t.archived && !drag && canEdit && "cursor-grab",
        "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
      )}
      style={{ left: base.left, top: base.top, width: shown.width, height: shown.height, transform: travel.dx || travel.dy ? `translate(${travel.dx}px, ${travel.dy}px)` : undefined }}
    >
      <span className="flex min-w-0 flex-col items-center gap-1 overflow-hidden leading-none">
        <span className="max-w-full truncate font-heading font-semibold" style={{ fontSize: nameSize }}>
          {t.name}
        </span>
        {roomy ? (
          <span className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-3 tabular">
            <Icon icon={Users} size={12} />
            {t.seats}
          </span>
        ) : null}
      </span>
      {selected && !t.archived && canEdit ? (
        <span role="presentation" aria-hidden data-resize onPointerDown={(e) => onStart(e, t, "resize")} className="absolute right-0 bottom-0 size-4 translate-x-1/3 translate-y-1/3 cursor-nwse-resize rounded-full border-2 border-surface bg-ink" />
      ) : null}
    </div>
  );
}

/** A small outline of a preset's shape, all at one scale (4px a cell), so a long table reads longer than a square. */
export function PresetOutline({ preset }: { preset: Preset }) {
  const u = 4;
  const w = preset.w * u;
  const h = preset.h * u;
  return (
    <svg aria-hidden width={24} height={14} viewBox="0 0 24 14" className="shrink-0 text-ink-3">
      {preset.shape === "round" ? <ellipse cx={12} cy={7} rx={w / 2 - 0.75} ry={h / 2 - 0.75} fill="none" stroke="currentColor" strokeWidth={1.25} /> : <rect x={(24 - w) / 2 + 0.625} y={(14 - h) / 2 + 0.625} width={w - 1.25} height={h - 1.25} rx={2} fill="none" stroke="currentColor" strokeWidth={1.25} />}
    </svg>
  );
}

/**
 * Ready-made tables to add: drag one onto the plan, or select it (a click, a tap, Enter) to put it on the first free
 * place. Outlines only, as on the plan.
 */
export function TablePalette({ presets, handle, onIncoming, onAdd, disabled }: { presets: readonly Preset[]; handle: MutableRefObject<PlanHandle | null>; onIncoming: (i: Incoming | null) => void; onAdd: (preset: Preset, at?: { x: number; y: number }) => void; disabled: boolean }) {
  // One pointer at a time: a second finger on another preset leaves the first one's drag alone.
  const held = useRef<{ preset: Preset; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  // A drag ends in a click on the item as well; that click must not add a second table.
  const dropped = useRef(false);
  return (
    <div role="group" aria-label="Tables to add" className="flex flex-wrap items-center gap-1">
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          disabled={disabled}
          aria-label={p.label}
          className="inline-flex h-9 cursor-grab touch-none items-center gap-1.5 rounded-[10px] border border-rule px-2 text-[13px] text-ink outline-none select-none hover:border-ink-3 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:text-ink-disabled"
          onPointerDown={(e) => {
            if (e.button !== 0 || held.current) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dropped.current = false;
            held.current = { preset: p, pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
          }}
          onPointerMove={(e) => {
            const h = held.current;
            if (!h || h.pointer !== e.pointerId || (!h.moved && Math.hypot(e.clientX - h.x, e.clientY - h.y) < 4)) return;
            h.moved = true;
            onIncoming({ preset: p, clientX: e.clientX, clientY: e.clientY });
          }}
          onPointerUp={(e) => {
            const h = held.current;
            if (h?.pointer !== e.pointerId) return;
            held.current = null;
            if (!h.moved) return;
            dropped.current = true;
            onIncoming(null);
            const at = handle.current?.cellAt(e.clientX, e.clientY, p);
            if (at) onAdd(p, at);
          }}
          onPointerCancel={(e) => {
            if (held.current?.pointer !== e.pointerId) return;
            held.current = null;
            onIncoming(null);
          }}
          onClick={(e) => {
            // A click from the keyboard (Enter, Space: detail 0) always adds; a pointer's click right after a drag does not.
            if (e.detail !== 0 && dropped.current) {
              dropped.current = false;
              return;
            }
            onAdd(p);
          }}
        >
          <PresetOutline preset={p} />
          <span>{p.label.replace(/ for \d+$/, "")}</span>
          <span className="inline-flex items-center gap-0.5 text-[12px] text-ink-3 tabular">
            <Icon icon={Users} size={12} />
            {p.seats}
          </span>
        </button>
      ))}
    </div>
  );
}
