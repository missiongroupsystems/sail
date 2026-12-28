"use client";

import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type KeyboardSensorProps, type DragEndEvent, type DraggableAttributes } from "@dnd-kit/core";
import { unsavedChanges } from "@/lib/unsaved";
import type { SyntheticListenerMap } from "@dnd-kit/core/dist/hooks/utilities";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Badge, Button, Dialog, EmptyState, Icon, InlineError, Menu as ActionMenu, MenuItem, MenuSeparator, MenuTrigger, Money, Select, Skeleton, Switch, TextField, useLocale, Pill } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, GripVertical, Pencil, Plus, X } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConfirm } from "@/components/backoffice/Confirm";
import { BrandChoice } from "@/components/backoffice/OutletChoice";
import { Warnings } from "@/components/backoffice/Warnings";
import { useAllProducts } from "@/components/backoffice/products";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, Category, Menu, MenuSection, MenuSectionInput, MenuSummary, Product } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useFollowsScope, useScope } from "@/components/ScopeState";
import { keys } from "@/lib/query";
import { greyPill } from "@/components/office/parts";
import { useCan } from "@/lib/can";
import { useFreshErrors } from "@/lib/fresh-errors";
import { SectionCourseSelect } from "@/components/backoffice/CourseList";
import { coursePick, defaultCoursePatch, inheritedCourseName } from "@/components/backoffice/courses";
import { useCourseNames } from "@/components/backoffice/use-course-names";
import { ProductSheet, type ProductSheetState } from "../products/ProductSheet";
import { applyPlan, FromCategories, menuProducts, planFromCategories, ProductPicker } from "./AddProducts";

/**
 * Local editing shape: one level of sub-sections, items in order. `stored_course` is the default course as read;
 * `course` is the picker's choice once touched (absent until then).
 */
type Draft = { id: string; name: string; parent_id: string | null; items: string[]; stored_course: number | null; course?: string };

export function toDraft(sections: MenuSection[], locale: string): Draft[] {
  return sections
    .slice()
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale))
    .map((s) => ({ id: s.id, name: s.name, parent_id: s.parent_id, items: s.items.slice().sort((a, b) => a.sort - b.sort).map((i) => i.product_id), stored_course: s.default_course_no ?? null }));
}

/**
 * A section's default course goes in the body only once its picker was touched: one saved as it was keeps what is
 * stored. Once touched it is sent as picked, so a stored course beyond the list can be cleared.
 */
const courseOf = (d: Draft) => defaultCoursePatch(d.course);
/** What a section's picker shows: the choice once touched, else the stored course. */
const coursePickOf = (d: Draft, names: string[]) => d.course ?? coursePick(d.stored_course, names);

/** A section's course picked: it is touched from now on, so it is sent even if it reads as before. */
export const withCourse = (drafts: Draft[], id: string, course: string): Draft[] => drafts.map((d) => (d.id === id ? { ...d, course } : d));

export function toInput(drafts: Draft[]): MenuSectionInput[] {
  const tops = drafts.filter((d) => !d.parent_id);
  const out: MenuSectionInput[] = [];
  tops.forEach((t, i) => {
    out.push({ id: t.id, name: t.name, parent_id: null, sort: i, items: t.items.map((product_id, j) => ({ product_id, sort: j })), ...courseOf(t) });
    drafts
      .filter((d) => d.parent_id === t.id)
      .forEach((c, j) => out.push({ id: c.id, name: c.name, parent_id: t.id, sort: j, items: c.items.map((product_id, k) => ({ product_id, sort: k })), ...courseOf(c) }));
  });
  return out;
}

/** Set while the open menu has changes not yet saved; switching menu or brand asks first (E-L4). */
const unsavedMenu = { current: false };
const LEAVE_UNSAVED = "This menu has changes that are not saved. Leave without saving them?";
const leaveOk = () => !unsavedMenu.current || window.confirm(LEAVE_UNSAVED);

export function MenusView({ initialMenus, brands, categories, scope: rendered }: { initialMenus: MenuSummary[]; brands: Brand[]; categories: Category[]; scope: Scope }) {
  const scope = useScope(rendered);
  useFollowsScope();
  const canCreate = useCan("menus.create");
  const qc = useQueryClient();
  const [brandId, setBrandId] = useState<string | null>(scope.brandId ?? brands[0]?.id ?? null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  useEffect(() => {
    if (scope.brandId) setBrandId(scope.brandId);
  }, [scope.brandId]);

  const menus = useQuery({
    queryKey: keys.menus(null),
    queryFn: () => req(api.GET("/v1/menus", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    initialData: initialMenus,
  });
  const forBrand = menus.data.filter((m) => m.brand_id === brandId && (showArchived || !m.archived));
  const current = forBrand.find((m) => m.id === menuId) ?? forBrand[0] ?? null;

  const create = useMutation<{ data: Menu }, ApiError, string>({
    mutationFn: (name) => req(api.POST("/v1/menus", { body: { brand_id: brandId!, name, sections: [] } })),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["menus"] });
      setMenuId(r.data.id);
      setAdding(false);
      setNewName("");
    },
  });
  // Cancel leaves nothing behind: the next New menu opens empty, with no earlier refusal (T2 bug 4).
  const closeAdding = () => {
    setAdding(false);
    setNewName("");
  };
  useFreshErrors(adding, newName, create);
  // A second menu of one name is allowed but said, as on the product sheet.
  const sameName = newName.trim() ? (menus.data.find((m) => m.brand_id === brandId && m.name.trim().toLowerCase() === newName.trim().toLowerCase())?.name ?? null) : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <BrandChoice brands={brands} scope={scope} brandId={brandId} onChange={(id) => { if (!leaveOk()) return; setBrandId(id); setMenuId(null); }} />
        <Select
          aria-label="Menu"
          variant="toolbar" size="sm"
          selectedKey={current?.id ?? null}
          onSelectionChange={(id) => (id !== current?.id && !leaveOk() ? undefined : setMenuId(id))}
          placeholder={forBrand.length ? "Choose a menu" : "No menus for this brand"}
          items={forBrand.map((m) => ({ id: m.id, label: m.name, description: m.archived ? "Archived" : undefined }))}
          isDisabled={forBrand.length === 0}
        />
        <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
          Show archived
        </Switch>
        {canCreate.ok ? (
          <Button size="sm" className="ml-auto" variant={current ? undefined : "primary"} onPress={() => setAdding(true)} isDisabled={!brandId}>
            Add menu
          </Button>
        ) : null}
      </div>

      {!brandId ? (
        <EmptyState title="No brand yet" hint="Menus belong to a brand. Add a brand under Settings first." />
      ) : current ? (
        <MenuEditor key={current.id} summary={current} brands={brands} categories={categories} />
      ) : (
        <EmptyState title="No menus for this brand" hint={`${canCreate.ok ? "Select Add menu. " : ""}A menu has sections (and one level of sub-sections) with products in order.`} />
      )}

      <Dialog
        isOpen={adding}
        onOpenChange={(open) => !open && closeAdding()}
        title="New menu"
        footer={
          <>
            <Button variant="secondary" className={greyPill} onPress={closeAdding}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={!newName.trim()} isPending={create.isPending} onPress={() => create.mutate(newName.trim())}>
              Add menu
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 pt-2">
          <TextField label="Name" value={newName} onChange={setNewName} placeholder="All day" autoFocus description={sameName ? `This brand already has a menu called ${sameName}. Two of one name look the same in the list above.` : undefined} onKeyDown={(e) => e.key === "Enter" && newName.trim() && !create.isPending && create.mutate(newName.trim())} />
          <InlineError error={create.error} />
        </div>
      </Dialog>
    </>
  );
}

/**
 * The menu's Archive or Restore item. The two are keyed apart: the menu's collection refuses an item whose id changes
 * under it, and Restore changed it while the menu was still closing, which took the whole page down (T2 bug 2).
 */
export const archiveItem = (archived: boolean) =>
  archived ? (
    <MenuItem key="restore" id="restore">
      Restore menu
    </MenuItem>
  ) : (
    <MenuItem key="archive" id="archive" tone="destructive">
      Archive menu
    </MenuItem>
  );

/** Stable empties for the closed picker, so its memoised lists are not worked out again on every render. */
const NONE: readonly string[] = [];
const NOWHERE = new Map<string, string>();

function MenuEditor({ summary, brands, categories }: { summary: MenuSummary; brands: Brand[]; categories: Category[] }) {
  // A role below Admin reads the menu; what it cannot save is turned off with the reason (R new 1).
  const mayEdit = useCan("menus.update");
  const qc = useQueryClient();
  const menu = useQuery({
    queryKey: keys.menu(summary.id),
    queryFn: () => req(api.GET("/v1/menus/{id}", { params: { path: { id: summary.id } } })).then((r) => r.data),
  });
  const [draft, setDraft] = useState<Draft[] | null>(null);
  const [dirty, setDirty] = useState(false);
  // Unsaved changes to the menu's order ask before the tab closes or reloads (live-test E-L4).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      // Sign out has already asked (lib/unsaved.ts).
      if (unsavedChanges.leaving) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    // Leaving for another tab or page inside the back office asks too (E-L4): a link click is held until the person agrees.
    const onLink = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      if (!window.confirm(LEAVE_UNSAVED)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("click", onLink, true);
    unsavedMenu.current = true;
    unsavedChanges.set(LEAVE_UNSAVED);
    return () => {
      unsavedChanges.set(null);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", onLink, true);
      unsavedMenu.current = false;
    };
  }, [dirty]);
  const { locale } = useLocale();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [menuName, setMenuName] = useState(summary.name);
  useEffect(() => {
    if (menu.data && !dirty) setDraft(toDraft(menu.data.sections, locale));
  }, [menu.data, dirty, locale]);

  const products = useAllProducts({ brand_id: undefined, include_archived: "true" });
  // What this menu's brand may list, for the picker and for sections from categories.
  const candidates = useMemo(() => menuProducts(products.data ?? [], summary.brand_id), [products.data, summary.brand_id]);
  const [picking, setPicking] = useState<string | null>(null);
  const [fromCategories, setFromCategories] = useState(false);
  // Categories read fresh as either is opened, archived ones too, so one made since the page loaded is offered and an
  // archived one is known as such; the page's own list stands in until they come.
  const freshCategories = useQuery({
    queryKey: keys.categories,
    queryFn: () => req(api.GET("/v1/categories", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    enabled: picking !== null || fromCategories,
  });
  const allCategories = freshCategories.data ?? categories;
  const liveCategories = useMemo(() => allCategories.filter((c) => !c.archived), [allCategories]);
  // A product opens in its own sheet over the menu; the menu's draft and its unsaved question stay as they are.
  const canEditProduct = useCan("products.update");
  const [productSheet, setProductSheet] = useState<ProductSheetState>(null);
  const courseNames = useCourseNames();
  const confirm = useConfirm();
  const sections = draft ?? [];
  // Where else in this menu each product already sits, for the open search lists (round 8 S-6).
  const placedIn = (sectionId: string) => {
    const out = new Map<string, string>();
    for (const s of sections) if (s.id !== sectionId) for (const p of s.items) if (!out.has(p)) out.set(p, s.name);
    return out;
  };
  const tops = sections.filter((s) => !s.parent_id);
  const childrenOf = (id: string) => sections.filter((s) => s.parent_id === id);

  const edit = (fn: (prev: Draft[]) => Draft[]) => {
    setDraft((prev) => fn(prev ?? []));
    setDirty(true);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const a = String(active.id);
    const o = String(over.id);
    if (a.startsWith("sec:") && o.startsWith("sec:")) {
      const sa = sections.find((s) => s.id === a.slice(4));
      const so = sections.find((s) => s.id === o.slice(4));
      if (!sa || !so || sa.parent_id !== so.parent_id) return;
      edit((prev) => {
        const siblings = prev.filter((s) => s.parent_id === sa.parent_id);
        const moved = arrayMove(siblings, siblings.indexOf(siblings.find((s) => s.id === sa.id)!), siblings.indexOf(siblings.find((s) => s.id === so.id)!));
        // Rebuild in display order: tops in new order, each followed by its children.
        const others = prev.filter((s) => s.parent_id !== sa.parent_id);
        return sa.parent_id === null ? [...moved, ...others] : [...others, ...moved];
      });
    } else if (a.startsWith("item:") && o.startsWith("item:")) {
      const [, secA, prodA] = a.split(":");
      const [, secO, prodO] = o.split(":");
      if (secA !== secO) return;
      edit((prev) => prev.map((s) => (s.id === secA ? { ...s, items: arrayMove(s.items, s.items.indexOf(prodA!), s.items.indexOf(prodO!)) } : s)));
    }
  };

  // The draft as it is now, for a save that comes back: a change made while the save was on the wire is kept.
  const current = useRef(draft);
  useEffect(() => {
    current.current = draft;
  });
  const save = useMutation<{ data: Menu; warnings: string[] }, ApiError, Draft[]>({
    mutationFn: (sending) => req(api.PATCH("/v1/menus/{id}", { params: { path: { id: summary.id } }, body: { sections: toInput(sending) } })),
    onSuccess: async (r, sending) => {
      setWarnings(r.warnings);
      qc.setQueryData(keys.menu(summary.id), r.data);
      // Changed since it was sent: the draft stays as it is, still to save, rather than going back to what was saved.
      if (current.current !== sending) return;
      setDirty(false);
      setDraft(toDraft(r.data.sections, locale));
    },
  });
  const patchMenu = useMutation<{ data: Menu; warnings: string[] }, ApiError, { name?: string; archived?: boolean }>({
    mutationFn: (body) => req(api.PATCH("/v1/menus/{id}", { params: { path: { id: summary.id } }, body })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["menus"] });
      await qc.invalidateQueries({ queryKey: keys.menu(summary.id) });
      setRenaming(false);
    },
  });

  const addSection = (parent_id: string | null) => edit((prev) => [...prev, { id: crypto.randomUUID(), name: parent_id ? "New sub-section" : "New section", parent_id, items: [], stored_course: null }]);
  const dropSection = (id: string) => edit((prev) => prev.filter((s) => s.id !== id && s.parent_id !== id));
  // A section that holds products or sub-sections asks once; an empty one goes at once (round 8 S-6).
  const removeSection = (id: string) => {
    const s = sections.find((x) => x.id === id);
    if (!s) return;
    const subs = sections.filter((x) => x.parent_id === id);
    const count = s.items.length + subs.reduce((n, x) => n + x.items.length, 0);
    if (count === 0 && subs.length === 0) return dropSection(id);
    const what = [count ? `its ${count === 1 ? "product" : `${count} products`}` : null, subs.length ? `its ${subs.length === 1 ? "sub-section" : `${subs.length} sub-sections`}` : null].filter(Boolean).join(" and ");
    confirm.ask({
      title: `Remove ${s.name}?`,
      body: `It goes with ${what} when you save the menu: they stop showing under it on the POS and the guest menu. The products themselves stay.`,
      confirmLabel: s.parent_id ? "Remove sub-section" : "Remove section",
      cancelLabel: "Keep it",
      onConfirm: () => dropSection(id),
    });
  };
  const rename = (id: string, name: string) => edit((prev) => prev.map((s) => (s.id === id ? { ...s, name } : s)));
  const setCourse = (id: string, course: string) => edit((prev) => withCourse(prev, id, course));
  const addItems = (id: string, ids: string[]) => edit((prev) => prev.map((s) => (s.id === id ? { ...s, items: [...s.items, ...ids.filter((p, i) => !s.items.includes(p) && ids.indexOf(p) === i)] } : s)));
  const pickingSection = sections.find((s) => s.id === picking) ?? null;
  const plan = fromCategories ? planFromCategories(sections, candidates, allCategories, locale) : { rows: [], skipped: 0 };
  const removeItem = (id: string, product_id: string) => edit((prev) => prev.map((s) => (s.id === id ? { ...s, items: s.items.filter((p) => p !== product_id) } : s)));

  if (menu.isPending) return <Skeleton lines={6} />;
  if (menu.error) return <InlineError error={menu.error} />;


  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-rule-subtle pb-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {renaming ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (menuName.trim()) patchMenu.mutate({ name: menuName.trim() });
              }}
            >
              <TextField aria-label="Menu name" value={menuName} onChange={setMenuName} autoFocus className="w-full sm:w-[240px]" />
              <Button type="submit" variant="primary" isPending={patchMenu.isPending}>
                Rename
              </Button>
              <Button variant="secondary" className={greyPill} onPress={() => { setRenaming(false); patchMenu.reset(); }}>
                Cancel
              </Button>
            </form>
          ) : (
            <>
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <h2 className="font-heading text-[19px] leading-[1.3] font-semibold tracking-[-0.01em] text-ink [overflow-wrap:anywhere]">{summary.name}</h2>
                  {mayEdit.ok ? (
                    <Button variant="quiet" iconOnly aria-label="Rename menu" onPress={() => { setMenuName(summary.name); setRenaming(true); }}>
                      <Icon icon={Pencil} size={16} />
                    </Button>
                  ) : null}
                  {summary.archived ? <Pill size="sm" tone="neutral">Archived</Pill> : null}
                </div>
              </div>
            </>
          )}
        </div>
        {mayEdit.ok ? (
        <div className="flex flex-wrap items-center gap-2">
          {/* With no sections, Add section sits in the empty state beside Start from categories instead. */}
          {tops.length ? (
            <Button onPress={() => addSection(null)}>
              <Icon icon={Plus} size={16} /> Add section
            </Button>
          ) : null}
          <Button variant="primary" isDisabled={!dirty} isPending={save.isPending} onPress={() => save.mutate(sections)}>
            {dirty ? "Save" : "Saved"}
          </Button>
          {/* Archiving sits out of the way, at the row's quiet end, and asks once (A P15). */}
          <MenuTrigger>
            <Button variant="quiet" iconOnly aria-label="More for this menu" isPending={patchMenu.isPending && patchMenu.variables?.archived !== undefined}>
              <Icon icon={Ellipsis} size={18} />
            </Button>
            <ActionMenu
              minWidth={200}
              onAction={(key) => {
                if (key === "from-categories") setFromCategories(true);
                if (key === "restore") patchMenu.mutate({ archived: false });
                if (key === "archive")
                  confirm.ask({
                    title: `Archive ${summary.name}?`,
                    body: "It stops showing on the POS and the guest menu on every channel it is linked to, at once. You can restore it with Show archived.",
                    confirmLabel: "Archive menu",
                    cancelLabel: "Keep the menu",
                    onConfirm: () => patchMenu.mutate({ archived: true }),
                  });
              }}
            >
              <MenuItem key="from-categories" id="from-categories">
                Add sections from categories
              </MenuItem>
              <MenuSeparator />
              {archiveItem(summary.archived)}
            </ActionMenu>
          </MenuTrigger>
        </div>
        ) : (
          <p className="text-[13px] text-ink-2">{mayEdit.reason}</p>
        )}
      </div>
      <Warnings warnings={warnings} />
      <InlineError error={save.error ?? patchMenu.error} />
      {confirm.dialog}

      <ReadOnly.Provider value={!mayEdit.ok}>
      <EditProduct.Provider value={canEditProduct.ok ? (product) => setProductSheet({ mode: "edit", product }) : null}>
      {tops.length === 0 ? (
        <EmptyState
          variant="quiet"
          title="No sections yet"
          hint="Only products in a section are sold."
          action={
            mayEdit.ok ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onPress={() => setFromCategories(true)}>
                  Start from categories
                </Button>
                <Button onPress={() => addSection(null)}>
                  <Icon icon={Plus} size={16} /> Add section
                </Button>
              </div>
            ) : null
          }
        />
      ) : (
        <DragEnd.Provider value={onDragEnd}>
          <SortList ids={tops.map((s) => `sec:${s.id}`)}>
            <ol className="flex flex-col gap-4">
              {tops.map((s) => (
                <SortableRow key={s.id} id={`sec:${s.id}`} className="rounded-panel border border-rule bg-surface">
                  {(handle) => (
                    <SectionBlock
                      section={s}
                      handle={handle}
                      byId={products.byId}
                      courseNames={courseNames}
                      onCourse={(k) => setCourse(s.id, k)}
                      onRename={(n) => rename(s.id, n)}
                      onRemove={() => removeSection(s.id)}
                      onAddProducts={() => setPicking(s.id)}
                      onRemoveItem={(pid) => removeItem(s.id, pid)}
                      onAddSub={() => addSection(s.id)}
                    >
                      {childrenOf(s.id).length ? (
                        <SortList ids={childrenOf(s.id).map((c) => `sec:${c.id}`)}>
                          <ol className="flex flex-col gap-3 sm:pl-6">
                            {childrenOf(s.id).map((c) => (
                              <SortableRow key={c.id} id={`sec:${c.id}`} className="rounded-panel border border-rule-subtle bg-surface-2/50">
                                {(h) => (
                                  <SectionBlock
                                    section={c}
                                    handle={h}
                                    byId={products.byId}
                                    sub
                                    courseNames={courseNames}
                                    inheritedCourse={inheritedCourseName(coursePickOf(c, courseNames), coursePickOf(s, courseNames), courseNames)}
                                    onCourse={(k) => setCourse(c.id, k)}
                                    onRename={(n) => rename(c.id, n)}
                                    onRemove={() => removeSection(c.id)}
                                    onAddProducts={() => setPicking(c.id)}
                                    onRemoveItem={(pid) => removeItem(c.id, pid)}
                                  />
                                )}
                              </SortableRow>
                            ))}
                          </ol>
                        </SortList>
                      ) : null}
                    </SectionBlock>
                  )}
                </SortableRow>
              ))}
            </ol>
          </SortList>
        </DragEnd.Provider>
      )}
      </EditProduct.Provider>
      </ReadOnly.Provider>
      <ProductPicker
        isOpen={pickingSection !== null}
        onClose={() => setPicking(null)}
        sectionName={pickingSection?.name ?? ""}
        candidates={candidates}
        isPending={products.isPending}
        error={products.error}
        onRetry={() => void products.refetch()}
        exclude={pickingSection?.items ?? NONE}
        elsewhere={picking ? placedIn(picking) : NOWHERE}
        categories={liveCategories}
        onAdd={(ids) => pickingSection && addItems(pickingSection.id, ids)}
      />
      <FromCategories
        isOpen={fromCategories}
        onClose={() => setFromCategories(false)}
        plan={plan}
        isPending={products.isPending}
        error={products.error}
        onRetry={() => void products.refetch()}
        onApply={(ticked) => edit((prev) => applyPlan(prev, plan.rows, ticked, (name, items) => ({ id: crypto.randomUUID(), name, parent_id: null, items, stored_course: null })))}
      />
      <ProductSheet state={productSheet} onClose={() => setProductSheet(null)} categories={categories} brands={brands} />
    </div>
  );
}

type Handle = { attributes: DraggableAttributes; listeners: SyntheticListenerMap | undefined };

/** A role that cannot save the menu reads it: no handles, no rename and no add or remove buttons (R new 1). */
const ReadOnly = createContext(false);

const DragEnd = createContext<(e: DragEndEvent) => void>(() => undefined);

/** Opens a product of the menu in the product sheet; null for a role that cannot change products. */
const EditProduct = createContext<((product: Product) => void) | null>(null);

/**
 * The drag library's keyboard sensor starts listening for the arrow keys on a timer after Space picks the row up. A key
 * pressed before that timer ran (a quick hand, or a page still drawing the drag) was lost, and the row stayed put (T2
 * bug 7).
 * This one holds such a key and hands it on, in order, once the sensor listens: its own timer runs after the sensor's.
 */
class KeyboardSensorKeepingKeys extends KeyboardSensor {
  constructor(props: KeyboardSensorProps) {
    super(props);
    const doc = props.event.target instanceof Node ? (props.event.target.ownerDocument ?? document) : document;
    const early: KeyboardEvent[] = [];
    const hold = (e: KeyboardEvent) => {
      if (e === props.event) return;
      e.preventDefault();
      e.stopPropagation();
      early.push(e);
    };
    doc.addEventListener("keydown", hold, true);
    setTimeout(() => {
      doc.removeEventListener("keydown", hold, true);
      for (const e of early) doc.dispatchEvent(new KeyboardEvent("keydown", { code: e.code, key: e.key, bubbles: true, cancelable: true }));
    });
  }
}

/**
 * One list that reorders: the top-level sections, one section's sub-sections, or one section's products. Each has a
 * drag context of its own, so a row dragged by pointer or moved with the arrow keys lands only among its own list; in
 * one context for the whole menu a section landed on a product row and stayed where it was (T2 bug 3).
 */
function SortList({ ids, children }: { ids: string[]; children: ReactNode }) {
  const onDragEnd = useContext(DragEnd);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensorKeepingKeys, { coordinateGetter: sortableKeyboardCoordinates }));
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({ id, className, children }: { id: string; className?: string; children: (handle: Handle) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`${className ?? ""} ${isDragging ? "relative z-10 shadow-sheet" : ""}`}>
      {children({ attributes, listeners })}
    </li>
  );
}

function DragHandle({ handle, label }: { handle: Handle; label: string }) {
  if (useContext(ReadOnly)) return null;
  return (
    <button
      type="button"
      aria-label={label}
      className="press inline-flex size-9 max-sm:size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-ink-3 outline-none hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus active:cursor-grabbing"
      {...handle.attributes}
      {...handle.listeners}
    >
      <Icon icon={GripVertical} size={18} />
    </button>
  );
}

function SectionBlock({
  section,
  handle,
  byId,
  sub,
  courseNames,
  inheritedCourse,
  onCourse,
  onRename,
  onRemove,
  onAddProducts,
  onRemoveItem,
  onAddSub,
  children,
}: {
  section: Draft;
  handle: Handle;
  byId: ReturnType<typeof useAllProducts>["byId"];
  sub?: boolean;
  courseNames: string[];
  /** For a sub-section: the parent's course it takes while it has none of its own. */
  inheritedCourse?: string | null;
  onCourse: (pick: string) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
  onAddProducts: () => void;
  onRemoveItem: (productId: string) => void;
  onAddSub?: () => void;
  children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(section.name);
  const readOnly = useContext(ReadOnly);
  const editProduct = useContext(EditProduct);

  return (
    <div className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <DragHandle handle={handle} label={`Reorder ${section.name}`} />
        {editing ? (
          <form
            className="flex flex-1 flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) onRename(name.trim());
              setEditing(false);
            }}
          >
            <TextField aria-label="Section name" value={name} onChange={setName} autoFocus className="w-full sm:w-[240px]" />
            <Button type="submit" variant="primary">
              Rename
            </Button>
            <Button variant="secondary" className={greyPill} onPress={() => setEditing(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <>
            <h3 className={`min-w-0 font-heading font-semibold text-ink [overflow-wrap:anywhere] ${sub ? "text-[15px] leading-[1.35]" : "text-[16px] leading-[1.35] tracking-[-0.005em]"}`}>{section.name}</h3>
            {readOnly ? null : (
              <Button variant="quiet" iconOnly aria-label={`Rename ${section.name}`} onPress={() => { setName(section.name); setEditing(true); }}>
                <Icon icon={Pencil} size={16} />
              </Button>
            )}
            <Badge>{section.items.length}</Badge>
          </>
        )}
        {/* On a phone the actions take their own line, tighter, so the × stays inside the card. The default course leads
            them, quiet, so it never competes with the section's name. */}
        {readOnly && !courseNames.length ? null : (
        <span className="flex min-w-0 items-center gap-0.5 max-sm:w-full max-sm:[&>button]:px-2! sm:ml-auto sm:justify-end">
          <SectionCourseSelect sectionName={section.name} names={courseNames} value={coursePickOf(section, courseNames)} inherited={inheritedCourse} onChange={onCourse} disabled={readOnly} />
          {readOnly ? null : (
            <>
          {onAddSub ? (
            <Button variant="quiet" onPress={onAddSub}>
              <Icon icon={Plus} size={16} /> Sub-section
            </Button>
          ) : null}
          <Button variant="quiet" onPress={onAddProducts}>
            <Icon icon={Plus} size={16} /> Products
          </Button>
          <Button variant="quiet" iconOnly aria-label={`Remove ${section.name}`} onPress={onRemove} className="max-sm:ml-auto">
            <Icon icon={X} size={16} />
          </Button>
            </>
          )}
        </span>
        )}
      </div>

      {section.items.length ? (
        <SortList ids={section.items.map((p) => `item:${section.id}:${p}`)}>
          <ol className="flex flex-col">
            {section.items.map((pid) => {
              const p = byId.get(pid);
              return (
                <SortableRow key={pid} id={`item:${section.id}:${pid}`} className="border-b border-rule-subtle last:border-b-0">
                  {(h) => (
                    <div className="flex items-center gap-2 py-0.5">
                      <DragHandle handle={h} label={`Reorder ${p?.name ?? "item"}`} />
                      <span className="flex min-w-0 flex-1 items-center text-[14px] text-ink">
                        {p && editProduct ? (
                          <Button variant="quiet" size="sm" aria-label={`Edit ${p.name}`} onPress={() => editProduct(p)} className="-ml-2 min-w-0 justify-start px-2 font-normal!">
                            <span className="truncate">{p.name}</span>
                          </Button>
                        ) : (
                          <span className="truncate">{p?.name ?? `Product ${pid.slice(0, 8)}`}</span>
                        )}
                        {p?.archived ? <span className="ml-2 shrink-0 text-[12px] text-ink-3">archived</span> : null}
                      </span>
                      {p ? <Money cents={p.price} className="text-[14px] text-ink-2" /> : null}
                      {readOnly ? null : (
                        <Button variant="quiet" iconOnly aria-label={`Remove ${p?.name ?? "item"} from ${section.name}`} onPress={() => onRemoveItem(pid)}>
                          <Icon icon={X} size={16} />
                        </Button>
                      )}
                    </div>
                  )}
                </SortableRow>
              );
            })}
          </ol>
        </SortList>
      ) : null}

      {children}
    </div>
  );
}
