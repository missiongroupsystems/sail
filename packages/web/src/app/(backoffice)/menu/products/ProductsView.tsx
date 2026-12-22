"use client";

import { Badge, Button, DataTable, EmptyState, InlineError, Money, MultiSelect, Pill, Select, Switch, TextField, ProductPhoto, type DataTableColumn } from "@sail/ui";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@sail/ui";
import { idempotencyKey, req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import { CellWithLogo, Quiet } from "@/components/office/parts";
import type { Brand, Category, Product, ProductPage } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useFollowsScope, useScope } from "@/components/ScopeState";
import { keys } from "@/lib/query";
import { keepWithinBrand } from "@/lib/outlet-placeholder";
import { BulkPriceSheet } from "./BulkPriceSheet";
import { ProductSheet, type ProductSheetState } from "./ProductSheet";
import { useCan } from "@/lib/can";
import { useConfirm } from "@/components/backoffice/Confirm";
import { photoSrc } from "@/lib/photo-file";
import { plural } from "@sail/shared";

const ANY = "__any__";
const PAGE = 50;

type Filters = { q?: string; brand_id?: string; category_id?: string; tag?: string; kind?: "product" | "component"; include_archived?: "true" | "false" };

/** "Parent › Child" labels for the two-level category tree. */
export function categoryLabels(categories: Category[]): Map<string, string> {
  const byId = new Map(categories.map((c) => [c.id, c] as const));
  return new Map(
    categories.map((c) => {
      const parent = c.parent_id ? byId.get(c.parent_id) : null;
      return [c.id, parent ? `${parent.name} › ${c.name}` : c.name] as const;
    }),
  );
}

/** The live categories as the filter lists them: each top-level category with its sub-categories under it. */
export type CategoryNode = { id: string; name: string; children: { id: string; name: string }[] };

export function categoryTreeOf(categories: Category[]): CategoryNode[] {
  const live = categories.filter((c) => !c.archived);
  const labels = categoryLabels(categories);
  // A sub-category whose parent is archived stands at the top, under its full name.
  const tops = live.filter((c) => !c.parent_id || !live.some((p) => p.id === c.parent_id));
  return tops.map((top) => ({
    id: top.id,
    name: labels.get(top.id) ?? top.name,
    children: live.filter((c) => c.parent_id === top.id).map((c) => ({ id: c.id, name: c.name })),
  }));
}

export type CategorySelection = {
  /** What is asked for: a fully ticked parent's own id (the server takes in its sub-categories), else the ticked sub-categories. */
  ids: string[];
  /** Each row's box. */
  checked: Map<string, boolean | "mixed">;
  /** The trigger's text. */
  label: string;
};

/**
 * The category filter as a tree of checkboxes. `chosen` is the last `ids`, kept as asked for; `toggle` is a row just
 * pressed. Only a press changes what is asked for: ticking a parent asks for it whole (its own id), unticking one of
 * its sub-categories asks for the rest, and ticking the last unticked one asks for the parent again. A new list of
 * categories never does: ids no longer in it (archived) drop out, nothing else changes. So a parent is shown ticked
 * only while its own id is asked for; its sub-categories all ticked one by one (one archived since) show the dash.
 */
export function categorySelection(tree: CategoryNode[], chosen: readonly string[], toggle?: string): CategorySelection {
  const on = new Set(chosen);
  if (toggle) {
    const parent = tree.find((t) => t.id === toggle);
    const top = parent ?? tree.find((t) => t.children.some((c) => c.id === toggle));
    const kids = top ? top.children.map((c) => c.id) : [];
    if (parent) {
      // A parent pressed: whole if it was not (partly ticked or not at all), else nothing under it.
      const whole = on.has(parent.id);
      for (const id of kids) on.delete(id);
      if (whole) on.delete(parent.id);
      else on.add(parent.id);
    } else if (top && on.has(top.id)) {
      // A sub-category of a whole parent unticked: the rest of it, one by one.
      on.delete(top.id);
      for (const id of kids) if (id !== toggle) on.add(id);
    } else if (on.has(toggle)) {
      on.delete(toggle);
    } else {
      on.add(toggle);
      // The user ticked the last unticked one: the parent whole.
      if (top && kids.every((id) => on.has(id))) {
        for (const id of kids) on.delete(id);
        on.add(top.id);
      }
    }
  }
  const ids: string[] = [];
  const checked = new Map<string, boolean | "mixed">();
  const names: string[] = [];
  for (const top of tree) {
    if (on.has(top.id)) {
      // Whole: every sub-category under it ticked, those added since too.
      checked.set(top.id, true);
      for (const c of top.children) checked.set(c.id, true);
      ids.push(top.id);
      names.push(top.name);
      continue;
    }
    const ticked = top.children.filter((c) => on.has(c.id));
    checked.set(top.id, ticked.length ? "mixed" : false);
    for (const c of top.children) checked.set(c.id, on.has(c.id));
    for (const c of ticked) {
      ids.push(c.id);
      names.push(`${top.name} › ${c.name}`);
    }
  }
  const label = ids.length === 0 ? "All categories" : ids.length === 1 ? names[0]! : plural(ids.length, "category", "categories");
  return { ids, checked, label };
}

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function ProductsView({ initialPage, categories, brands, scope: rendered }: { initialPage: ProductPage; categories: Category[]; brands: Brand[]; scope: Scope }) {
  // The brand chosen in this tab; the first page the server read is used only when it is that brand's.
  const scope = useScope(rendered);
  useFollowsScope();
  const canCreate = useCan("products.create");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  // The brand in scope, on the press: a copy kept in state would still ask for the previous brand's list for a render.
  const brandId = scope.brandId;
  const [chosenCategories, setChosenCategories] = useState<string[]>([]);
  const [kind, setKind] = useState<"product" | "component" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<ProductSheetState>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Map<string, Product>>(new Map());
  const [bulkOpen, setBulkOpen] = useState(false);
  const canArchive = useCan("products.bulk_archive");
  const confirm = useConfirm();
  const qc = useQueryClient();
  const endSelecting = () => {
    setSelecting(false);
    setSelected(new Map());
    // A failed archive's error belongs to that selection: it goes with it.
    archive.reset();
  };
  const archive = useMutation<{ data: { archived: number } }, ApiError, string[]>({
    mutationFn: (ids) => req(api.POST("/v1/products/bulk-archive", { body: { product_ids: ids }, headers: { "Idempotency-Key": idempotencyKey() } })),
    onSuccess: async () => {
      endSelecting();
      await qc.invalidateQueries({ queryKey: ["products"] });
    },
  });

  const dq = useDebounced(q.trim());
  const dtag = useDebounced(tag.trim());
  const categoryTree = useMemo(() => categoryTreeOf(categories), [categories]);
  const categoryFilter = useMemo(() => categorySelection(categoryTree, chosenCategories), [categoryTree, chosenCategories]);
  // A category archived while ticked leaves the choice when the list comes back without it, so it never comes back ticked.
  const [seenTree, setSeenTree] = useState(categoryTree);
  if (seenTree !== categoryTree) {
    setSeenTree(categoryTree);
    setChosenCategories(categoryFilter.ids);
  }
  const filters: Filters = useMemo(
    () => ({
      q: dq || undefined,
      brand_id: brandId ?? undefined,
      // Several go as one comma-separated parameter, sorted so the same choice is the same query.
      category_id: categoryFilter.ids.length ? [...categoryFilter.ids].sort().join(",") : undefined,
      tag: dtag || undefined,
      kind: kind ?? undefined,
      include_archived: showArchived ? "true" : undefined,
    }),
    [dq, brandId, categoryFilter.ids, dtag, kind, showArchived],
  );
  const isInitial = !filters.q && !filters.category_id && !filters.tag && !filters.kind && !filters.include_archived && (filters.brand_id ?? null) === (rendered.brandId ?? null);

  const pages = useInfiniteQuery({
    queryKey: keys.products(filters),
    queryFn: ({ pageParam }) => req(api.GET("/v1/products", { params: { query: { ...filters, limit: PAGE, cursor: pageParam } } })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepWithinBrand(brandId),
    initialData: isInitial ? { pages: [initialPage], pageParams: [undefined] } : undefined,
  });

  const rows = pages.data?.pages.flatMap((p) => p.data) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const catLabel = useMemo(() => categoryLabels(categories), [categories]);
  const brandOf = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const categoryItems = useMemo(
    () => categoryTree.flatMap((top) => [{ id: top.id, label: top.name, checked: categoryFilter.checked.get(top.id) ?? false }, ...top.children.map((c) => ({ id: c.id, label: c.name, indent: true, checked: categoryFilter.checked.get(c.id) ?? false }))]),
    [categoryTree, categoryFilter],
  );
  // Once any row has a photo, every row keeps the thumbnail's room (a placeholder where it has none), so the names stay in one line.
  const withPhotos = rows.some((p) => p.image);

  // Products already archived are left out of an archive: they are counted and sent only when live.
  const archivable = Array.from(selected.values()).filter((p) => !p.archived);

  const toggle = (p: Product) => {
    archive.reset();
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(p.id)) next.delete(p.id);
      else next.set(p.id, p);
      return next;
    });
  };

  const columns: DataTableColumn<Product>[] = [
    ...(selecting
      ? [
          {
            key: "selected",
            header: "",
            width: 44,
            render: (p: Product) => (
              <span aria-label={selected.has(p.id) ? "Selected" : "Not selected"} className={`inline-flex size-5 items-center justify-center rounded-[5px] hairline ${selected.has(p.id) ? "bg-primary text-on-primary" : "bg-surface"}`}>
                {selected.has(p.id) ? <Icon icon={Check} size={14} /> : null}
              </span>
            ),
          } satisfies DataTableColumn<Product>,
        ]
      : []),
    {
      key: "name",
      header: "Name",
      isRowHeader: true,
      sortable: true,
      width: "2fr",
      // The columns keep their widths (steadyColumns), so a long name wraps inside its own instead of running over SKU.
      className: "whitespace-normal!",
      // A pill marks the exception only: a Component among products, an archived row when archived ones are shown.
      render: (p) => (
        <span className="flex items-center gap-3">
          {withPhotos ? <ProductPhoto src={p.image ? photoSrc(p.image.url) : null} size={36} className="size-9 rounded-[8px]" /> : null}
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{p.name}</span>
            {p.kind === "component" ? (
              <Pill size="sm" tone="seated">
                Component
              </Pill>
            ) : null}
            {p.archived ? (
              <Pill size="sm" tone="neutral">
                Archived
              </Pill>
            ) : null}
          </span>
        </span>
      ),
    },
    { key: "sku", header: "SKU", sortable: true, width: 130, render: (p) => <span className="text-ink-2 tabular break-words">{p.sku ?? "—"}</span> },
    { key: "category_id", header: "Category", sortable: true, width: "1fr", sortValue: (p) => (p.category_id ? catLabel.get(p.category_id) ?? "" : ""), render: (p) => <Quiet>{p.category_id ? catLabel.get(p.category_id) ?? "—" : "—"}</Quiet> },
    // One brand would read "Shared" on every row: the column shows only when there is a brand to tell apart.
    ...(brands.length > 1
      ? [
          {
            key: "brand_id",
            header: "Brand",
            hideBelow: "xl",
            sortable: true,
            // Room for the logo and a usual brand name; a longer one truncates, with its full name on hover.
            width: 180,
            sortValue: (p: Product) => (p.brand_id ? brandOf.get(p.brand_id)?.name ?? "" : ""),
            render: (p: Product) => <Quiet className="whitespace-nowrap">{p.brand_id ? <CellWithLogo logo={brandOf.get(p.brand_id)?.logo_url}>{brandOf.get(p.brand_id)?.name ?? "—"}</CellWithLogo> : "Shared"}</Quiet>,
          } satisfies DataTableColumn<Product>,
        ]
      : []),
    {
      key: "tags",
      header: "Tags",
      width: "1fr",
      render: (p) => (
        <span className="flex flex-wrap gap-1">
          {p.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
          {p.has_deposit ? <Badge tone="seated">Deposit</Badge> : null}
          {p.open_price ? <Badge tone="sent">Open price</Badge> : null}
        </span>
      ),
    },
    {
      key: "price",
      header: "Price",
      numeric: true,
      sortable: true,
      width: 120,
      render: (p) => (
        <span className="inline-flex flex-col items-end">
          <Money cents={p.price} />
          {Object.keys(p.prices_by_order_type).length ? <span className="text-[12px] text-ink-3">+{Object.keys(p.prices_by_order_type).length} by order type</span> : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <TextField size="sm" aria-label="Search products" type="search" value={q} onChange={setQ} placeholder="Search name or SKU" className="w-full sm:w-[150px] xl:w-[180px]" />
        {/* No brand filter here: the list is the brand in the scope picker, with the products every brand shares. */}
        {/* One width for every label, so nothing to its right moves when the choice changes. */}
        <MultiSelect
          aria-label="Category"
          className="w-[150px] xl:w-[180px]"
          text={categoryFilter.label}
          items={categoryItems}
          onToggle={(id) => setChosenCategories((prev) => categorySelection(categoryTree, prev, id).ids)}
          onClear={() => setChosenCategories([])}
        />
        <Select
          aria-label="Kind"
          variant="toolbar" size="sm"
          selectedKey={kind ?? ANY}
          onSelectionChange={(k) => setKind(k === ANY || k === null ? null : (k as "product" | "component"))}
          items={[
            { id: ANY, label: "All kinds" },
            { id: "product", label: "Products only" },
            { id: "component", label: "Components only", description: "Modifier options and parts of other items." },
          ]}
        />
        <TextField size="sm" aria-label="Tag" value={tag} onChange={setTag} placeholder="Tag" className="w-[80px] xl:w-[96px]" />
        {/* "Archived" alone below 1280px keeps Select and Add product on the row at 1024. */}
        <Switch isSelected={showArchived} onChange={setShowArchived} aria-label="Show archived" className="min-h-11 py-0">
          <span className="xl:hidden">Archived</span>
          <span className="max-xl:hidden">Show archived</span>
        </Switch>
        <div className="ml-auto flex items-center gap-2">
          {selecting ? (
            <>
              <Button size="sm" variant="quiet" onPress={endSelecting}>
                Done selecting
              </Button>
              {canArchive.ok ? (
                <Button
                  size="sm"
                  isDisabled={archivable.length === 0}
                  isPending={archive.isPending}
                  onPress={() => {
                    const ids = archivable.map((p) => p.id);
                    const n = ids.length;
                    confirm.ask({ title: `Archive ${n} ${n === 1 ? "product" : "products"}?`, body: "They stop showing on the POS and the guest menu at once. Past orders and reports keep them. You can restore each one later.", confirmLabel: `Archive ${n} ${n === 1 ? "product" : "products"}`, cancelLabel: "Keep them", onConfirm: () => archive.mutate(ids) });
                  }}
                >
                  Archive {archivable.length}
                </Button>
              ) : null}
              <Button size="sm" variant="primary" isDisabled={selected.size === 0} onPress={() => setBulkOpen(true)}>
                Set prices for {selected.size}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" onPress={() => setSelecting(true)}>Select</Button>
              {canCreate.ok ? (
                <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
                Add product
              </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      <DataTable
        aria-label="Products"
        steadyColumns
        columns={columns}
        rows={rows}
        rowKey={(p) => p.id}
        isLoading={pages.isPending}
        className={pages.isPlaceholderData ? "opacity-60" : undefined}
        onRowAction={(p) => (selecting ? toggle(p) : setSheet({ mode: "edit", product: p }))}
        rowClassName={(p) => (p.archived ? "text-ink-2" : undefined)}
        emptyState={<EmptyState variant="centred" title="No products match" hint={rows.length === 0 && total === 0 && isInitial ? "Select Add product, or import a legacy export under Import. A product reaches the POS once it is in a section of a menu (Menu › Menus & sections) and that menu is linked in Settings › Channels." : "Widen the filters or clear the search."} />}
      />
      <InlineError error={archive.error ?? pages.error} className="mt-4" />

      <div className="mt-4 flex items-center gap-4">
        {pages.hasNextPage ? (
          <Button onPress={() => pages.fetchNextPage()} isPending={pages.isFetchingNextPage}>
            Show more
          </Button>
        ) : null}
        {/* No count line for an empty list: the table already says nothing matches (A P20). Sorting orders the rows shown. */}
        {total > 0 ? (
          <span className="text-[13px] text-ink-2 tabular">
            {rows.length === total ? `${total} ${total === 1 ? "product" : "products"}` : `${rows.length} of ${total} products shown${pages.hasNextPage ? ": a sort orders these" : ""}`}
          </span>
        ) : null}
      </div>

      <ProductSheet state={sheet} onClose={() => setSheet(null)} categories={categories} brands={brands} />
      <BulkPriceSheet
        isOpen={bulkOpen}
        products={Array.from(selected.values())}
        onClose={() => setBulkOpen(false)}
        onSaved={() => {
          setBulkOpen(false);
          endSelecting();
        }}
      />
      {confirm.dialog}
    </>
  );
}
