"use client";

import { Icon, cx } from "@sail/ui";
import { Users } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Decor, Table } from "@/lib/api/types";
import { PAD, cellSize, clampTable, clampTravel, growToward, holds, inset, joinViews, liveSize, nearestFree, planNeeds, planView, sameView, snapMove, snapResize, tableRect, type Box, type Preset, type View } from "./plan";

/** What the plan places: a table, or a decor rectangle (a wall, the bar) that is moved and resized the same way. */
export type Piece = Table | Decor;
export const isDecor = (p: Piece): p is Decor => "kind" in p;
/** How a decor rectangle is named, by its kind. */
export const DECOR_NAMES: Record<Decor["kind"], string> = { wall: "Wall", bar: "Bar", counter: "Counter", pillar: "Pillar", plant: "Plant" };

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
/**
 * How far (px) a press may travel, at its farthest, and still be a press in place, not a drag: a fingertip or a pen drifts
 * more than a mouse. Once past it, the press is a drag for good, even back where it started.
 */
const PRESS_SLOP = { mouse: 4, other: 10 };
/** A primary press in progress: where it started, how far it may travel, and the piece a press in place selects. */
type Press = { pointerId: number; startX: number; startY: number; slop: number; cycle?: string };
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
export function FloorCanvas({ label, tables: tableRows, decor = [], selected, canEdit, canEditDecor = canEdit, onSelect, onChange, incoming, handle, empty }: { label: string; tables: Table[]; decor?: Decor[]; selected: string | null; canEdit: boolean; canEditDecor?: boolean; onSelect: (id: string | null) => void; onChange: (id: string, box: Box) => void; incoming: Incoming | null; handle: MutableRefObject<PlanHandle | null>; empty: ReactNode }) {
  // Tables first, so the keyboard reaches them before decor; the tables' own layer (z-[1]) keeps decor drawn behind them.
  const tables: Piece[] = decor.length ? [...tableRows, ...decor] : tableRows;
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
  const press = useRef<Press | null>(null);
  // While a table is dragged, resized or brought in from the palette, the window grows ahead of it (`reach`). Once it
  // is down (a preset: once it is on the plan), the window is the layout and its margin again, in the same render as
  // the table's own settle, so the two ease together.
  const [reach, setReach] = useState<View | null>(null);
  const busy = drag !== null || incoming !== null;
  const shownView = reach && busy ? joinViews(rest, reach) : rest;
  /** How a window is drawn: its cell size, and where the drawing starts across the frame. */
  const layout = (v: View) => {
    const c = cellSize(v, width || 800);
    // The drawing sits in the middle of the frame; a plan wider than the frame at the smallest cell scrolls inside it.
    return { cell: c, left: Math.max(PAD, Math.floor(((width || v.cols * c + 2 * PAD) - v.cols * c) / 2)) };
  };
  /** A point on screen in grid units, as window `v` is drawn (the window and the cell size may change during a drag). */
  const gridAt = (v: View, clientX: number, clientY: number) => {
    const r = planRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const l = layout(v);
    return { x: v.x0 + (clientX - r.left - l.left) / l.cell, y: v.y0 + (clientY - r.top - PAD) / l.cell };
  };
  const liveIn = (v: View, d: Drag, clientX = d.clientX, clientY = d.clientY): Live => {
    const at = gridAt(v, clientX, clientY);
    return { ...d, clientX, clientY, dx: at.x - d.from.x, dy: at.y - d.from.y };
  };
  const landing = (d: Live) => (d.kind === "move" ? snapMove(d.origin, d.dx, d.dy) : snapResize(d.origin, d.dx, d.dy));
  /** The cell a preset let go at this point lands on in window `v`: the nearest free place, or null off the plan. */
  const dropIn = (v: View, clientX: number, clientY: number, preset: Preset) => {
    const r = planRef.current?.getBoundingClientRect();
    if (!r || clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
    // The preset is held by its middle; on a table, it goes to the nearest free place instead.
    const g = gridAt(v, clientX, clientY);
    return nearestFree(tables, { x: Math.round(g.x - preset.w / 2), y: Math.round(g.y - preset.h / 2) }, preset.w, preset.h);
  };
  const aimDrag = (d: Drag, clientX?: number, clientY?: number) => (v: View) => landing(liveIn(v, d, clientX, clientY));
  const aimDrop = (clientX: number, clientY: number, preset: Preset) => (v: View) => {
    const c = dropIn(v, clientX, clientY, preset);
    return c && { ...c, w: preset.w, h: preset.h };
  };
  /**
   * The window that holds where the table in hand lands. A place outside the window (a fast fling, a drop far out)
   * opens it at once, not a step at a time, so the outline always shows the very cell a release saves.
   */
  const reachFor = (v: View, aim: (v: View) => Box | null): View => {
    for (;;) {
      const b = aim(v);
      if (!b || holds(v, b)) return v;
      const next = joinViews(v, planNeeds([b], v));
      if (sameView(next, v)) return v;
      v = next;
    }
  };
  const view = drag && !drag.landing ? reachFor(shownView, aimDrag(drag)) : incoming ? reachFor(shownView, aimDrop(incoming.clientX, incoming.clientY, incoming.preset)) : shownView;
  if (!sameView(view, shownView)) setReach(view);
  const { cell, left } = layout(view);
  const gridW = view.cols * cell;
  const gridH = view.rows * cell;
  /** A point on screen in grid units, as the plan is drawn now. */
  const toGrid = (clientX: number, clientY: number) => gridAt(view, clientX, clientY);

  const mayEdit = (t: Piece) => (isDecor(t) ? canEditDecor : canEdit);
  const start = (e: ReactPointerEvent, t: Piece, kind: Drag["kind"]) => {
    e.stopPropagation();
    if (holder.current !== null) return;
    // A shape wholly under another piece has no spot of its own to press. A primary press let go in place on the selected
    // piece, where a shape lies under it, selects the next piece down at that point (top first: tables, then decor, the
    // last drawn first), round to the top again; the one selected is drawn above everything. A press that travels drags it.
    // Decided on release, for a role that may only read too; another button only selects the piece.
    if (e.button !== 0) return onSelect(t.id);
    let cycle: string | undefined;
    if (kind === "move" && t.id === selected) {
      const at = toGrid(e.clientX, e.clientY);
      const stack = tables.filter((p) => at.x >= p.x && at.x < p.x + p.w && at.y >= p.y && at.y < p.y + p.h).reverse();
      const top = [...stack.filter((p) => !isDecor(p)), ...stack.filter(isDecor)];
      if (top.length > 1 && top.some(isDecor)) cycle = top[(top.findIndex((p) => p.id === t.id) + 1) % top.length]!.id;
    }
    press.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, slop: e.pointerType === "mouse" ? PRESS_SLOP.mouse : PRESS_SLOP.other, cycle };
    // A tap always opens the table's details, for a role that may only read them too (L1); only a drag needs the right.
    if (t.archived || !mayEdit(t)) return onSelect(t.id);
    onSelect(t.id);
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer tracks: the drag still follows its events on the plan.
    }
    holder.current = e.pointerId;
    setDrag({ id: t.id, kind, origin: { x: t.x, y: t.y, w: t.w, h: t.h }, from: toGrid(e.clientX, e.clientY), startX: e.clientX, startY: e.clientY, clientX: e.clientX, clientY: e.clientY });
  };
  const live = (d: Drag) => liveIn(view, d);
  /** Whether the press went past its slop at this point; if so it is a drag for good. */
  const travel = (e: ReactPointerEvent) => {
    const p = press.current;
    if (p?.pointerId === e.pointerId && Math.hypot(e.clientX - p.startX, e.clientY - p.startY) > p.slop) p.cycle = undefined;
    return p?.pointerId === e.pointerId ? p : null;
  };
  const move = (e: ReactPointerEvent) => {
    travel(e);
    if (drag && !drag.landing && e.pointerId === holder.current) setDrag({ ...drag, clientX: e.clientX, clientY: e.clientY });
  };
  const end = (e: ReactPointerEvent) => {
    const p = travel(e);
    if (p) press.current = null;
    if (p?.cycle && e.button === 0) {
      if (e.pointerId === holder.current) {
        holder.current = null;
        setDrag(null);
      }
      return onSelect(p.cycle);
    }
    if (e.pointerId !== holder.current) return;
    holder.current = null;
    if (!drag || drag.landing) return;
    // Let go before the window has caught up: it opens to the place now, so what is saved is what the outline shows.
    const v = reachFor(view, aimDrag(drag, e.clientX, e.clientY));
    const d = liveIn(v, drag, e.clientX, e.clientY);
    const next = landing(d);
    if (next.x === d.origin.x && next.y === d.origin.y && next.w === d.origin.w && next.h === d.origin.h) return setDrag(null);
    if (!sameView(v, view)) setReach(v);
    // The table stays where it was let go until the plan has the new cell, then eases into it in one go (the change and
    // the end of the drag reach the plan in two renders, and the table would flash back to where it started between them).
    setDrag({ ...d, landing: next });
    onChange(d.id, next);
  };
  // A drag the browser takes away (the touch becomes a gesture, the capture is lost) puts the table back where it was.
  const cancel = (e: ReactPointerEvent) => {
    if (press.current?.pointerId === e.pointerId) press.current = null;
    if (e.pointerId !== holder.current) return;
    holder.current = null;
    setDrag(null);
  };
  // A table that leaves the plan while in hand (its save refused, a read, an archive elsewhere) ends the drag: its element
  // went with it, so the browser's lost capture never reaches the plan, and the drag would hold the pointer for good.
  const gone = drag !== null && !tables.some((t) => t.id === drag.id);
  useLayoutEffect(() => {
    if (!gone) return;
    holder.current = null;
    setDrag(null);
  }, [gone]);
  useEffect(
    () => () => {
      holder.current = null;
    },
    [],
  );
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
    // In the window the drop opens, as the outline showed it.
    cellAt: (clientX, clientY, preset) => dropIn(reachFor(view, aimDrop(clientX, clientY, preset)), clientX, clientY, preset),
  };
  const now = drag && !drag.landing ? live(drag) : null;
  // Where the table in hand lands if it is let go now: anywhere on the grid, always inside the window (see reachFor).
  const target = now ? landing(now) : incoming ? aimDrop(incoming.clientX, incoming.clientY, incoming.preset)(view) : null;
  const ghost = !target || (now && !now.dx && !now.dy) ? null : target;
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
          {ghost ? <span aria-hidden data-ghost data-x={ghost.x} data-y={ghost.y} className={cx("pointer-events-none absolute border border-dashed border-ink-3/50", (drag ? (tables.find((t) => t.id === drag.id) as Table | undefined)?.shape : incoming?.preset.shape) === "round" ? "rounded-full" : "rounded-[12px]")} style={tableRect(ghost, view, cell)} /> : null}
          {tables.map((t) => (
            <Tile key={t.id} t={t} view={view} viewKey={viewKey} cell={cell} drag={drag?.id === t.id ? (now ?? { dx: 0, dy: 0, ...drag }) : null} selected={t.id === selected} canEdit={mayEdit(t)} onStart={start} onSelect={onSelect} onNudge={(box) => onChange(t.id, box)} />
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
      {/* Decor and no tables: the same words, under the plan, clear of the shapes. */}
      {tableRows.length === 0 && decor.length > 0 && !incoming ? <div className="flex justify-center px-6 pt-3 pb-1">{empty}</div> : null}
    </div>
  );
}

type Rect = { left: number; top: number; width: number; height: number };

function Tile({ t, view, viewKey, cell, drag, selected, canEdit, onStart, onSelect, onNudge }: { t: Piece; view: View; viewKey: string; cell: number; drag: Live | null; selected: boolean; canEdit: boolean; onStart: (e: ReactPointerEvent, t: Piece, kind: Drag["kind"]) => void; onSelect: (id: string) => void; onNudge: (box: Box) => void }) {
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
      aria-label={isDecor(t) ? [DECOR_NAMES[t.kind], t.label].filter(Boolean).join(", ") : `${t.name}, ${t.seats} ${t.seats === 1 ? "seat" : "seats"}, ${t.shape}${t.archived ? ", archived" : ""}`}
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
        "group absolute flex items-center justify-center border p-1 text-center outline-none",
        isDecor(t) ? cx("border-transparent bg-rule-strong text-ink-2", t.kind === "plant" ? "rounded-full" : "rounded-[6px]") : t.shape === "round" ? "rounded-full" : "rounded-[12px]",
        isDecor(t) || selected || drag ? null : "z-[1]",
        isDecor(t) ? null : t.archived ? "border-dashed border-rule-dashed bg-surface-2/60 text-ink-3" : "border-dashed border-ink-3/60 bg-surface text-ink hover:border-ink-2",
        selected && "z-[5] border-solid border-ink outline-solid outline-2 outline-offset-2 outline-ink",
        drag && "z-10 cursor-grabbing",
        !t.archived && !drag && canEdit && "cursor-grab",
        // A shape's ring is drawn by its own element above the tables (below), so it shows even under one.
        !isDecor(t) && "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
      )}
      style={{ left: base.left, top: base.top, width: shown.width, height: shown.height, transform: travel.dx || travel.dy ? `translate(${travel.dx}px, ${travel.dy}px)` : undefined }}
    >
      {isDecor(t) ? (
        // Only the ring comes up while the shape has the keyboard focus, not the shape: a press on a table over it still
        // reaches the table.
        <span aria-hidden data-focus-ring className={cx("pointer-events-none absolute -inset-px z-[6] hidden outline-solid outline-2 outline-offset-2 outline-focus group-focus-visible:block", t.kind === "plant" ? "rounded-full" : "rounded-[6px]")} />
      ) : null}
      {isDecor(t) ? (
        t.label ? <span className="max-w-full truncate text-[12px] leading-none font-medium">{t.label}</span> : null
      ) : (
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
      )}
      {selected && !t.archived && canEdit ? (
        <span role="presentation" aria-hidden data-resize onPointerDown={(e) => onStart(e, t, "resize")} className="absolute right-0 bottom-0 size-4 translate-x-1/3 translate-y-1/3 cursor-nwse-resize rounded-full border-2 border-surface bg-ink" />
      ) : null}
    </div>
  );
}

/** Each cell of a preset is drawn this big (px) in the tray, so the presets keep their sizes against each other: a table for 4 is 24 px, the longest 48 px. */
const TRAY_CELL = 8;
/** The drawing box every tray item shares, so the labels line up under drawings of any size. */
const DRAW_W = 6 * TRAY_CELL + 4;
const DRAW_H = 3 * TRAY_CELL + 4;

/** A preset drawn to scale, in ink on the plan's own surface: what tells one ready-made table from another. */
export function PresetShape({ preset }: { preset: Preset }) {
  // A one-cell piece (a pillar) is drawn at twice the scale, so it reads as a square, not a dot.
  const scale = preset.w === 1 && preset.h === 1 ? 2 * TRAY_CELL : TRAY_CELL;
  const w = preset.w * scale;
  const h = preset.h * scale;
  const x = (DRAW_W - w) / 2;
  const y = (DRAW_H - h) / 2;
  const line = preset.kind ? { fill: "var(--line-strong)", stroke: "none" } : { fill: "var(--surface)", stroke: "currentColor", strokeWidth: 1.5 };
  return (
    <svg aria-hidden width={DRAW_W} height={DRAW_H} viewBox={`0 0 ${DRAW_W} ${DRAW_H}`} className="shrink-0 overflow-visible text-ink">
      {preset.shape === "round" ? <ellipse cx={DRAW_W / 2} cy={DRAW_H / 2} rx={w / 2 - 0.75} ry={h / 2 - 0.75} {...line} /> : <rect x={x + 0.75} y={y + 0.75} width={w - 1.5} height={h - 1.5} rx={3} {...line} />}
    </svg>
  );
}

const seatsLabel = (n: number) => `${n} ${n === 1 ? "seat" : "seats"}`;

/**
 * Ready-made tables to add, in one quiet tray above the plan: drag one onto the plan, or select it (a click, a tap,
 * Enter or Space) to put it on the first free place. Each shows its shape to scale and its seats; the arrow keys move
 * between them and Escape closes the tray. How to use it is said to assistive technology only.
 */
export function TablePalette({ id, label = "Tables to add", presets, handle, onIncoming, onAdd, onClose }: { id?: string; label?: string; presets: readonly Preset[]; handle: MutableRefObject<PlanHandle | null>; onIncoming: (i: Incoming | null) => void; onAdd: (preset: Preset, at?: { x: number; y: number }) => void; onClose: () => void }) {
  // One pointer at a time: a second finger on another preset leaves the first one's drag alone.
  const held = useRef<{ preset: Preset; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  // A drag ends in a click on the item as well; that click must not add a second table.
  const dropped = useRef(false);
  // The preset in hand, dimmed in the tray while it is dragged.
  const [dragging, setDragging] = useState<string | null>(null);
  // One stop in the tab order for the whole tray; the arrow keys move between its items.
  const [active, setActive] = useState(0);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const hintId = useId();
  // A drag the browser takes away (a touch turned into a scroll, a lost capture) adds nothing.
  const letGo = (e: ReactPointerEvent) => {
    if (held.current?.pointer !== e.pointerId) return;
    held.current = null;
    setDragging(null);
    onIncoming(null);
  };
  const go = (i: number) => {
    const n = (i + presets.length) % presets.length;
    setActive(n);
    items.current[n]?.focus();
  };
  return (
    <div
      id={id}
      role="toolbar"
      aria-label={label}
      aria-describedby={hintId}
      className="flex animate-fade-in gap-1 overflow-x-auto rounded-panel bg-surface-2 p-1.5"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (step !== undefined) {
          e.preventDefault();
          go(active + step);
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          go(e.key === "Home" ? 0 : presets.length - 1);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <span id={hintId} className="sr-only">
        Drag one onto the plan, or select it to add it.
      </span>
      {presets.map((p, i) => (
        <button
          key={p.id}
          ref={(el) => {
            items.current[i] = el;
          }}
          type="button"
          tabIndex={i === active ? 0 : -1}
          aria-label={p.kind ? p.label : `${p.label}, ${seatsLabel(p.seats)}`}
          data-preset={p.id}
          className={cx(
            "press flex min-w-[76px] shrink-0 cursor-grab touch-none flex-col items-center gap-2 rounded-[10px] px-3 pt-3 pb-2 outline-none select-none hover:bg-surface-3 active:bg-surface-3 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus",
            dragging === p.id && "cursor-grabbing opacity-40",
          )}
          onFocus={() => setActive(i)}
          onPointerDown={(e) => {
            if (e.button !== 0 || held.current) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dropped.current = false;
            held.current = { preset: p, pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
          }}
          onPointerMove={(e) => {
            const h = held.current;
            if (!h || h.pointer !== e.pointerId || (!h.moved && Math.hypot(e.clientX - h.x, e.clientY - h.y) < 4)) return;
            if (!h.moved) setDragging(p.id);
            h.moved = true;
            onIncoming({ preset: p, clientX: e.clientX, clientY: e.clientY });
          }}
          onPointerUp={(e) => {
            const h = held.current;
            if (h?.pointer !== e.pointerId) return;
            held.current = null;
            if (!h.moved) return;
            dropped.current = true;
            setDragging(null);
            onIncoming(null);
            const at = handle.current?.cellAt(e.clientX, e.clientY, p);
            if (at) onAdd(p, at);
          }}
          onPointerCancel={letGo}
          onLostPointerCapture={letGo}
          onClick={(e) => {
            // A click from the keyboard (Enter, Space: detail 0) always adds; a pointer's click right after a drag does not.
            if (e.detail !== 0 && dropped.current) {
              dropped.current = false;
              return;
            }
            onAdd(p);
          }}
        >
          <PresetShape preset={p} />
          <span className="text-[12px] leading-4 text-ink-2 tabular">{p.kind ? p.label : seatsLabel(p.seats)}</span>
        </button>
      ))}
    </div>
  );
}
