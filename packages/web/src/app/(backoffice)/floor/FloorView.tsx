"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { Button, Dialog, EmptyState, FieldsLocked, Icon, InlineError, PageHeader, Select, Switch, TextField, cx, useLocale, Pill } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { greyPill, greyPillAlert, SectionLabel } from "@/components/office/parts";
import { serverFieldErrors } from "@/components/office/server-errors";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { QrSheetButton, RotateQrButton } from "@/components/backoffice/QrTools";
import { roleIs } from "@/components/backoffice/register";
import { idempotencyKey, req, toApiError, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Area, Decor, DecorPatch, Outlet, Table, TablePatch } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { keys } from "@/lib/query";
import { useSession } from "@/lib/session-context";
import { useCan } from "@/lib/can";
import { DECOR_NAMES, FloorCanvas, TablePalette, type Incoming, type PlanHandle } from "./FloorCanvas";
import { DECOR_PRESETS, PRESETS, clampTable, freeCell, nearestFree, nextName, overlaps, type Preset } from "./plan";

/** Every table change shares this key, so the last one to settle can be told apart from those still queued. */
const PATCH_TABLE = ["floor-table-patch"];
const SHAPES = [
  { id: "rect", label: "Rectangle" },
  { id: "square", label: "Square" },
  { id: "round", label: "Round" },
];

/** The page's intro is only for a role below Admin, to say why the plan does not move for them (L1); the editor's own panel teaches the gestures. */
export function FloorIntro() {
  const canEdit = useCan("tables.update").ok;
  return <PageHeader title="Floor & QR" description={canEdit ? undefined : "Select a table to see its name, seats and shape. The QR codes and their sheet need an Admin."} />;
}

/** Floor plan editor (FloorCanvas / TableShape, editor variant). Grid units are what the API stores. */
export function FloorView({ outlets, scope, initialOutletId, initialAreas, initialTables, initialDecor = [] }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; initialAreas: Area[]; initialTables: Table[]; initialDecor?: Decor[] }) {
  const canCreate = useCan("areas.create");
  // What a role below Admin cannot do is left out or turned off with the reason, not refused after the act (R new 1).
  const canAddTable = useCan("tables.create");
  const canRenameArea = useCan("areas.update");
  const canEditTable = useCan("tables.update");
  const canAddDecor = useCan("decor.create");
  const canEditDecor = useCan("decor.update");
  const qc = useQueryClient();
  const { me } = useSession();
  const admin = roleIs(me, "admin");
  const { locale } = useLocale();
  const { outletId, setOutletId } = useOutletChoice(outlets, scope, initialOutletId);
  const outlet = outlets.find((o) => o.id === outletId) ?? null;
  const [areaId, setAreaId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [areaDialog, setAreaDialog] = useState<{ mode: "create" } | { mode: "rename"; area: Area } | null>(null);
  const [areaName, setAreaName] = useState("");

  const areas = useQuery({
    queryKey: keys.areas(outletId ?? ""),
    queryFn: () => req(api.GET("/v1/areas", { params: { query: { outlet_id: outletId! } } })).then((r) => r.data),
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialAreas : undefined,
  });
  // Tables added from the palette that a read of the plan may not hold yet: their save is still on its way, or the read
  // left before it landed. A read keeps them (as the plan shows them now) until it brings them back itself.
  const fresh = useRef(new Map<string, Table>());
  const tables = useQuery({
    queryKey: keys.tables(outletId ?? ""),
    queryFn: async () => {
      const rows = (await req(api.GET("/v1/tables", { params: { query: { outlet_id: outletId!, include_archived: "true" } } }))).data;
      const shown = qc.getQueryData<Table[]>(keys.tables(outletId ?? ""));
      const missing: Table[] = [];
      for (const [id, t] of fresh.current) {
        if (rows.some((r) => r.id === id)) fresh.current.delete(id);
        else if (t.outlet_id === outletId) missing.push(shown?.find((s) => s.id === id) ?? t);
      }
      return missing.length ? [...rows, ...missing] : rows;
    },
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialTables : undefined,
  });

  // Decor rectangles (walls, the bar): live ones only, as a deleted one is gone from the plan.
  const decor = useQuery({
    queryKey: keys.decor(outletId ?? ""),
    queryFn: () => req(api.GET("/v1/decor", { params: { query: { outlet_id: outletId! } } })).then((r) => r.data),
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialDecor : undefined,
  });

  // Printed codes order nothing until the outlet has a Scan to order channel switched on: say so here, where the
  // codes are printed, not only on the guest's phone.
  const qrLinks = useQuery({
    queryKey: ["channel-links", "scan_to_order", outletId ?? ""],
    queryFn: () => req(api.GET("/v1/channel-links", { params: { query: { channel: "scan_to_order", outlet_id: outletId! } } })).then((r) => r.data),
    enabled: outletId !== null,
  });
  const qrOff = outlet !== null && qrLinks.data !== undefined && !qrLinks.data.some((l) => l.enabled && l.outlet_id === outletId) && (tables.data ?? []).some((t) => !t.archived);
  const qrOffNoteId = useId();
  const qrOffNote = qrOff ? `The QR codes at ${outlet.name} do not take orders yet: the outlet has no Scan to order channel switched on. A guest who scans one is asked to speak to the staff.` : null;

  const sortedAreas = useMemo(() => (areas.data ?? []).slice().sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale)), [areas.data, locale]);
  const area = sortedAreas.find((a) => a.id === areaId) ?? sortedAreas[0] ?? null;
  const areaTables = useMemo(() => (tables.data ?? []).filter((t) => t.area_id === area?.id && (showArchived || !t.archived)), [tables.data, area, showArchived]);
  // The panel follows the selection a render behind, so a table just added or selected is on the plan in the next
  // frame and the panel's fields, which take longer to build, come in the one after.
  const panelId = useDeferredValue(selected);
  const selectedTable = areaTables.find((t) => t.id === panelId) ?? null;
  const areaDecor = useMemo(() => (decor.data ?? []).filter((d) => d.area_id === area?.id), [decor.data, area]);
  const selectedDecor = areaDecor.find((d) => d.id === panelId) ?? null;

  const invalidate = () => Promise.all([qc.invalidateQueries({ queryKey: keys.areas(outletId ?? "") }), qc.invalidateQueries({ queryKey: keys.tables(outletId ?? "") })]);

  const saveArea = useMutation<unknown, ApiError, { id?: string; name: string }>({
    mutationFn: ({ id, name }) => (id ? req(api.PATCH("/v1/areas/{id}", { params: { path: { id } }, body: { name } })) : req(api.POST("/v1/areas", { body: { outlet_id: outletId!, name, sort: sortedAreas.length } }))),
    onSuccess: async () => {
      await invalidate();
      setAreaDialog(null);
    },
  });
  // A refused change stays on show for its table until those fields save, or the panel is back to the register's
  // values; a later save of something else does not clear it.
  const [refusals, setRefusals] = useState<Record<string, { error: ApiError; fields: string[] }>>({});
  const settleRefusal = useCallback((id: string, fields: string[]) => {
    setRefusals((all) => {
      const left = all[id]?.fields.filter((f) => !fields.includes(f));
      if (!left) return all;
      const next = { ...all };
      if (left.length) next[id] = { ...all[id]!, fields: left };
      else delete next[id];
      return next;
    });
  }, []);
  // What the register last accepted for each table: a refused change goes back to this, not to the cache before it,
  // which may hold an earlier change that was itself refused or is still on its way.
  const accepted = useRef(new Map<string, Table>());
  useEffect(() => {
    if (qc.isMutating({ mutationKey: PATCH_TABLE }) === 0) for (const t of tables.data ?? []) accepted.current.set(t.id, t);
  }, [tables.data, qc]);
  // The save of each table just added, by id: a change to it waits for its save, and is dropped if the save fails. A
  // failed save keeps its entry, so a change still queued behind it is dropped too, not sent to a table that is not there.
  const creating = useRef(new Map<string, Promise<boolean>>());
  const patchTable = useMutation<{ data: Table } | null, ApiError, { id: string; body: TablePatch }>({
    mutationKey: PATCH_TABLE,
    // One change at a time, in the order made: typing and dragging send several, and a later one must not land first.
    // (A scope is set per hook, not per call, so this queues every table's changes, which are small.)
    scope: { id: "floor-table-patch" },
    // Each change its own key: an arrow key back and forth sends a change word for word like one a second earlier, which
    // the client's double-click guard would answer with that earlier answer instead of sending (as on Categories, T2 bug 8).
    mutationFn: async ({ id, body }) => {
      if ((await creating.current.get(id)) === false) return null;
      return req(api.PATCH("/v1/tables/{id}", { params: { path: { id } }, body, headers: { "Idempotency-Key": idempotencyKey() } }));
    },
    // The plan shows the change once any read on its way is stopped: a read whose answer was already in would otherwise
    // write the old table over it (a nudge right after the page opens snapped back). A queued change runs this at once.
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: keys.tables(outletId ?? "") });
      qc.setQueryData<Table[]>(keys.tables(outletId ?? ""), (prev) => prev?.map((t) => (t.id === id ? { ...t, ...body, shape: body.shape ?? t.shape } : t)));
    },
    onError: (error, { id, body }) => {
      const fields = Object.keys(body);
      // The refused fields go back to the register's values, so the panel can tell its unsaved text from them.
      const before = accepted.current.get(id);
      if (before) qc.setQueryData<Table[]>(keys.tables(outletId ?? ""), (prev) => prev?.map((t) => (t.id === id ? { ...t, ...Object.fromEntries(fields.map((f) => [f, before[f as keyof Table]])) } : t)));
      setRefusals((all) => ({ ...all, [id]: { error, fields: [...new Set([...(all[id]?.fields ?? []), ...fields])] } }));
    },
    // A refused choice (shape, area, archived) shows the register's value again at once, so the table's next save that
    // goes through ends it; a refused typed value is ended only by a save of that field.
    onSuccess: (r, { id, body }) => {
      if (!r) return;
      accepted.current.set(r.data.id, r.data);
      settleRefusal(id, [...Object.keys(body), "shape", "area_id", "archived"]);
    },
    // Read the plan again once the last queued change has settled: a read between two changes put the table back where
    // the first left it, and rewrote the panel's position fields, until the second landed. This one still counts here.
    onSettled: () => (qc.isMutating({ mutationKey: PATCH_TABLE }) === 1 ? qc.invalidateQueries({ queryKey: keys.tables(outletId ?? "") }) : undefined),
  });
  /** A table change: the plan shows it at once (patchTable's onMutate), then it queues for the register. */
  const changeTable = (id: string, body: TablePatch) => {
    // A table whose save was refused while it was in hand has left the plan: there is nothing to change.
    if (!qc.getQueryData<Table[]>(keys.tables(outletId ?? ""))?.some((t) => t.id === id)) return;
    patchTable.mutate({ id, body });
  };
  /**
   * A ready-made table from the palette: where it was dropped (or the nearest free place, should a table just added be
   * there), or else the first free place on the plan, clear of every table there (and of the archived ones while they
   * are shown). It gets the next T number, as Add table always gave. It is on the plan, selected and focused, at once,
   * under the id it is saved with, so nothing changes when the register answers; a refused save takes it off again.
   * Each add reads the plan as the last one left it, so quick adds each get their own place and name.
   */
  const [addError, setAddError] = useState<ApiError | null>(null);
  const focusNew = useRef<string | null>(null);
  const addTable = (preset: Preset, at?: { x: number; y: number }) => {
    if (!outletId || !area) return;
    const key = keys.tables(outletId);
    const all = qc.getQueryData<Table[]>(key) ?? [];
    const here = all.filter((t) => t.area_id === area.id && (showArchived || !t.archived));
    const { w, h } = preset;
    const { x, y } = !at ? freeCell(here, w, h) : here.some((t) => overlaps({ ...at, w, h }, t)) ? nearestFree(here, at, w, h) : at;
    const table: Table = { id: crypto.randomUUID(), outlet_id: outletId, area_id: area.id, name: nextName(all.map((t) => t.name), here.length), seats: preset.seats, shape: preset.shape, x, y, w, h, legacy_id: null, archived: false };
    fresh.current.set(table.id, table);
    accepted.current.set(table.id, table);
    const put = (prev: Table[] | undefined) => (prev?.some((t) => t.id === table.id) ? prev : [...(prev ?? []), table]);
    qc.setQueryData<Table[]>(key, put);
    setSelected(table.id);
    focusNew.current = table.id;
    setAddError(null);
    const body = { id: table.id, outlet_id: outletId, area_id: area.id, name: table.name, seats: preset.seats, shape: preset.shape, x, y, w, h };
    // A read on its way, its answer perhaps already in, would put the plan back as it was before this table: it is
    // stopped, and the table put back if that answer landed, before the save is sent.
    const saved = qc.cancelQueries({ queryKey: key }).then(() => {
      qc.setQueryData<Table[]>(key, put);
      return req(api.POST("/v1/tables", { body, headers: { "Idempotency-Key": idempotencyKey() } }));
    }).then(
      (r) => {
        accepted.current.set(r.data.id, r.data);
        return true;
      },
      (error: unknown) => {
        fresh.current.delete(table.id);
        accepted.current.delete(table.id);
        qc.setQueryData<Table[]>(key, (prev) => prev?.filter((t) => t.id !== table.id));
        setSelected((s) => (s === table.id ? null : s));
        setAddError(toApiError(error));
        return false;
      },
    );
    creating.current.set(table.id, saved);
    void saved.then((ok) => ok && creating.current.delete(table.id));
  };
  // The table just added takes the focus as soon as it is on the plan, before the next paint, so the arrow keys move it straight away.
  useLayoutEffect(() => {
    const id = focusNew.current;
    if (!id) return;
    const el = document.querySelector<HTMLElement>(`[data-table-id="${id}"]`);
    if (el) {
      focusNew.current = null;
      el.focus();
    }
  });
  // A decor change shows at once and queues for the register, as a table's does; a refused one reads the plan again.
  const decorKey = keys.decor(outletId ?? "");
  const creatingDecor = useRef(new Map<string, Promise<boolean>>());
  // What the register last accepted for each shape, as for tables: a refused change goes back to it.
  const acceptedDecor = useRef(new Map<string, Decor>());
  useEffect(() => {
    if (qc.isMutating({ mutationKey: ["floor-decor-patch"] }) === 0) for (const d of decor.data ?? []) acceptedDecor.current.set(d.id, d);
  }, [decor.data, qc]);
  const patchDecor = useMutation<{ data: Decor } | null, ApiError, { id: string; body: DecorPatch }, { index: number }>({
    mutationKey: ["floor-decor-patch"],
    scope: { id: "floor-decor-patch" },
    mutationFn: async ({ id, body }) => {
      if ((await creatingDecor.current.get(id)) === false) return null;
      return req(api.PATCH("/v1/decor/{id}", { params: { path: { id } }, body, headers: { "Idempotency-Key": idempotencyKey() } }));
    },
    // Shown once any read on its way is stopped, as a table's change is. Where a deleted shape was in the list is kept,
    // so a refused Delete puts it back in the same layer and keyboard order.
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: decorKey });
      const index = qc.getQueryData<Decor[]>(decorKey)?.findIndex((d) => d.id === id) ?? -1;
      qc.setQueryData<Decor[]>(decorKey, (prev) => (body.archived ? prev?.filter((d) => d.id !== id) : prev?.map((d) => (d.id === id ? { ...d, ...body } : d))));
      return { index };
    },
    // A refused change goes back to the register's values and stays on show in the panel, as a table's does. A refused
    // Delete puts the shape back on the plan, selected (unless something else is now), so its panel can say why.
    onError: (error, { id, body }, context) => {
      const fields = Object.keys(body);
      const before = acceptedDecor.current.get(id);
      const restore = (prev: Decor[]) => (context && context.index >= 0 ? prev.toSpliced(context.index, 0, before!) : [...prev, before!]);
      if (before) qc.setQueryData<Decor[]>(decorKey, (prev) => (prev?.some((d) => d.id === id) ? prev.map((d) => (d.id === id ? { ...d, ...Object.fromEntries(fields.map((f) => [f, before[f as keyof Decor]])) } : d)) : body.archived && prev ? restore(prev) : prev));
      if (body.archived) setSelected((s) => s ?? id);
      setRefusals((all) => ({ ...all, [id]: { error, fields: [...new Set([...(all[id]?.fields ?? []), ...fields])] } }));
    },
    // A refused move, size or Delete shows the register's value again at once, so the shape's next save that goes through
    // ends it, as a table's refused choice is; a refused text is ended only by a save of the text.
    onSuccess: (r, { id, body }) => {
      if (!r) return;
      acceptedDecor.current.set(r.data.id, r.data);
      settleRefusal(id, [...Object.keys(body), "x", "y", "w", "h", "archived"]);
    },
    onSettled: () => (qc.isMutating({ mutationKey: ["floor-decor-patch"] }) === 1 ? qc.invalidateQueries({ queryKey: decorKey }) : undefined),
  });
  const changeDecor = (id: string, body: DecorPatch) => {
    if (body.archived) setSelected((s) => (s === id ? null : s));
    patchDecor.mutate({ id, body });
  };
  const changePiece = (id: string, box: TablePatch & DecorPatch) => ((decor.data ?? []).some((d) => d.id === id) ? changeDecor(id, box) : changeTable(id, box));
  /** A decor rectangle from its tray: placed, selected and focused at once, as a table from the palette is. */
  const addDecor = (preset: Preset, at?: { x: number; y: number }) => {
    if (!outletId || !area || !preset.kind) return;
    const kind = preset.kind;
    const taken = [...areaTables, ...areaDecor];
    const { w, h } = preset;
    const { x, y } = !at ? freeCell(taken, w, h) : taken.some((t) => overlaps({ ...at, w, h }, t)) ? nearestFree(taken, at, w, h) : at;
    const item: Decor = { id: crypto.randomUUID(), outlet_id: outletId, area_id: area.id, kind, label: null, x, y, w, h, archived: false };
    acceptedDecor.current.set(item.id, item);
    const put = (prev: Decor[] | undefined) => (prev?.some((d) => d.id === item.id) ? prev : [...(prev ?? []), item]);
    qc.setQueryData<Decor[]>(decorKey, put);
    setSelected(item.id);
    focusNew.current = item.id;
    setAddError(null);
    // A read on its way, its answer perhaps already in, would take the shape off the plan again: it is stopped, and the
    // shape put back if that answer landed, before the save is sent.
    const saved = qc.cancelQueries({ queryKey: decorKey }).then(() => {
      qc.setQueryData<Decor[]>(decorKey, put);
      return req(api.POST("/v1/decor", { body: { id: item.id, outlet_id: outletId, area_id: area.id, kind, x, y, w, h }, headers: { "Idempotency-Key": idempotencyKey() } }));
    }).then(
      () => true,
      (error: unknown) => {
        qc.setQueryData<Decor[]>(decorKey, (prev) => prev?.filter((d) => d.id !== item.id));
        setSelected((s) => (s === item.id ? null : s));
        setAddError(toApiError(error));
        return false;
      },
    );
    creatingDecor.current.set(item.id, saved);
    void saved.then((ok) => ok && creatingDecor.current.delete(item.id));
  };
  const [paletteOpen, setPaletteOpen] = useState<"tables" | "decor" | null>(null);
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const plan = useRef<PlanHandle | null>(null);
  const addButtonId = useId();
  const trayId = useId();
  const addDecorId = useId();
  const closeTray = () => {
    const was = paletteOpen;
    setPaletteOpen(null);
    setIncoming(null);
    document.getElementById(was === "decor" ? addDecorId : addButtonId)?.focus();
  };

  // Another area starts with nothing selected, unless the selected table was just moved there: then the plan follows it.
  const follow = useRef<string | null>(null);
  useEffect(() => {
    setSelected(follow.current);
    follow.current = null;
  }, [area?.id]);
  const saveSelected = (t: Table, body: TablePatch) => {
    if (body.area_id && body.area_id !== t.area_id) {
      follow.current = t.id;
      setAreaId(body.area_id);
    }
    changeTable(t.id, body);
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={(id) => { setOutletId(id); setAreaId(null); }} />
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived tables
          </Switch>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {outlet ? <QrSheetButton outletId={outlet.id} outletName={outlet.name} canRotate={admin} describedBy={qrOffNote ? qrOffNoteId : undefined} /> : null}
          {canCreate.ok ? (
            <Button size="sm" onPress={() => { setAreaName(""); setAreaDialog({ mode: "create" }); }} isDisabled={!outletId}>
            Add area
          </Button>
          ) : null}
          {canAddDecor.ok ? (
            <Button id={addDecorId} size="sm" onPress={() => setPaletteOpen((o) => (o === "decor" ? null : "decor"))} isDisabled={!area} aria-expanded={paletteOpen === "decor"} aria-controls={paletteOpen === "decor" ? trayId : undefined}>
              Add decor
            </Button>
          ) : null}
          {canAddTable.ok ? (
            <Button id={addButtonId} size="sm" variant="primary" onPress={() => setPaletteOpen((o) => (o === "tables" ? null : "tables"))} isDisabled={!area} aria-expanded={paletteOpen === "tables"} aria-controls={paletteOpen === "tables" ? trayId : undefined}>
              Add table
            </Button>
          ) : null}
        </div>
      </div>

      {qrOffNote ? (
        <p id={qrOffNoteId} role="alert" className="mb-4 rounded-panel bg-status-sent-tint px-4 py-3 text-[14px] text-ink">
          {qrOffNote}{" "}
          <Link href="/settings/channels" className="text-ink underline underline-offset-4">
            Set it up in Settings › Channels
          </Link>
          .
        </p>
      ) : null}
      {outlets.length === 0 ? (
        <EmptyState title="No outlets yet" hint="A floor plan belongs to an outlet. Add an outlet first." />
      ) : sortedAreas.length === 0 ? (
        <EmptyState title="No areas yet" hint="Select Add area: Main dining, Terrace, Bar. Tables live in an area." />
      ) : (
        // The table panel goes beside the plan from 1280px; below that the plan takes the width, so tables keep their size.
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div className="flex min-w-0 flex-col gap-3">
            <nav aria-label="Areas" className="flex flex-wrap items-center gap-2">
              {/* The same tabs as every other back-office switcher (36px, small rounded tiles), not a 44px pill. Many areas
                  wrap onto more rows and the tile grows with them: at a fixed height they spilled over Rename below. */}
              <span className="inline-flex min-h-9 max-w-full flex-wrap items-center gap-0.5 rounded-[10px] bg-surface-2 p-0.5">
                {sortedAreas.map((a) => (
                  <Button
                    key={a.id}
                    variant="quiet"
                    aria-current={a.id === area?.id ? "true" : undefined}
                    onPress={() => setAreaId(a.id)}
                    className={cx("h-8! min-h-8! max-sm:h-11! max-sm:min-h-11! rounded-[8px]! px-3! text-[13px]", a.id === area?.id ? "bg-surface! text-ink shadow-segment" : "text-ink-2")}
                  >
                    {a.name}
                  </Button>
                ))}
              </span>
              {area && canRenameArea.ok ? (
                <Button variant="quiet" className="text-[13px] text-ink-2" onPress={() => { setAreaName(area.name); setAreaDialog({ mode: "rename", area }); }}>
                  Rename {area.name}
                </Button>
              ) : null}
            </nav>
            {paletteOpen === "tables" && canAddTable.ok && area ? (
              <TablePalette id={trayId} presets={PRESETS} handle={plan} onIncoming={setIncoming} onAdd={addTable} onClose={closeTray} />
            ) : paletteOpen === "decor" && canAddDecor.ok && area ? (
              <TablePalette key="decor" id={trayId} label="Decor to add" presets={DECOR_PRESETS} handle={plan} onIncoming={setIncoming} onAdd={addDecor} onClose={closeTray} />
            ) : null}
            <FloorCanvas
              key={area?.id}
              label={`Floor plan for ${area?.name ?? "area"}`}
              tables={areaTables}
              decor={areaDecor}
              selected={selected}
              canEdit={canEditTable.ok}
              canEditDecor={canEditDecor.ok}
              onSelect={setSelected}
              onChange={changePiece}
              incoming={incoming}
              handle={plan}
              empty={
                <div className="flex max-w-[320px] flex-col items-center gap-1 text-center">
                  <p className="text-[15px] font-medium text-ink">No tables in {area?.name} yet</p>
                  {canAddTable.ok ? <p className="text-[13px] text-ink-2">{paletteOpen === "tables" ? "Drag a table onto the plan, or select one above." : "Select Add table to choose one."}</p> : null}
                </div>
              }
            />
            <InlineError error={addError ?? patchTable.error ?? patchDecor.error ?? areas.error ?? tables.error ?? decor.error} />
          </div>

          <aside className="flex flex-col gap-4 self-start rounded-panel border border-rule bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <h2 className="min-w-0 font-heading text-[17px] leading-[1.3] font-semibold text-ink [overflow-wrap:anywhere]">{selectedDecor ? DECOR_NAMES[selectedDecor.kind] : selectedTable ? selectedTable.name : "Table"}</h2>
              {/* The seats are a field just below; the head marks only an archived table. */}
              {selectedTable?.archived ? <Pill size="sm" tone="neutral">Archived</Pill> : null}
            </div>
            {selectedDecor ? (
              <DecorPanel key={selectedDecor.id} decor={selectedDecor} onSave={(body) => changeDecor(selectedDecor.id, body)} saving={patchDecor.isPending && patchDecor.variables?.id === selectedDecor.id} denied={canEditDecor.reason} refusal={refusals[selectedDecor.id] ?? null} onSynced={(fields) => settleRefusal(selectedDecor.id, fields)} />
            ) : selectedTable ? (
              <TablePanel key={selectedTable.id} table={selectedTable} areas={sortedAreas} onSave={(body) => saveSelected(selectedTable, body)} saving={patchTable.isPending && patchTable.variables?.id === selectedTable.id} canRotateQr={admin} denied={canEditTable.reason} refusal={refusals[selectedTable.id] ?? null} onSynced={(fields) => settleRefusal(selectedTable.id, fields)} />
            ) : (
              <p className="text-[14px] text-ink-2">{canEditTable.ok ? (canEditDecor.ok ? "Select a table or decor to edit it. Drag to move, drag a corner to resize; arrow keys nudge what is focused." : "Select a table to edit it. Drag to move, drag a corner to resize; arrow keys nudge what is focused.") : `Select a table or decor to see its details. ${canEditTable.reason}`}</p>
            )}
          </aside>
        </div>
      )}

      <Dialog
        isOpen={areaDialog !== null}
        onOpenChange={(open) => !open && setAreaDialog(null)}
        title={areaDialog?.mode === "rename" ? `Rename ${areaDialog.area.name}` : "New area"}
        footer={
          <>
            <Button variant="secondary" className={greyPill} onPress={() => setAreaDialog(null)}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={!areaName.trim()} isPending={saveArea.isPending} onPress={() => saveArea.mutate({ id: areaDialog?.mode === "rename" ? areaDialog.area.id : undefined, name: areaName.trim() })}>
              {areaDialog?.mode === "rename" ? "Rename area" : "Add area"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 pt-2">
          <TextField label="Name" value={areaName} onChange={setAreaName} placeholder="Main dining" autoFocus />
          <InlineError error={saveArea.error} />
        </div>
      </Dialog>
    </>
  );
}

/** How long after the last keystroke a typed change is sent, when the field has not been left first. */
const TYPING_PAUSE_MS = 400;

/**
 * A table's details. Every change applies as it is made, as a drag on the plan does: a choice (shape, area) at once, a
 * typed value when the field is left, on Enter, or after a short pause in typing. There is no Save button to forget.
 * A value that cannot be used (no name, seats that are not a number) says so under its field and is not sent; a value
 * the register refuses shows the register's reason there.
 */
function TablePanel({ table, areas, onSave, saving, canRotateQr, denied, refusal, onSynced }: { table: Table; areas: Area[]; onSave: (body: TablePatch) => void; saving: boolean; canRotateQr: boolean; denied: string | null; refusal: { error: ApiError; fields: string[] } | null; onSynced: (fields: string[]) => void }) {
  const confirm = useConfirm();
  const error = refusal?.error ?? null;
  // The status line appears with the first save: a table just selected has nothing saved to report.
  const [saved, setSaved] = useState(false);
  if (saving && !saved) setSaved(true);
  // A refusal that names a field (seats over the limit, a name) shows under that field as well as under the plan.
  const refused = (name: string) => serverFieldErrors(error).find((e) => e.field === name)?.message;
  const [name, setName] = useState(table.name);
  const [seats, setSeats] = useState(String(table.seats));
  const [geom, setGeom] = useState({ x: String(table.x), y: String(table.y), w: String(table.w), h: String(table.h) });
  // A drag on the plan, or a position the grid had to pull back inside, shows in the fields. Only the values that changed
  // are written: leaving X sends it, and the plan taking the new X must not wipe a W typed in the meantime.
  const shownBox = useRef({ x: table.x, y: table.y, w: table.w, h: table.h });
  useEffect(() => {
    const was = shownBox.current;
    const now = { x: table.x, y: table.y, w: table.w, h: table.h };
    shownBox.current = now;
    setGeom((g) => ({ x: now.x !== was.x ? String(now.x) : g.x, y: now.y !== was.y ? String(now.y) : g.y, w: now.w !== was.w ? String(now.w) : g.w, h: now.h !== was.h ? String(now.h) : g.h }));
  }, [table.x, table.y, table.w, table.h]);
  const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);
  const seatCount = int(seats);
  const problem = {
    name: name.trim() ? undefined : "Enter a name",
    seats: seatCount === null ? "Enter a whole number" : seatCount < 1 || seatCount > 99 ? "From 1 to 99 seats" : undefined,
    geom: int(geom.x) === null || int(geom.y) === null || !int(geom.w) || !int(geom.h) ? "Position and size are whole numbers; width and height at least 1." : undefined,
  };

  // A refused field whose text is the register's value again (typed back, or the table moved back) has nothing left unsaved.
  const shown: Record<string, string> = { name: name.trim(), seats: seats.trim(), ...geom };
  const synced = refusal?.fields.filter((f) => f in shown && shown[f] === String(table[f as keyof Table])) ?? [];
  const syncedKey = synced.join();
  useEffect(() => {
    if (!saving && syncedKey) onSynced(syncedKey.split(","));
  }, [saving, syncedKey, onSynced]);

  // The pause timer and the unmount both send what is in the fields then, not what was there when they were set up.
  const latest = useRef({ table, name, seats, geom, problem, onSave, denied });
  latest.current = { table, name, seats, geom, problem, onSave, denied };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const send = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const now = latest.current;
    if (now.denied !== null) return;
    const body: TablePatch = {};
    if (!now.problem.name && now.name.trim() !== now.table.name) body.name = now.name.trim();
    if (!now.problem.seats && Number(now.seats.trim()) !== now.table.seats) body.seats = Number(now.seats.trim());
    if (!now.problem.geom) {
      const g = clampTable({ x: Number(now.geom.x), y: Number(now.geom.y), w: Number(now.geom.w), h: Number(now.geom.h) });
      if (g.x !== now.table.x || g.y !== now.table.y || g.w !== now.table.w || g.h !== now.table.h) Object.assign(body, g);
      // A number past the edge of the grid is pulled back inside, and the field shows where the table went.
      else setGeom({ x: String(g.x), y: String(g.y), w: String(g.w), h: String(g.h) });
    }
    if (Object.keys(body).length) now.onSave(body);
  }, []);
  const typed = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(send, TYPING_PAUSE_MS);
  };
  // Selecting another table mid-pause still sends what was typed.
  useEffect(() => () => {
    if (timer.current) send();
  }, [send]);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <FieldsLocked locked={denied !== null}>
      <TextField label="Name" value={name} onChange={(v) => { setName(v); typed(); }} onBlur={send} isInvalid={!!(problem.name ?? refused("name"))} errorMessage={problem.name ?? refused("name")} />
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Seats" numeric inputMode="numeric" value={seats} onChange={(v) => { setSeats(v); typed(); }} onBlur={send} isInvalid={!!(problem.seats ?? refused("seats"))} errorMessage={problem.seats ?? refused("seats")} />
        <Select label="Shape" selectedKey={table.shape} onSelectionChange={(k) => k && k !== table.shape && onSave({ shape: k as "rect" | "round" | "square" })} items={SHAPES} />
      </div>
      <Select label="Area" selectedKey={table.area_id} onSelectionChange={(k) => k && k !== table.area_id && onSave({ area_id: k })} items={areas.map((a) => ({ id: a.id, label: a.name }))} />
      {/* The plan is the way to place a table; its grid position and size, in cells, are here for whoever needs them.
          Closed for every table selected; nothing remembers it open. */}
      <details className="group">
        <summary className="inline-flex min-h-8 cursor-default list-none items-center gap-1 rounded-[6px] text-[13px] text-ink-2 outline-none select-none hover:text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
          <Icon icon={ChevronRight} size={14} className="transition-transform duration-[120ms] group-open:rotate-90" />
          Advanced
        </summary>
        <div className="flex flex-col gap-2 pt-2">
          <div className="grid grid-cols-4 gap-2">
            {(["x", "y", "w", "h"] as const).map((k) => (
              <TextField key={k} label={k.toUpperCase()} numeric inputMode="numeric" value={geom[k]} onChange={(v) => { setGeom((g) => ({ ...g, [k]: v })); typed(); }} onBlur={send} isInvalid={!!problem.geom && (int(geom[k]) === null || ((k === "w" || k === "h") && !int(geom[k])))} />
            ))}
          </div>
          {problem.geom ? (
            <p role="alert" className="text-caption text-status-alert">
              {problem.geom}
            </p>
          ) : null}
        </div>
      </details>
      </FieldsLocked>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" className={table.archived ? greyPill : greyPillAlert} onPress={() => (table.archived ? onSave({ archived: false }) : confirm.ask({ title: `Archive ${table.name}?`, body: "It leaves the floor plan on the POS. Past orders keep it. You can restore it later.", confirmLabel: "Archive table", cancelLabel: "Keep the table", onConfirm: () => onSave({ archived: true }) }))} isDisabled={saving || denied !== null}>
          {table.archived ? "Restore" : "Archive"}
        </Button>
        {/* In the place Save table had: what happens to a change, and that the last one has gone through. */}
        {/* The live region stays mounted (so its first words are announced); it says something once there is a save to report. */}
        {denied === null ? (
          <p role="status" className="text-[12.5px] text-ink-3">
            {/* A value on screen that cannot be sent (seats 100, no name) is not saved either, whatever went before it. */}
            {saving ? "Saving…" : error || problem.name || problem.seats || problem.geom ? "Not saved yet." : saved ? "Saved" : null}
          </p>
        ) : null}
        {confirm.dialog}
      </div>
      {error && !saving ? (
        <p role="alert" className="text-caption text-status-alert">
          {error.message}
          {error.remedy ? ` ${error.remedy}` : ""}
        </p>
      ) : null}
      {denied ? <p className="text-[12.5px] text-ink-3">{denied}</p> : null}
      <section className="flex flex-col gap-2.5 border-t border-rule-subtle pt-4">
        <SectionLabel>QR code</SectionLabel>
        {canRotateQr ? <RotateQrButton table={table} canRotate /> : <p className="text-[12.5px] text-ink-3">The code on {table.name} is printed on the QR sheet. Downloading the sheet and replacing a code need an Admin.</p>}
      </section>
    </form>
  );
}

/** A decor rectangle's details: its optional text, saved as a table's name is (on leaving the field, Enter or a pause), and Delete. */
function DecorPanel({ decor, onSave, saving, denied, refusal, onSynced }: { decor: Decor; onSave: (body: DecorPatch) => void; saving: boolean; denied: string | null; refusal: { error: ApiError; fields: string[] } | null; onSynced: (fields: string[]) => void }) {
  const confirm = useConfirm();
  const error = refusal?.error ?? null;
  const [text, setText] = useState(decor.label ?? "");
  const tooLong = text.trim().length > 24 ? "Up to 24 characters" : undefined;
  const refused = serverFieldErrors(error).find((e) => e.field === "label")?.message;
  // A refused text typed back to the register's value has nothing left unsaved, as on a table. A refused move, size or
  // Delete stays on show until a later save of the shape goes through (onSuccess), as a table's refused choice does.
  const syncedKey = refusal?.fields.filter((f) => f === "label" && (text.trim() || null) === decor.label).join() ?? "";
  useEffect(() => {
    if (!saving && syncedKey) onSynced(syncedKey.split(","));
  }, [saving, syncedKey, onSynced]);
  const latest = useRef({ decor, text, tooLong, onSave, denied });
  latest.current = { decor, text, tooLong, onSave, denied };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const send = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const now = latest.current;
    const label = now.text.trim() || null;
    if (now.denied === null && !now.tooLong && label !== now.decor.label) now.onSave({ label });
  }, []);
  useEffect(() => () => {
    if (timer.current) send();
  }, [send]);
  const name = DECOR_NAMES[decor.kind].toLowerCase();
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <FieldsLocked locked={denied !== null}>
        <TextField label="Text" value={text} onChange={(v) => { setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(send, TYPING_PAUSE_MS); }} onBlur={send} isInvalid={!!(tooLong ?? refused)} errorMessage={tooLong ?? refused} />
      </FieldsLocked>
      <div>
        <Button variant="secondary" className={greyPillAlert} isDisabled={saving || denied !== null} onPress={() => confirm.ask({ title: `Delete this ${name}?`, body: "It leaves the floor plan here and on the POS.", confirmLabel: `Delete ${name}`, cancelLabel: `Keep the ${name}`, onConfirm: () => onSave({ archived: true }) })}>
          Delete
        </Button>
        {confirm.dialog}
      </div>
      {error && !saving ? (
        <p role="alert" className="text-caption text-status-alert">
          {error.message}
          {error.remedy ? ` ${error.remedy}` : ""}
        </p>
      ) : null}
      {denied ? <p className="text-[12.5px] text-ink-3">{denied}</p> : null}
    </form>
  );
}
