"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, DataTable, EmptyState, InlineError, Sheet, Switch, type DataTableColumn, Pill, FieldsLocked, useLocale } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { greyPill, greyPillAlert, SheetSection, TwoLine } from "@/components/office/parts";
import { applyServerErrors } from "@/components/office/server-errors";
import { RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { useSession } from "@/lib/session-context";
import { formatRounding } from "@/lib/format";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { TenderType } from "@/lib/api/types";
import { keys } from "@/lib/query";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";
import { placeError, tenderPlaces } from "@/lib/tender-order";

type SheetState = { mode: "create" } | { mode: "edit"; tender: TenderType } | null;

/** `places` is how many places the Order field may take: the live methods, plus one for a new method. */
const schema = (places: () => number) =>
  z.object({
    name: z.string().trim().min(1, "Enter a name"),
    is_cash: z.boolean(),
    opens_drawer: z.boolean(),
    is_terminal: z.boolean(),
    requires_approval: z.boolean(),
    requires_reference: z.boolean(),
    sort: z.string().superRefine((v, ctx) => {
      const message = placeError(v, places());
      if (message) ctx.addIssue({ code: "custom", message });
    }),
  });
type Values = z.infer<ReturnType<typeof schema>>;

// "Order" is the method's place in the list, 1 first, as the POS offers them; the stored numbers are never shown.
const defaults = (t: TenderType | null, place: number | undefined): Values => ({ name: t?.name ?? "", is_cash: t?.is_cash ?? false, opens_drawer: t?.opens_drawer ?? false, is_terminal: t?.is_terminal ?? false, requires_approval: t?.requires_approval ?? true, requires_reference: t?.requires_reference ?? false, sort: place ? String(place) : "" });

/** Payment methods (the API says tender). */
/** Settings › Payment methods. The register and the API call them tender types; people see "payment methods". */
export function PaymentMethodsView({ initialTenders }: { initialTenders: TenderType[] }) {
  const cashRounding = Boolean(useSession().merchant.settings.cash_rounding_increment);
  const canCreate = useCan("tender_types.create");
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const tenders = useQuery({
    queryKey: keys.tenderTypes,
    queryFn: () => req(api.GET("/v1/tender-types", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    initialData: initialTenders,
  });
  const rows = tenders.data.filter((t) => showArchived || !t.archived);
  const places = tenderPlaces(tenders.data);

  const columns: DataTableColumn<TenderType>[] = [
    // "Order" means one thing in the list and the sheet: the method's place as the POS lists them, 1, 2, 3 with no gaps
    // (A P19), and the sheet edits that same place. An archived method has none.
    { key: "sort", header: "Order", numeric: true, sortable: true, width: 80, sortValue: (t) => places.get(t.id) ?? Number.MAX_SAFE_INTEGER, render: (t) => places.get(t.id) ?? "—" },
    // How each is taken is in the Cash and Card terminal columns, so "Card" and "Card (terminal)" read as two different
    // things (A P19) without a second line restating them. A pill only for an archived method.
    {
      key: "name",
      header: "Payment method",
      isRowHeader: true,
      sortable: true,
      width: "2fr",
      render: (t) => (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-ink">
          {t.name}
          {t.archived ? <Pill size="sm" tone="neutral">Archived</Pill> : null}
        </span>
      ),
    },
    // Rounding is named only while the merchant has it on (review 2, N11).
    { key: "is_cash", header: "Cash", render: (t) => (t.is_cash ? (cashRounding ? "Yes · rounding applies" : "Yes") : "—") },
    { key: "opens_drawer", header: "Opens drawer", render: (t) => (t.opens_drawer ? "Yes" : "—") },
    // A provider-linked method names its provider and terminal (live-test E-L10); a by-hand terminal is keyed in.
    { key: "is_terminal", header: "Card terminal", render: (t) => ((t as { provider?: string | null }).provider ? <TwoLine primary={`Sent to ${(t as { provider?: string | null }).provider}`} meta={(t as { terminal_id?: string | null }).terminal_id ? `Terminal ${(t as { terminal_id?: string | null }).terminal_id}` : undefined} /> : t.is_terminal ? "Yes · amount shown to key in" : "—") },
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-end gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
          {canCreate.ok ? (
            <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
            Add payment method
          </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        aria-label="Payment methods"
        columns={columns}
        rows={rows}
        rowKey={(t) => t.id}
        defaultSort={{ column: "sort", direction: "ascending" }}
        onRowAction={(t) => setSheet({ mode: "edit", tender: t })}
        rowClassName={(t) => (t.archived ? "text-ink-2" : undefined)}
        emptyState={<EmptyState variant="centred" title="No payment methods yet" hint="Add Cash and your card terminal to start." />}
      />
      <TenderSheet state={sheet} places={places} onClose={() => setSheet(null)} />
    </>
  );
}

function TenderSheet({ state, places, onClose }: { state: SheetState; places: Map<string, number>; onClose: () => void }) {
  const rounding = useSession().merchant.settings.cash_rounding_increment;
  const { money } = useLocale();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const tender = state?.mode === "edit" ? state.tender : null;
  const place = tender ? places.get(tender.id) : undefined;
  // A new method may also go last, one place beyond the live ones. Read through a ref: the resolver is made once.
  const maxPlace = useRef(0);
  maxPlace.current = places.size + (tender ? 0 : 1);
  const [resolver] = useState(() => zodResolver(schema(() => maxPlace.current)));
  const form = useForm<Values>({ resolver, defaultValues: defaults(tender, place) });
  const reset = form.reset;
  useEffect(() => {
    if (state) reset(defaults(state.mode === "edit" ? state.tender : null, state.mode === "edit" ? places.get(state.tender.id) : undefined));
    // Reset when the sheet opens on another method, not when a save renumbers the list behind it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, reset]);
  // A new method that is neither cash nor a card terminal (a house account) needs approval unless the Admin says otherwise.
  const [isCash, isTerminal] = form.watch(["is_cash", "is_terminal"]);
  useEffect(() => {
    if (!tender && !form.getFieldState("requires_approval").isDirty) form.setValue("requires_approval", !isCash && !isTerminal);
  }, [tender, isCash, isTerminal, form]);
  const settle = async () => {
    await qc.invalidateQueries({ queryKey: keys.tenderTypes });
    onClose();
  };
  const save = useMutation<unknown, ApiError, Values>({
    mutationFn: (v) => {
      // The register takes the place counted from 0 and renumbers the live methods around it. A blank or unchanged place
      // is left out, so the save moves nothing; a new method left blank goes last.
      const wanted = v.sort === "" ? null : Number(v.sort);
      const sort = tender ? (wanted === null || wanted === place ? undefined : wanted - 1) : (wanted ?? places.size + 1) - 1;
      const body = { name: v.name.trim(), is_cash: v.is_cash, opens_drawer: v.opens_drawer, is_terminal: v.is_terminal, requires_approval: v.requires_approval, requires_reference: v.requires_reference, ...(sort === undefined ? {} : { sort }) };
      return tender ? req(api.PATCH("/v1/tender-types/{id}", { params: { path: { id: tender.id } }, body })) : req(api.POST("/v1/tender-types", { body }));
    },
    onSuccess: settle,
    // A refusal that names a field shows under it; the message also stays at the foot of the form.
    onError: (e) => applyServerErrors(form.setError, e, Object.keys(form.getValues())),
  });
  const archive = useMutation<unknown, ApiError, boolean>({
    mutationFn: (archived) => req(api.PATCH("/v1/tender-types/{id}", { params: { path: { id: tender!.id } }, body: { archived } })),
    onSuccess: settle,
  });
  const busy = save.isPending || archive.isPending;
  const mayEdit = useCan("tender_types.update");
  useFreshErrors(state, form.watch(), save, archive);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!busy}
      title={tender ? tender.name : "New payment method"}
      footer={
        <>
          {tender && mayEdit.ok ? (
            <Button variant="secondary" onPress={() => (tender.archived ? archive.mutate(false) : confirm.ask({ title: `Archive ${tender.name}?`, body: "The POS no longer offers it for payment. Payments already taken with it stay on their orders and reports. You can restore it later.", confirmLabel: "Archive payment method", cancelLabel: "Keep the payment method", onConfirm: () => archive.mutate(true) }))} isPending={archive.isPending} className={`mr-auto ${tender.archived ? greyPill : greyPillAlert}`}>
              {tender.archived ? "Restore" : "Archive"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="tender-form" isDisabled={!mayEdit.ok} isPending={save.isPending}>
            {tender ? "Save changes" : "Add payment method"}
          </Button>
        </>
      }
    >
      <form id="tender-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-8">
        <SheetSection>
          {/* An archived method has no place in the order until it is restored. */}
          <div className={tender?.archived ? undefined : "grid gap-4 sm:grid-cols-[1fr_120px]"}>
            <RhfTextField control={form.control} name="name" label="Name" placeholder="Cash" autoFocus={!tender} />
            {tender?.archived ? null : <RhfTextField control={form.control} name="sort" label="Order" numeric inputMode="numeric" placeholder={String(place ?? places.size + 1)} />}
          </div>
        </SheetSection>
        {(tender as { provider?: string | null } | null)?.provider ? (
          // The provider is set where the payment provider is configured; its own sheet says which it is (E-L10).
          <SheetSection title="Payment provider">
            <TwoLine primary={`Sent to ${(tender as { provider?: string | null }).provider}`} meta={(tender as { terminal_id?: string | null }).terminal_id ? `Terminal ${(tender as { terminal_id?: string | null }).terminal_id}` : "The amount goes to the terminal and the bill updates when the guest has paid."} />
          </SheetSection>
        ) : null}
        <SheetSection title="Behaviour">
          <RhfSwitch control={form.control} name="is_cash" description={rounding ? `Rounded to ${formatRounding(rounding, money)}; change is worked out.` : "Change is worked out."}>
            Cash
          </RhfSwitch>
          <RhfSwitch control={form.control} name="opens_drawer">
            Opens the drawer
          </RhfSwitch>
          <RhfSwitch control={form.control} name="is_terminal">
            Card terminal
          </RhfSwitch>
          <RhfSwitch control={form.control} name="requires_approval" description="A Cashier needs a Manager's PIN to take a payment this way.">
            Needs a manager's approval
          </RhfSwitch>
          <RhfSwitch control={form.control} name="requires_reference" description="The payment is refused without a reference, such as an account, a room or a voucher number.">
            Needs a reference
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
