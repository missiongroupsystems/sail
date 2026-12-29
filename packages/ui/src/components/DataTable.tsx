"use client";

import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button as AriaButton,
  Cell,
  Column,
  DropIndicator,
  Row,
  Table,
  TableBody,
  TableHeader,
  type ColumnProps,
  type DropTarget,
  type Key,
  type SortDescriptor,
  useDragAndDrop,
} from "react-aria-components";
import { cx } from "../lib/cx";
import { useLocale } from "../lib/locale";
import { useHydrated } from "../lib/use-hydrated";
import { useEdgeFade } from "../lib/use-edge-fade";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { Skeleton } from "./Skeleton";

export type SortValue = string | number | boolean | null | undefined;

export type DataTableColumn<RowT> = {
  /** Stable key; also the default sort field when `sortValue` is omitted and the row has this property. */
  key: string;
  header: ReactNode;
  render: (row: RowT) => ReactNode;
  sortable?: boolean;
  sortValue?: (row: RowT) => SortValue;
  align?: "start" | "end";
  /** Column width: a pixel number, "20%" or "2fr"; with `steadyColumns` also a `clamp()` that follows the window ("clamp(116px, 18vw, 230px)"). */
  width?: ColumnProps["width"] | `clamp(${string})`;
  /** Marks the column whose cell names the row for screen readers (default: first column). */
  isRowHeader?: boolean;
  /** Tabular figures and right alignment for numbers. */
  numeric?: boolean;
  /**
   * A secondary column left out on narrower screens, so the key ones fit without scrolling (`xl`: below 1280px). A table
   * with an `sm` column is made to fit a phone with the columns left, so it has no least width there.
   */
  hideBelow?: "sm" | "lg" | "xl";
  className?: string;
};

/** The widths a fixed table layout keeps: pixels, percentages and `clamp()`; `fr` widths share the rest. */
const steadyWidth = (w: DataTableColumn<unknown>["width"]) => (typeof w === "number" || (typeof w === "string" && (w.endsWith("%") || w.startsWith("clamp("))) ? { width: w } : undefined);

const HIDE_BELOW = { sm: "max-sm:hidden", lg: "max-lg:hidden", xl: "max-xl:hidden" } as const;

export type DataTableSort = { column: string; direction: "ascending" | "descending" };

export type DataTableProps<RowT> = {
  columns: DataTableColumn<RowT>[];
  rows: RowT[];
  rowKey: (row: RowT) => string;
  "aria-label": string;
  /** Tapping a row opens it (a sheet, a drawer). Rows show a hover state when set. */
  onRowAction?: (row: RowT) => void;
  defaultSort?: DataTableSort;
  /** Controlled sort; use with `onSortChange`. */
  sort?: DataTableSort;
  onSortChange?: (sort: DataTableSort) => void;
  /** Shown inside the table when there are no rows. */
  emptyState?: ReactNode;
  /** First load only: rows are not known yet. */
  isLoading?: boolean;
  /** A row-level treatment, e.g. muted for archived rows. */
  rowClassName?: (row: RowT) => string | undefined;
  className?: string;
  /** Lets a long table keep its header visible inside a scrolling parent. */
  stickyHeader?: boolean;
  /**
   * `true` (default) runs the table edge to edge on the page sheet: it bleeds into the page's side
   * padding and insets its outer cells, so the first column lines up with the page title. Pass
   * `false` for a table inside a sheet with its own padding, or `"inset"` for a table that fills a
   * bordered panel edge to edge (outer cells inset 20px, no bleed).
   */
  flush?: boolean | "inset";
  /**
   * Columns keep their widths whatever the rows hold (a fixed table layout): pixel and percentage widths are kept, and
   * the columns without one share the rest. For a list whose rows change under filters (Products, A P20).
   */
  steadyColumns?: boolean;
  /**
   * Rows can be put in a new order: each row gets a drag handle before its first column, dragged with a pointer, or
   * with the keyboard (Enter on the handle, the arrow keys, Enter to drop). Called with the row moved and the row it
   * now sits before or after. Leave it out for a list that cannot be reordered: no handles show.
   */
  onReorder?: (moved: RowT, target: { row: RowT; position: "before" | "after" }) => void;
  /** The row picked up, and null once it is let go wherever that is: a page with several lists can show which of them takes it. */
  onReorderActive?: (row: RowT | null) => void;
  /** The row's name as plain text, e.g. a rule's name: read out while a row is dragged, and the handle says "Reorder <name>". */
  rowLabel?: (row: RowT) => string;
  /** Whether a row takes part in the order (default: every row). One that does not has no handle and is no place to drop. */
  canReorderRow?: (row: RowT) => boolean;
  /**
   * Rows cannot be dragged for now, e.g. while the last drop is being saved. The handles ignore every press and say they
   * are unavailable, but stay focusable: the one a keyboard just dropped keeps the focus.
   */
  reorderDisabled?: boolean;
};

/**
 * Where a dragged row may land: nowhere while the last drop saves, and never on or beside a row outside the order
 * (`canReorderRow`). Pure, for tests.
 */
export function reorderDropOperation(target: DropTarget, s: { movable: (key: Key) => boolean; disabled: boolean }): "move" | "cancel" {
  if (s.disabled) return "cancel";
  return target.type === "item" && !s.movable(target.key) ? "cancel" : "move";
}

/** A press on a handle while a drop saves goes nowhere: not to the handle, not to its row. */
const ignore = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
  e.preventDefault();
  e.stopPropagation();
};
/** Tab still moves on from a handle while a drop saves; every other key is ignored. */
const ignoreKey = (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
  if (e.key !== "Tab") ignore(e);
};

/** Text sorts in the merchant's locale, not the runtime's default, so the server render and the browser agree. */
function compare(a: SortValue, b: SortValue, locale: string): number {
  const aNil = a === null || a === undefined || a === "";
  const bNil = b === null || b === undefined || b === "";
  if (aNil && bNil) return 0;
  if (aNil) return 1;
  if (bNil) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b), locale, { sensitivity: "base", numeric: true });
}

/**
 * A sortable, keyboard-operable table for the back office. Rows are hairline
 * separated; headers are quiet; numbers are tabular. Virtualisation is a
 * follow-up for the 20,000-row cases (TanStack Virtual).
 */
export function DataTable<RowT>({
  columns,
  rows,
  rowKey,
  onRowAction,
  defaultSort,
  sort,
  onSortChange,
  emptyState,
  isLoading,
  rowClassName,
  className,
  stickyHeader,
  flush = true,
  steadyColumns,
  onReorder,
  onReorderActive,
  rowLabel,
  canReorderRow,
  reorderDisabled,
  ...rest
}: DataTableProps<RowT>) {
  const [internalSort, setInternalSort] = useState<DataTableSort | undefined>(defaultSort);
  const activeSort = sort ?? internalSort;
  const { locale } = useLocale();
  // Rows the server rendered can be seen before React attaches their press handlers; until then they say they are not
  // interactive (a disabled group around the table), so assistive technology and test drivers wait instead of pressing nothing.
  const hydrated = useHydrated();
  const { ref: scroller, onScroll, fadeClass } = useEdgeFade<HTMLDivElement>([rows.length, columns.length]);

  const sorted = useMemo(() => {
    if (!activeSort) return rows;
    const col = columns.find((c) => c.key === activeSort.column);
    if (!col) return rows;
    const getter = col.sortValue ?? ((row: RowT) => (row as Record<string, unknown>)[col.key] as SortValue);
    const dir = activeSort.direction === "ascending" ? 1 : -1;
    return rows
      .map((row, index) => ({ row, index, value: getter(row) }))
      .sort((x, y) => compare(x.value, y.value, locale) * dir || x.index - y.index)
      .map((x) => x.row);
  }, [rows, columns, activeSort, locale]);

  const byKey = useMemo(() => new Map(sorted.map((row) => [rowKey(row), row] as const)), [sorted, rowKey]);
  const movable = (key: Key | null | undefined) => {
    const row = key == null ? undefined : byKey.get(String(key));
    return !!row && (canReorderRow?.(row) ?? true);
  };
  const dragged = useRef<Key | null>(null);
  // The row whose handle a mouse is pressing (see the handle's cell), and whether the pointer over the handles is a mouse.
  const [pressing, setPressing] = useState<Key | null>(null);
  const [mouse, setMouse] = useState(false);
  // The row just dropped: its handle takes the focus back once the row is in its new place (a keyboard move goes on
  // from where it ended).
  const landed = useRef<Key | null>(null);
  useEffect(() => {
    const key = landed.current;
    const root = scroller.current;
    if (key == null || !root) return;
    let frame = 0;
    let tries = 0;
    const settle = () => {
      const active = document.activeElement;
      // Only while the focus is still in this table (on the row or a drop place) or fell to the page, for a second or so.
      if ((active && active !== document.body && !root.contains(active)) || ++tries > 90) {
        landed.current = null;
        return;
      }
      const handle = root.querySelector<HTMLElement>(`tr[data-key="${CSS.escape(String(key))}"] [data-reorder-handle]`);
      if (handle && active !== handle) handle.focus();
      // Done once the save is over and the handle has the focus; until then the rows may be drawn again.
      if (handle && document.activeElement === handle && !reorderDisabled) landed.current = null;
      else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  });
  const { dragAndDropHooks } = useDragAndDrop({
    // Not `isDisabled` while a drop saves: that would take the dragged row's own drag-end handler away mid-drop and
    // leave it marked as dragged. The handles ignore presses instead, and nothing can be dropped.
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onDragStart: (e) => {
      dragged.current = [...e.keys][0] ?? null;
      onReorderActive?.(byKey.get(String(dragged.current)) ?? null);
    },
    onDragEnd: () => {
      dragged.current = null;
      onReorderActive?.(null);
    },
    // A row outside the order goes nowhere, and nothing lands next to it.
    getAllowedDropOperations: () => (movable(dragged.current) && !reorderDisabled ? ["move"] : []),
    getDropOperation: (target) => reorderDropOperation(target, { movable, disabled: !!reorderDisabled }),
    onReorder: (e) => {
      const moved = byKey.get(String([...e.keys][0]));
      const target = byKey.get(String(e.target.key));
      if (moved && target && moved !== target && e.target.dropPosition !== "on") {
        landed.current = rowKey(moved);
        onReorder?.(moved, { row: target, position: e.target.dropPosition });
      }
    },
    // A thin line where the row will land, in the focus colour.
    renderDropIndicator: (target) => <DropIndicator target={target} className={({ isDropTarget }) => cx("outline-none [&>td]:p-0", isDropTarget && "[&>td]:h-0.5 [&>td]:bg-focus")} />,
  });
  const hasRowHeader = columns.some((c) => c.isRowHeader);

  const sortDescriptor: SortDescriptor | undefined = activeSort ? { column: activeSort.column, direction: activeSort.direction } : undefined;
  const handleSort = (d: SortDescriptor) => {
    const next: DataTableSort = { column: String(d.column), direction: d.direction ?? "ascending" };
    if (onSortChange) onSortChange(next);
    else setInternalSort(next);
  };

  return (
    <>
    {/* A table never squeezes its columns into ribbons on a phone: it keeps a width per column and scrolls sideways
        inside its frame, with the edge faded where more columns sit beyond it. */}
    <div ref={scroller} onScroll={onScroll} role={onRowAction && !hydrated ? "group" : undefined} aria-disabled={onRowAction && !hydrated ? true : undefined} className={cx("overflow-x-auto", fadeClass, flush === true ? "-mx-4 sm:-mx-5" : "w-full", className)}>
      <Table
        aria-label={rest["aria-label"]}
        dragAndDropHooks={onReorder ? dragAndDropHooks : undefined}
        sortDescriptor={sortDescriptor}
        onSortChange={handleSort}
        onRowAction={onRowAction ? (key: Key) => {
          const row = byKey.get(String(key));
          if (row) onRowAction(row);
        } : undefined}
        selectionMode="none"
        style={{ "--table-min": columns.some((c) => c.hideBelow === "sm") ? "0" : `${columns.length * 8}rem` } as React.CSSProperties}
        className={cx(
          // On a phone only: each column keeps 8rem and the table scrolls; wider screens lay out as before.
          "w-full border-collapse text-[14px] leading-5 max-sm:min-w-(--table-min)",
          steadyColumns && "table-fixed",
          flush === true && "[&_tr>*:first-child]:pl-4 [&_tr>*:last-child]:pr-4 sm:[&_tr>*:first-child]:pl-5 sm:[&_tr>*:last-child]:pr-5",
          flush === "inset" && "[&_tr>*:first-child]:pl-5 [&_tr>*:last-child]:pr-5",
        )}
      >
        <TableHeader className={cx(stickyHeader && "sticky top-0 z-10 bg-surface")}>
          {onReorder ? (
            <Column id="__reorder" aria-label="Order" width={44} style={steadyColumns ? { width: 44 } : undefined} className="h-10 max-sm:h-11 w-11 border-b border-rule p-0 outline-none" />
          ) : null}
          {columns.map((col, i) => (
            <Column
              key={col.key}
              id={col.key}
              isRowHeader={col.isRowHeader ?? (!hasRowHeader && i === 0)}
              allowsSorting={col.sortable}
              width={typeof col.width === "string" && col.width.startsWith("clamp(") ? undefined : (col.width as ColumnProps["width"])}
              style={steadyColumns ? steadyWidth(col.width) : undefined}
              className={cx(
                "h-10 max-sm:h-11 border-b border-rule px-3 py-2 text-[14px] leading-5 font-bold text-ink-2 whitespace-nowrap outline-none select-none",
                col.align === "end" || col.numeric ? "text-right" : "text-left",
                col.sortable && "cursor-default data-[hovered]:text-ink",
                col.hideBelow && HIDE_BELOW[col.hideBelow],
                "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-focus",
              )}
            >
              {({ sortDirection, allowsSorting }) => (
                // The chevron follows the label and shows only on the sorted column, as on the rest of the office.
                <span className="inline-flex items-center gap-1">
                  <span>{col.header}</span>
                  {allowsSorting && sortDirection ? <Icon icon={sortDirection === "ascending" ? ChevronUp : ChevronDown} size={14} /> : null}
                </span>
              )}
            </Column>
          ))}
        </TableHeader>
        <TableBody
          items={isLoading ? [] : sorted}
          // React Aria keeps each row's render until its item changes; a column that reads data arriving later (a
          // product's name looked up by id) must redraw the rows when the columns change.
          // The handles too: whether a drop is being saved, and whether a handle is being pressed.
          dependencies={[columns, reorderDisabled, pressing, mouse]}
          renderEmptyState={() =>
            isLoading ? (
              <div className="px-3 py-4">
                <Skeleton lines={4} />
              </div>
            ) : (
              // Drawn under the table instead (below), where it keeps to the screen's width on a phone.
              <span className="sr-only">No rows</span>
            )
          }
        >
          {(row) => (
            <Row
              id={rowKey(row)}
              textValue={rowLabel?.(row)}
              className={cx(
                "group outline-none transition-colors duration-[120ms]",
                onRowAction && "cursor-default data-[hovered]:bg-surface-2 data-[pressed]:bg-surface-3",
                // The row being dragged stays in place, faded, until it lands.
                "data-[dragging]:opacity-50",
                "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-focus",
                rowClassName?.(row),
              )}
            >
              {onReorder ? (
                <Cell className="h-11 w-11 p-0 align-middle outline-none">
                  {/* The menu editor's handle: quiet until the row is hovered or the handle focused. */}
                  {canReorderRow?.(row) ?? true ? (
                    // A mouse drags the row from here. The grid moves focus into the button a frame after a press,
                    // and a focus change stops the browser's drag from starting, so under a mouse the button is out of
                    // reach for the press (the pointer passes through it to this span, and the pressed button cannot
                    // take focus) and takes the keyboard otherwise. A touch, a screen reader's double tap or a click
                    // sent by assistive technology reaches the button, which starts a drag the arrow keys or the
                    // screen reader move. While a drop saves, every press is ignored here, before it reaches the
                    // button or the row, and the button stays focusable.
                    <span
                      onPointerOver={(e) => setMouse(e.pointerType === "mouse")}
                      onPointerDownCapture={(e) => {
                        if (reorderDisabled) return ignore(e);
                        if (e.pointerType !== "mouse") return;
                        const key = rowKey(row);
                        setPressing(key);
                        const done = new AbortController();
                        const release = () => {
                          setPressing(null);
                          done.abort();
                        };
                        for (const type of ["pointerup", "pointercancel", "dragend"]) window.addEventListener(type, release, { signal: done.signal });
                      }}
                      onKeyDownCapture={reorderDisabled ? ignoreKey : undefined}
                      onKeyUpCapture={reorderDisabled ? ignoreKey : undefined}
                      onClickCapture={reorderDisabled ? ignore : undefined}
                      className={cx("flex w-11 rounded-full", !reorderDisabled && "cursor-grab active:cursor-grabbing")}
                    >
                      <AriaButton
                        slot="drag"
                        data-reorder-handle=""
                        isDisabled={pressing === rowKey(row)}
                        aria-disabled={reorderDisabled || undefined}
                        aria-label={rowLabel ? `Reorder ${rowLabel(row)}` : "Reorder"}
                        // The table gives its drag buttons no pointer events at all; only a mouse should pass through.
                        style={{ pointerEvents: mouse ? "none" : "auto" }}
                        className={cx(
                          "inline-flex size-11 items-center justify-center rounded-full text-ink-3 outline-none group-data-[hovered]:text-ink data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-[-2px] data-[focus-visible]:outline-focus",
                          reorderDisabled && "opacity-40",
                        )}
                      >
                        <Icon icon={GripVertical} size={18} />
                      </AriaButton>
                    </span>
                  ) : null}
                </Cell>
              ) : null}
              {columns.map((col, i) => (
                <Cell
                  key={col.key}
                  className={cx(
                    "h-11 px-3 py-3 align-middle text-ink outline-none",
                    // The cell that names the row and the figures never break mid-word; a narrow screen scrolls the table instead.
                    (col.isRowHeader ?? (!hasRowHeader && i === 0)) && "whitespace-nowrap",
                    (col.align === "end" || col.numeric) && "text-right whitespace-nowrap",
                    col.numeric && "tabular",
                    col.hideBelow && HIDE_BELOW[col.hideBelow],
                    col.className,
                  )}
                >
                  {col.render(row)}
                </Cell>
              ))}
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
    {!isLoading && rows.length === 0 ? typeof emptyState === "string" || emptyState === undefined ? <EmptyState variant="centred" title={emptyState ?? "Nothing here yet."} /> : emptyState : null}
    </>
  );
}
