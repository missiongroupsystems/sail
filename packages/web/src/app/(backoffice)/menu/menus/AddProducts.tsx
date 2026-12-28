"use client";

import { Button, Checkbox, Dialog, InlineError, Money, Select, Skeleton, TextField, cx, useLocale } from "@sail/ui";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { greyPill } from "@/components/office/parts";
import type { Category, Product } from "@/lib/api/types";
import { categoryTreeOf } from "../products/ProductsView";

/** The parts of a section of the menu's draft that adding products reads and changes. */
type SectionLike = { id: string; name: string; parent_id: string | null; items: string[] };

/** What a menu of this brand may list: its own and the all-brands products, not archived, not components. */
export const menuProducts = (all: Product[], brandId: string): Product[] => all.filter((p) => !p.archived && p.kind === "product" && (p.brand_id === null || p.brand_id === brandId));

const byName = (locale: string) => (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, locale);

/** Case and accents ignored, as the register's own search does: "cafe" finds "Café". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
/** A name as compared with another: folded as the search does, spaces trimmed and runs of them made one. */
const nameKey = (s: string) => fold(tidy(s));
/** A name as shown and given to a new section: spaces trimmed and runs of them made one. */
const tidy = (s: string) => s.trim().replace(/\s+/g, " ");

/** The rows the picker shows: not already in the section, matching the search and in one of the categories, by name. */
export function pickerRows(candidates: Product[], exclude: readonly string[], q: string, categoryIds: ReadonlySet<string> | null, locale: string): Product[] {
  const typed = fold(q.trim());
  const out = new Set(exclude);
  return candidates
    .filter((p) => !out.has(p.id) && (!categoryIds || (p.category_id !== null && categoryIds.has(p.category_id))) && (!typed || fold(p.name).includes(typed) || (p.sku ? fold(p.sku).includes(typed) : false)))
    .sort(byName(locale));
}

/** A category option of the filter: a parent stands for itself and its sub-categories. */
export type CategoryOption = { id: string; label: string; ids: ReadonlySet<string> };

/** The filter's options, as the Products page lists them: each parent then its sub-categories as "Parent › Child", only those with products. */
export function categoryOptions(categories: Category[], used: ReadonlySet<string | null>): CategoryOption[] {
  return categoryTreeOf(categories).flatMap((top) => {
    const kids = top.children.filter((c) => used.has(c.id));
    if (!used.has(top.id) && !kids.length) return [];
    const parent = { id: top.id, label: top.name, ids: new Set([top.id, ...top.children.map((c) => c.id)]) };
    return [parent, ...kids.map((c) => ({ id: c.id, label: `${top.name} › ${c.name}`, ids: new Set([c.id]) }))];
  });
}

/** One row: the categories of one name (see `nameKey`), what goes in, and the top-level section of that name if any. */
export type CategoryPlan = { key: string; name: string; add: string[]; into: SectionLike | null };

/**
 * One row per category name with products not yet anywhere on this menu: a top-level section of the same name takes
 * them, else a new section does, by name. Products not on the menu whose category is missing or archived are counted,
 * not placed.
 */
export function planFromCategories(sections: SectionLike[], products: Product[], categories: Category[], locale: string): { rows: CategoryPlan[]; skipped: number } {
  const onMenu = new Set(sections.flatMap((s) => s.items));
  const active = categories.filter((c) => !c.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale));
  // The first category of a name, in that order, gives the row its name and place.
  const rowOf = new Map<string, CategoryPlan>();
  const keyOf = new Map<string, string>();
  for (const c of active) {
    const key = nameKey(c.name);
    keyOf.set(c.id, key);
    if (!rowOf.has(key)) rowOf.set(key, { key, name: tidy(c.name), add: [], into: sections.find((s) => !s.parent_id && nameKey(s.name) === key) ?? null });
  }
  let skipped = 0;
  for (const p of products.slice().sort(byName(locale))) {
    if (onMenu.has(p.id)) continue;
    const key = p.category_id ? keyOf.get(p.category_id) : undefined;
    if (key) rowOf.get(key)!.add.push(p.id);
    else skipped++;
  }
  return { rows: [...rowOf.values()].filter((r) => r.add.length), skipped };
}

/** The ticked rows applied to the sections: existing ones gain their missing products, new ones go at the end. */
export function applyPlan<T extends SectionLike>(sections: T[], rows: CategoryPlan[], ticked: Set<string>, make: (name: string, items: string[]) => T): T[] {
  const chosen = rows.filter((r) => ticked.has(r.key));
  const grown = sections.map((s) => {
    const more = chosen.filter((r) => r.into?.id === s.id).flatMap((r) => r.add);
    return more.length ? { ...s, items: [...s.items, ...more.filter((id) => !s.items.includes(id))] } : s;
  });
  return [...grown, ...chosen.filter((r) => !r.into).map((r) => make(r.name, r.add))];
}

/** A failed product load, with the way to try it again, in place of a list that would read as empty. */
function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <InlineError error={error} className="w-full" />
      <Button variant="quiet" onPress={onRetry}>
        Try again
      </Button>
    </div>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What a dialog showed when it was last open. Closing clears the state it was drawn from while it still fades out, so
 * until it is gone it keeps its last title, rows and buttons rather than flashing an empty one of another size.
 */
function useHeldWhileClosing<T>(isOpen: boolean, shown: T): T {
  const held = useRef(shown);
  if (isOpen) held.current = shown;
  return isOpen ? shown : held.current;
}

/**
 * Whether a dialog still takes input: from when it opens until close is asked for. While it fades out, what it holds is
 * a picture of its last open state, not controls: its handlers close over that state, so a second press would apply it
 * again. Each handler goes through `live`, and `closing` ends input the moment close is asked for, before the parent
 * has drawn the dialog closed: a confirm fires at most once per open and nothing done in a closing dialog reaches the
 * menu or the next open.
 */
function useLive(isOpen: boolean) {
  const live = useRef(isOpen);
  const was = useRef(isOpen);
  if (isOpen !== was.current) {
    was.current = isOpen;
    live.current = isOpen;
  }
  const guard =
    <A extends unknown[]>(fn: (...args: A) => void) =>
    (...args: A) => {
      if (live.current) fn(...args);
    };
  const closing = (fn: () => void) =>
    guard(() => {
      live.current = false;
      fn();
    });
  return [guard, closing] as const;
}

/** Held content, out of reach of the pointer, the keyboard and focus while the dialog closes; no box of its own. */
const Held = ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) => (
  <div inert={!isOpen} className="contents">
    {children}
  </div>
);

/** The checkbox's box centred on the first line of its label at any text size (the box is 16px, `size-4`). */
const boxOnFirstLine = "[&>[aria-hidden]]:mt-[calc((var(--lh-body)-var(--spacing)*4)/2)]";
/** The rows' area keeps one height, so the dialog does not move as the search or the filter changes what it lists. */
const listArea = "h-[min(50vh,420px)]";

/**
 * "+ Products" on a section: every product not yet in it, searched and filtered here, ticked and added at once, in the
 * order shown. Enter in the search adds the highlighted product straight away, as the search alone did.
 */
export function ProductPicker({
  isOpen,
  onClose,
  sectionName,
  candidates,
  isPending,
  error,
  onRetry,
  exclude,
  elsewhere,
  categories,
  onAdd,
}: {
  isOpen: boolean;
  onClose: () => void;
  sectionName: string;
  candidates: Product[];
  isPending: boolean;
  error: Error | null;
  onRetry: () => void;
  exclude: readonly string[];
  /** Products already in another section of this menu, with that section's name. */
  elsewhere: Map<string, string>;
  categories: Category[];
  onAdd: (ids: string[]) => void;
}) {
  const { locale } = useLocale();
  const [q, setQ] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [active, setActive] = useState(0);
  const listId = useId();
  const [live, closing] = useLive(isOpen);
  // Nothing is worked out while the picker is closed.
  const all = useMemo(() => (isOpen ? pickerRows(candidates, exclude, "", null, locale) : []), [isOpen, candidates, exclude, locale]);
  const usedCategories = useMemo(() => categoryOptions(categories, new Set(all.map((p) => p.category_id))), [categories, all]);
  // A filter whose category has nothing left to add (its last product just went in) goes back to all categories.
  const filterGone = categoryId !== null && !usedCategories.some((c) => c.id === categoryId);
  useEffect(() => {
    if (filterGone) setCategoryId(null);
  }, [filterGone]);
  const filter = filterGone ? null : categoryId;
  const filterIds = useMemo(() => usedCategories.find((c) => c.id === filter)?.ids ?? null, [usedCategories, filter]);
  const rows = useMemo(() => (isOpen ? pickerRows(candidates, exclude, q, filterIds, locale) : []), [isOpen, candidates, exclude, q, filterIds, locale]);
  const highlighted = q.trim() ? (rows[Math.min(active, rows.length - 1)] ?? null) : null;
  const rowId = (id: string) => `${listId}-${id}`;
  // The highlighted row stays in view as the arrow keys move it.
  useEffect(() => {
    if (highlighted) document.getElementById(rowId(highlighted.id))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rowId is derived from listId, stable
  }, [highlighted?.id]);
  // Select all speaks for the rows shown only: ticked when all of them are, part-ticked when some are.
  const tickedShown = rows.filter((p) => ticked.has(p.id)).length;
  const allShown = rows.length > 0 && tickedShown === rows.length;
  const someShown = tickedShown > 0 && !allShown;
  // In the order of the whole list, whatever was filtered when each was ticked.
  const chosen = all.filter((p) => ticked.has(p.id)).map((p) => p.id);

  // Clears its state and closes once: every later call in the same open, and any while closing, does nothing.
  const close = closing(() => {
    setQ("");
    setCategoryId(null);
    setTicked(new Set());
    setActive(0);
    onClose();
  });
  const toggle = live((id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    }),
  );
  const toggleShown = live((on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      for (const p of rows) if (on) next.add(p.id);
      else next.delete(p.id);
      return next;
    }),
  );
  const confirm = live(() => {
    if (!chosen.length) return;
    onAdd(chosen);
    close();
  });

  const shown = useHeldWhileClosing<{ title: string; footer: ReactNode; body: ReactNode }>(isOpen, {
    title: `Add products to ${sectionName}`,
    footer: (
      <>
        <Button variant="secondary" className={greyPill} onPress={close}>
          Cancel
        </Button>
        <Button variant="primary" isDisabled={!chosen.length} onPress={confirm}>
          {chosen.length ? `Add ${count(chosen.length, "product", "products")}` : "Add products"}
        </Button>
      </>
    ),
    body: (
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex flex-wrap gap-2">
          <TextField
            aria-label="Search products"
            type="search"
            value={q}
            onChange={live((v: string) => {
              setQ(v);
              setActive(0);
            })}
            placeholder="Search by name or SKU"
            autoFocus
            className="min-w-0 flex-1 basis-[220px]"
            aria-controls={rows.length ? listId : undefined}
            aria-activedescendant={highlighted ? rowId(highlighted.id) : undefined}
            onKeyDown={live((e: { key: string; preventDefault: () => void; continuePropagation: () => void }) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (rows.length) setActive((i) => (Math.min(i, rows.length - 1) + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                // A name typed: its highlighted product goes in at once, and the search clears for the next.
                if (highlighted) {
                  onAdd([highlighted.id]);
                  toggle(highlighted.id, false);
                  setQ("");
                  setActive(0);
                } else if (!q.trim()) confirm();
              } else e.continuePropagation();
            })}
          />
          {usedCategories.length ? (
            <Select
              aria-label="Category"
              className="w-full sm:w-[200px]"
              selectedKey={filter ?? "all"}
              onSelectionChange={live((k: string | null) => setCategoryId(k === "all" ? null : k))}
              items={[{ id: "all", label: "All categories" }, ...usedCategories.map((c) => ({ id: c.id, label: c.label }))]}
            />
          ) : null}
        </div>

        {error ? (
          <div className={listArea}>
            <LoadError error={error} onRetry={live(onRetry)} />
          </div>
        ) : isPending ? (
          <div className={listArea}>
            <Skeleton lines={4} />
          </div>
        ) : rows.length === 0 ? (
          <p className={cx(listArea, "flex items-center justify-center text-center text-caption text-ink-2")}>{candidates.length === 0 ? "No products yet." : all.length === 0 ? "Every product is already in this section." : q.trim() ? `No products match “${q.trim()}”.` : "No products in this category."}</p>
        ) : (
          <div className={cx(listArea, "flex flex-col")}>
            <div className="hairline-b px-1">
              <Checkbox
                isSelected={allShown}
                isIndeterminate={someShown}
                onChange={() => toggleShown(!allShown)}
                className={cx(
                  boxOnFirstLine,
                  "[&[data-indeterminate]>[aria-hidden]]:border-primary [&[data-indeterminate]>[aria-hidden]]:after:h-0.5 [&[data-indeterminate]>[aria-hidden]]:after:w-2 [&[data-indeterminate]>[aria-hidden]]:after:rounded-full [&[data-indeterminate]>[aria-hidden]]:after:bg-primary [&[data-indeterminate]>[aria-hidden]]:after:content-[''] [&[data-indeterminate]>[aria-hidden]>svg]:hidden",
                )}
              >
                Select all
              </Checkbox>
            </div>
            <ul id={listId} aria-label="Products" className="min-h-0 flex-1 overflow-auto">
              {rows.map((p) => (
                <li key={p.id} id={rowId(p.id)} aria-current={p.id === highlighted?.id ? "true" : undefined} className={cx("flex items-baseline gap-3 rounded-tile px-1 hairline-b last:border-b-0", p.id === highlighted?.id && "bg-surface-3")}>
                  <Checkbox isSelected={ticked.has(p.id)} onChange={(on) => toggle(p.id, on)} className={cx(boxOnFirstLine, "min-w-0 flex-1")}>
                    <span className="[overflow-wrap:anywhere]">{p.name}</span>
                    {p.sku ? <span className="ml-2 text-caption text-ink-2 tabular">{p.sku}</span> : null}
                    {elsewhere.get(p.id) ? <span className="ml-2 text-caption text-ink-3">In {elsewhere.get(p.id)}</span> : null}
                  </Checkbox>
                  <Money cents={p.price} className="shrink-0 text-ink-2" />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    ),
  });

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => !open && close()} title={shown.title} className="max-w-[560px]" footer={<Held isOpen={isOpen}>{shown.footer}</Held>}>
      <Held isOpen={isOpen}>{shown.body}</Held>
    </Dialog>
  );
}

/** "Add sections from categories": the categories with products to add, all ticked, then one section each. */
export function FromCategories({
  isOpen,
  onClose,
  plan,
  isPending,
  error,
  onRetry,
  onApply,
}: {
  isOpen: boolean;
  onClose: () => void;
  plan: { rows: CategoryPlan[]; skipped: number };
  isPending: boolean;
  error: Error | null;
  onRetry: () => void;
  onApply: (ticked: Set<string>) => void;
}) {
  // Unticked ones are kept here: everything else is ticked, including categories that appear while it is open.
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const ticked = new Set(plan.rows.map((r) => r.key).filter((id) => !unticked.has(id)));
  const [live, closing] = useLive(isOpen);
  // As in the picker: once close is asked for, nothing here acts again until the next open.
  const close = closing(() => {
    setUnticked(new Set());
    onClose();
  });
  const toggle = live((id: string, on: boolean) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    }),
  );
  const apply = live(() => {
    onApply(ticked);
    close();
  });

  const shown = useHeldWhileClosing<{ footer: ReactNode; body: ReactNode }>(isOpen, {
    footer: (
      <>
        <Button variant="secondary" className={greyPill} onPress={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          isDisabled={ticked.size === 0 || Boolean(error)}
          onPress={apply}
        >
          Add sections
        </Button>
      </>
    ),
    body: (
      <div className="flex flex-col gap-3 pt-1">
        {error ? (
          <LoadError error={error} onRetry={live(onRetry)} />
        ) : isPending ? (
          <Skeleton lines={4} />
        ) : plan.rows.length === 0 ? (
          <p className="text-caption text-ink-2">Every product with a category is already on this menu.</p>
        ) : (
          <ul aria-label="Categories" className="max-h-[min(50vh,420px)] overflow-auto">
            {plan.rows.map((r) => (
              <li key={r.key} className="flex items-baseline gap-3 px-1 hairline-b last:border-b-0">
                <Checkbox isSelected={ticked.has(r.key)} onChange={(on) => toggle(r.key, on)} className={cx(boxOnFirstLine, "min-w-0 flex-1")}>
                  <span className="[overflow-wrap:anywhere]">{r.name}</span>
                </Checkbox>
                <span className="shrink-0 text-caption text-ink-2 tabular">{count(r.add.length, "product", "products")}</span>
              </li>
            ))}
          </ul>
        )}
        {!isPending && !error && plan.skipped ? <p className="text-caption text-ink-2">{count(plan.skipped, "product has", "products have")} no active category and {plan.skipped === 1 ? "is" : "are"} skipped.</p> : null}
      </div>
    ),
  });

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => !open && close()} title="Add sections from categories" footer={<Held isOpen={isOpen}>{shown.footer}</Held>}>
      <Held isOpen={isOpen}>{shown.body}</Held>
    </Dialog>
  );
}
