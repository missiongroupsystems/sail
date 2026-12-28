"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, DataTable, EmptyState, Icon, InlineError, Sheet, Switch, type DataTableColumn, Pill, FieldsLocked, useLocale } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { greyPill, greyPillAlert, SheetSection, TwoLine } from "@/components/office/parts";
import { applyServerErrors } from "@/components/office/server-errors";
import { RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { idempotencyKey, req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { VoidReason } from "@/lib/api/types";
import { keys } from "@/lib/query";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";
import { reorderWrites } from "../../menu/categories/reorder";

type SheetState = { mode: "create" } | { mode: "edit"; reason: VoidReason } | null;

const Schema = z.object({ name: z.string().trim().min(1, "Enter a reason"), for_refunds: z.boolean() });
type Values = z.infer<typeof Schema>;
const defaults = (r: VoidReason | null): Values => ({ name: r?.name ?? "", for_refunds: r?.for_refunds ?? false });

/** Reasons staff pick when voiding a sent line or refunding (ReasonPicker). */
export function VoidReasonsView({ initialReasons }: { initialReasons: VoidReason[] }) {
  const canCreate = useCan("void_reasons.create");
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const reasons = useQuery({
    queryKey: [...keys.voidReasons, { includeArchived: true }],
    queryFn: () => req(api.GET("/v1/void-reasons", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    initialData: initialReasons,
  });
  const { locale } = useLocale();
  const qc = useQueryClient();
  const canReorder = useCan("void_reasons.update").ok;
  // The live reasons in the order staff see them (stored number, then name); archived ones after, by name.
  const live = useMemo(() => reasons.data.filter((r) => !r.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale)), [reasons.data, locale]);
  const archived = useMemo(() => reasons.data.filter((r) => r.archived).sort((a, b) => a.name.localeCompare(b.name, locale)), [reasons.data, locale]);
  const rows = showArchived ? [...live, ...archived] : live;
  const nextSort = live.length ? live[live.length - 1]!.sort + 1 : 0;
  // As Categories moves a category: only the rows whose stored number changes are written, one at a time, each with
  // its own key so a quick move back is sent rather than answered from the first.
  const reorder = useMutation<unknown, ApiError, { from: number; to: number }>({
    mutationFn: async ({ from, to }) => {
      for (const w of reorderWrites(live, from, to)) await req(api.PATCH("/v1/void-reasons/{id}", { params: { path: { id: w.id } }, body: { sort: w.sort }, headers: { "Idempotency-Key": idempotencyKey() } }));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.voidReasons }),
  });
  const columns: DataTableColumn<VoidReason>[] = [
    // The reason's place as the POS lists them, 1 first; the Move buttons change it. An archived reason has none.
    { key: "sort", header: "Order", numeric: true, width: 80, render: (r) => { const i = live.findIndex((x) => x.id === r.id); return i < 0 ? "—" : i + 1; } },
    { key: "name", header: "Reason", isRowHeader: true, width: "2fr", render: (r) => <TwoLine primary={r.archived ? <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">{r.name}<Pill size="sm" tone="neutral">Archived</Pill></span> : r.name} /> },
    { key: "for_refunds", header: "Also for refunds", render: (r) => (r.for_refunds ? "Yes" : "—") },
    ...(canReorder
      ? [
          {
            key: "move",
            header: "",
            align: "end",
            render: (r: VoidReason) => {
              const i = live.findIndex((x) => x.id === r.id);
              return i < 0 ? null : (
                <span className="inline-flex items-center">
                  <Button variant="quiet" iconOnly aria-label={`Move ${r.name} up`} isDisabled={i === 0 || reorder.isPending} onPress={() => reorder.mutate({ from: i, to: i - 1 })}>
                    <Icon icon={ArrowUp} size={16} />
                  </Button>
                  <Button variant="quiet" iconOnly aria-label={`Move ${r.name} down`} isDisabled={i >= live.length - 1 || reorder.isPending} onPress={() => reorder.mutate({ from: i, to: i + 1 })}>
                    <Icon icon={ArrowDown} size={16} />
                  </Button>
                </span>
              );
            },
          } satisfies DataTableColumn<VoidReason>,
        ]
      : []),
  ];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-ink-2">“Other” with a typed reason is always available.</p>
        <div className="flex flex-wrap items-center gap-4">
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
          {canCreate.ok ? (
            <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
            Add void reason
          </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        aria-label="Void reasons"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        onRowAction={(r) => setSheet({ mode: "edit", reason: r })}
        rowClassName={(r) => (r.archived ? "text-ink-2" : undefined)}
        emptyState={<EmptyState variant="centred" title="No void reasons yet" hint="Add a few: Wrong item, Guest changed mind, Kitchen error." />}
      />
      <InlineError error={reorder.error} className="mt-4" />
      <ReasonSheet state={sheet} nextSort={nextSort} onClose={() => setSheet(null)} />
    </>
  );
}

function ReasonSheet({ state, nextSort, onClose }: { state: SheetState; nextSort: number; onClose: () => void }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const reason = state?.mode === "edit" ? state.reason : null;
  const form = useForm<Values>({ resolver: zodResolver(Schema), defaultValues: defaults(reason) });
  const reset = form.reset;
  useEffect(() => {
    if (state) reset(defaults(state.mode === "edit" ? state.reason : null));
  }, [state, reset]);
  const settle = async () => {
    await qc.invalidateQueries({ queryKey: keys.voidReasons });
    onClose();
  };
  const save = useMutation<unknown, ApiError, Values>({
    mutationFn: (v) => {
      // Its place is set by the list's Move buttons; a new reason goes last.
      const body = { name: v.name.trim(), for_refunds: v.for_refunds };
      return reason ? req(api.PATCH("/v1/void-reasons/{id}", { params: { path: { id: reason.id } }, body })) : req(api.POST("/v1/void-reasons", { body: { ...body, sort: nextSort } }));
    },
    onSuccess: settle,
    // A refusal that names a field shows under it; the message also stays at the foot of the form.
    onError: (e) => applyServerErrors(form.setError, e, Object.keys(form.getValues())),
  });
  const archive = useMutation<unknown, ApiError, boolean>({
    mutationFn: (archived) => req(api.PATCH("/v1/void-reasons/{id}", { params: { path: { id: reason!.id } }, body: { archived } })),
    onSuccess: settle,
  });
  const busy = save.isPending || archive.isPending;
  const mayEdit = useCan("void_reasons.update");
  useFreshErrors(state, form.watch(), save, archive);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!busy}
      title={reason ? reason.name : "New void reason"}
      footer={
        <>
          {reason && mayEdit.ok ? (
            <Button variant="secondary" onPress={() => (reason.archived ? archive.mutate(false) : confirm.ask({ title: `Archive ${reason.name}?`, body: "The POS no longer offers it when voiding. Voids already recorded keep it. You can restore it later.", confirmLabel: "Archive reason", cancelLabel: "Keep the reason", onConfirm: () => archive.mutate(true) }))} isPending={archive.isPending} className={`mr-auto ${reason.archived ? greyPill : greyPillAlert}`}>
              {reason.archived ? "Restore" : "Archive"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="reason-form" isDisabled={!mayEdit.ok} isPending={save.isPending}>
            {reason ? "Save changes" : "Add void reason"}
          </Button>
        </>
      }
    >
      <form id="reason-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-8">
        <SheetSection>
          <RhfTextField control={form.control} name="name" label="Reason" placeholder="Wrong item" autoFocus={!reason} />
          <RhfSwitch control={form.control} name="for_refunds">
            Also a refund reason
          </RhfSwitch>
        </SheetSection>
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={save.error ?? archive.error} />
      </form>
      {confirm.dialog}
    </Sheet>
    </FieldsLocked>
  );
}
