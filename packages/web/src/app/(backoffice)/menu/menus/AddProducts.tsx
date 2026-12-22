"use client";

import { Button, Checkbox, Dialog, Money, Select, Skeleton, TextField, cx, useLocale } from "@sail/ui";
import { useMemo, useState } from "react";
import { greyPill } from "@/components/office/parts";
import type { Category, Product } from "@/lib/api/types";

/** The parts of a section of the menu's draft that adding products reads and changes. */
type SectionLike = { id: string; name: string; parent_id: string | null; items: string[] };

/** What a menu of this brand may list: its own and the all-brands products, not archived, not components. */
export const menuProducts = (all: Product[], brandId: string): Product[] => all.filter((p) => !p.archived && p.kind === "product" && (p.brand_id === null || p.brand_id === brandId));

const byName = (locale: string) => (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, locale);

/** Case and accents ignored, as the register's own search does: "cafe" finds "Café". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The rows the picker shows: not already in the section, matching the search and the category, by name. */
export function pickerRows(candidates: Product[], exclude: string[], q: string, categoryId: string | null, locale: string): Product[] {
  const typed = fold(q.trim());
  return candidates
    .filter((p) => !exclude.includes(p.id) && (!categoryId || p.category_id === categoryId) && (!typed || fold(p.name).includes(typed) || (p.sku ? fold(p.sku).includes(typed) : false)))
    .sort(byName(locale));
}

export type CategoryPlan = { category: Category; add: string[]; into: SectionLike | null };

/**
 * One row per category with products to add: a top-level section of the same name gets only what it lacks, else a
 * new section takes them all, by name. Products with no category (or one no longer listed) are counted, not placed.
 */
export function planFromCategories(sections: SectionLike[], products: Product[], categories: Category[], locale: string): { rows: CategoryPlan[]; uncategorised: number } {
  const known = new Map(categories.map((c) => [c.id, c] as const));
  const inCategory = new Map<string, Product[]>();
  let uncategorised = 0;
  for (const p of products) {
    if (!p.category_id || !known.has(p.category_id)) uncategorised++;
    else inCategory.set(p.category_id, [...(inCategory.get(p.category_id) ?? []), p]);
  }
  const key = (s: string) => s.trim().toLocaleLowerCase(locale);
  const rows: CategoryPlan[] = [];
  for (const category of categories.slice().sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale))) {
    const into = sections.find((s) => !s.parent_id && key(s.name) === key(category.name)) ?? null;
    const add = (inCategory.get(category.id) ?? [])
      .slice()
      .sort(byName(locale))
      .map((p) => p.id)
      .filter((id) => !into?.items.includes(id));
    if (add.length) rows.push({ category, add, into });
  }
  return { rows, uncategorised };
}

/** The ticked rows applied to the sections: existing ones gain their missing products, new ones go at the end. */
export function applyPlan<T extends SectionLike>(sections: T[], rows: CategoryPlan[], ticked: Set<string>, make: (name: string, items: string[]) => T): T[] {
  const chosen = rows.filter((r) => ticked.has(r.category.id));
  const grown = sections.map((s) => {
    const more = chosen.filter((r) => r.into?.id === s.id).flatMap((r) => r.add);
    return more.length ? { ...s, items: [...s.items, ...more.filter((id) => !s.items.includes(id))] } : s;
  });
  return [...grown, ...chosen.filter((r) => !r.into).map((r) => make(r.category.name, r.add))];
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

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
  exclude: string[];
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
  const all = useMemo(() => pickerRows(candidates, exclude, "", null, locale), [candidates, exclude, locale]);
  const rows = useMemo(() => pickerRows(candidates, exclude, q, categoryId, locale), [candidates, exclude, q, categoryId, locale]);
  const usedCategories = useMemo(() => categories.filter((c) => all.some((p) => p.category_id === c.id)), [categories, all]);
  const highlighted = q.trim() ? (rows[Math.min(active, rows.length - 1)] ?? null) : null;
  const allShown = rows.length > 0 && rows.every((p) => ticked.has(p.id));
  // In the order of the whole list, whatever was filtered when each was ticked.
  const chosen = all.filter((p) => ticked.has(p.id)).map((p) => p.id);

  const close = () => {
    setQ("");
    setCategoryId(null);
    setTicked(new Set());
    setActive(0);
    onClose();
  };
  const toggle = (id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const toggleShown = (on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      for (const p of rows) if (on) next.add(p.id);
      else next.delete(p.id);
      return next;
    });
  const confirm = () => {
    if (!chosen.length) return;
    onAdd(chosen);
    close();
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      title={`Add products to ${sectionName}`}
      className="max-w-[560px]"
      footer={
        <>
          <Button variant="secondary" className={greyPill} onPress={close}>
            Cancel
          </Button>
          <Button variant="primary" isDisabled={!chosen.length} onPress={confirm}>
            {chosen.length ? `Add ${count(chosen.length, "product", "products")}` : "Add products"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex flex-wrap gap-2">
          <TextField
            aria-label="Search products"
            type="search"
            value={q}
            onChange={(v) => {
              setQ(v);
              setActive(0);
            }}
            placeholder="Search by name or SKU"
            autoFocus
            className="min-w-0 flex-1 basis-[220px]"
            onKeyDown={(e) => {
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
            }}
          />
          {usedCategories.length ? (
            <Select
              aria-label="Category"
              className="w-full sm:w-[200px]"
              selectedKey={categoryId ?? "all"}
              onSelectionChange={(k) => setCategoryId(k === "all" ? null : k)}
              items={[{ id: "all", label: "All categories" }, ...usedCategories.map((c) => ({ id: c.id, label: c.name }))]}
            />
          ) : null}
        </div>

        {isPending ? (
          <Skeleton lines={4} />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-caption text-ink-2">{candidates.length === 0 ? "No products yet." : all.length === 0 ? "Every product is already in this section." : q.trim() ? `No products match “${q.trim()}”.` : "No products in this category."}</p>
        ) : (
          <div className="flex flex-col">
            <div className="hairline-b px-1">
              <Checkbox isSelected={allShown} onChange={toggleShown}>
                Select all
              </Checkbox>
            </div>
            <ul aria-label="Products" className="max-h-[min(50vh,420px)] overflow-auto">
              {rows.map((p) => (
                <li key={p.id} className={cx("flex items-baseline gap-3 rounded-tile px-1 hairline-b last:border-b-0", p.id === highlighted?.id && "bg-surface-2")}>
                  <Checkbox isSelected={ticked.has(p.id)} onChange={(on) => toggle(p.id, on)} className="min-w-0 flex-1">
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
    </Dialog>
  );
}

/** "Add sections from categories": the categories with products to add, all ticked, then one section each. */
export function FromCategories({
  isOpen,
  onClose,
  plan,
  isPending,
  onApply,
}: {
  isOpen: boolean;
  onClose: () => void;
  plan: { rows: CategoryPlan[]; uncategorised: number };
  isPending: boolean;
  onApply: (ticked: Set<string>) => void;
}) {
  // Unticked ones are kept here: everything else is ticked, including categories that appear while it is open.
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const ticked = new Set(plan.rows.map((r) => r.category.id).filter((id) => !unticked.has(id)));
  const close = () => {
    setUnticked(new Set());
    onClose();
  };
  const toggle = (id: string, on: boolean) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      title="Add sections from categories"
      footer={
        <>
          <Button variant="secondary" className={greyPill} onPress={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            isDisabled={ticked.size === 0}
            onPress={() => {
              onApply(ticked);
              close();
            }}
          >
            Add sections
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        {isPending ? (
          <Skeleton lines={4} />
        ) : plan.rows.length === 0 ? (
          <p className="text-caption text-ink-2">Every category&apos;s products are already in a section of its name.</p>
        ) : (
          <ul aria-label="Categories" className="max-h-[min(50vh,420px)] overflow-auto">
            {plan.rows.map((r) => (
              <li key={r.category.id} className="flex items-baseline gap-3 px-1 hairline-b last:border-b-0">
                <Checkbox isSelected={ticked.has(r.category.id)} onChange={(on) => toggle(r.category.id, on)} className="min-w-0 flex-1">
                  <span className="[overflow-wrap:anywhere]">{r.category.name}</span>
                </Checkbox>
                <span className="shrink-0 text-caption text-ink-2 tabular">{r.add.length}</span>
              </li>
            ))}
          </ul>
        )}
        {!isPending && plan.uncategorised ? <p className="text-caption text-ink-2">{count(plan.uncategorised, "product has", "products have")} no category and {plan.uncategorised === 1 ? "is" : "are"} skipped.</p> : null}
      </div>
    </Dialog>
  );
}
