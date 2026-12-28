"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { PRINTER_HOST, PRINTER_HOST_HINT } from "@sail/shared";
import { Button, Icon, InlineError, Sheet, TagsField, FieldsLocked } from "@sail/ui";
import { ChevronRight } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Controller, type FieldErrors, useForm } from "react-hook-form";
import { z } from "zod";
import { ORDER_TYPES, ORDER_TYPE_LABEL } from "@/components/backoffice/labels";
import { SOURCE_LABEL, type CreatedJob, type Printer, type PrinterCreate, type PrinterPatch } from "@/components/backoffice/register";
import { Warnings } from "@/components/backoffice/Warnings";
import { FormSection, RhfCheckboxGroup, RhfSelect, RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Station } from "@/lib/api/types";
import { useFreshErrors } from "@/lib/fresh-errors";
import { greyPill, greyPillAlert } from "@/components/office/parts";

export type PrinterSheetState = { mode: "create" } | { mode: "edit"; printer: Printer } | null;

const NONE = "__none__";

const Schema = z.object({
  name: z.string().trim().min(1, "Enter a name"),
  ip: z.string().trim().regex(PRINTER_HOST, PRINTER_HOST_HINT),
  port: z.string().regex(/^\d+$/, "Enter a port number").refine((v) => Number(v) >= 1 && Number(v) <= 65535, "Ports run from 1 to 65535"),
  paper_width: z.enum(["80mm", "58mm"]),
  role: z.enum(["kitchen", "receipt"]),
  station_id: z.string(),
  include_tags: z.array(z.string()),
  exclude_tags: z.array(z.string()),
  order_types: z.array(z.enum(ORDER_TYPES)),
  sources: z.array(z.enum(["pos", "guest"])),
  copies: z.string().regex(/^\d+$/, "Enter a number").refine((v) => Number(v) >= 1 && Number(v) <= 5, "1 to 5 copies"),
  backup_printer_id: z.string(),
  is_default_kitchen: z.boolean(),
  supports_status: z.boolean(),
  code_page_cjk: z.boolean(),
  cut: z.boolean(),
  beep: z.boolean(),
});
type Values = z.infer<typeof Schema>;

function defaults(p: Printer | null): Values {
  return {
    name: p?.name ?? "",
    ip: p?.ip ?? "",
    port: String(p?.port ?? 9100),
    paper_width: p?.paper_width ?? "80mm",
    role: p?.role ?? "kitchen",
    station_id: p?.station_id ?? NONE,
    include_tags: p?.include_tags ?? [],
    exclude_tags: p?.exclude_tags ?? [],
    order_types: (p?.order_types ?? []) as Values["order_types"],
    sources: (p?.sources ?? []) as Values["sources"],
    copies: String(p?.copies ?? 1),
    backup_printer_id: p?.backup_printer_id ?? NONE,
    is_default_kitchen: p?.is_default_kitchen ?? false,
    supports_status: p?.supports_status ?? true,
    code_page_cjk: p?.code_page_cjk ?? false,
    cut: p?.cut ?? true,
    beep: p?.beep ?? false,
  };
}

function toBody(v: Values): PrinterPatch {
  const kitchen = v.role === "kitchen";
  return {
    name: v.name.trim(),
    ip: v.ip.trim(),
    port: Number(v.port),
    paper_width: v.paper_width,
    role: v.role,
    station_id: v.station_id === NONE ? null : v.station_id,
    include_tags: kitchen ? v.include_tags : [],
    exclude_tags: kitchen ? v.exclude_tags : [],
    order_types: kitchen ? v.order_types : [],
    sources: kitchen ? v.sources : [],
    copies: Number(v.copies),
    backup_printer_id: v.backup_printer_id === NONE ? null : v.backup_printer_id,
    is_default_kitchen: kitchen ? v.is_default_kitchen : false,
    supports_status: v.supports_status,
    code_page_cjk: v.code_page_cjk,
    cut: v.cut,
    beep: v.beep,
  };
}

/** Create or edit a printer. The backup picker only offers printers of the same role. */
export function PrinterSheet({ state, outletId, printers, stations, canEdit, onClose }: { state: PrinterSheetState; outletId: string; printers: Printer[]; stations: Station[]; canEdit: boolean; onClose: () => void }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const printer = state?.mode === "edit" ? state.printer : null;
  const form = useForm<Values>({ resolver: zodResolver(Schema), defaultValues: defaults(printer) });
  const [warnings, setWarnings] = useState<string[]>([]);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const reset = form.reset;
  useEffect(() => {
    if (state) {
      reset(defaults(state.mode === "edit" ? state.printer : null));
      setWarnings([]);
      setTestNote(null);
      setAdvancedOpen(false);
    }
  }, [state, reset]);
  // A save with a bad port opens Advanced so the error shows; when the port is the only error, the focus goes to it on
  // the next frame, once the just-opened details lets a field inside take it.
  const onInvalid = (errors: FieldErrors<Values>) => {
    if (!errors.port) return;
    setAdvancedOpen(true);
    if (Object.keys(errors).length === 1) requestAnimationFrame(() => form.setFocus("port"));
  };

  const role = form.watch("role");
  const stationId = form.watch("station_id");
  const isDefaultKitchen = form.watch("is_default_kitchen");
  const backups = printers.filter((p) => p.id !== printer?.id && !p.archived && p.role === role);

  const settle = async (w: string[]) => {
    await qc.invalidateQueries({ queryKey: ["printers"] });
    if (w.length) setWarnings(w);
    else onClose();
  };
  const save = useMutation<{ data: Printer; warnings: string[] }, ApiError, Values>({
    mutationFn: async (v) => {
      const body = toBody(v);
      if (printer) return req(api.PATCH("/v1/printers/{id}", { params: { path: { id: printer.id } }, body }));
      const create: PrinterCreate = { ...(body as Omit<PrinterCreate, "outlet_id">), outlet_id: outletId, name: body.name!, ip: body.ip! };
      return req(api.POST("/v1/printers", { body: create }));
    },
    onSuccess: (r) => settle(r.warnings),
  });
  const archive = useMutation<{ data: Printer; warnings: string[] }, ApiError, boolean>({
    mutationFn: (archived) => req(api.PATCH("/v1/printers/{id}", { params: { path: { id: printer!.id } }, body: { archived } })),
    onSuccess: (r) => settle(r.warnings),
  });
  const test = useMutation<{ data: CreatedJob[]; warnings: string[] }, ApiError>({
    mutationFn: () => req(api.POST("/v1/printers/{id}/test", { params: { path: { id: printer!.id } }, body: {} })),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["print-jobs"] });
      setTestNote(`Test page queued for ${printer!.name}.`);
      if (r.warnings.length) setWarnings(r.warnings);
    },
  });
  const busy = save.isPending || archive.isPending;

  useFreshErrors(state, form.watch(), save, archive, test);
  return (
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!busy}
      width="lg"
      title={printer ? printer.name : "New printer"}
      description={printer ? <span className="font-mono">{printer.ip}:{printer.port}</span> : undefined}
      footer={
        <>
          {printer && canEdit ? (
            <Button variant="secondary" onPress={() => (printer.archived ? archive.mutate(false) : confirm.ask({ title: `Archive ${printer.name}?`, body: "Tickets stop printing on it. You can restore it later.", confirmLabel: "Archive printer", cancelLabel: "Keep the printer", onConfirm: () => archive.mutate(true) }))} isPending={archive.isPending} isDisabled={save.isPending} className={`mr-auto ${printer.archived ? greyPill : greyPillAlert}`}>
              {printer.archived ? "Restore printer" : "Archive printer…"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={busy}>
            {canEdit ? "Cancel" : "Close"}
          </Button>
          {canEdit ? (
            <Button variant="primary" type="submit" form="printer-form" isPending={save.isPending} isDisabled={archive.isPending}>
              {printer ? "Save changes" : "Add printer"}
            </Button>
          ) : null}
        </>
      }
    >
      <form id="printer-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v), onInvalid)} className="flex flex-col gap-8">
        <fieldset disabled={!canEdit} className="contents">
        <FieldsLocked locked={!canEdit}>
          <FormSection>
            <RhfTextField control={form.control} name="name" label="Name" placeholder="Kitchen · Wok" autoFocus={!printer} />
            <RhfTextField control={form.control} name="ip" label="IP address" placeholder="192.168.1.50" mono description="Give the printer a fixed or reserved address on the LAN." />
            <div className="grid gap-3 sm:grid-cols-2">
              <RhfSelect
                control={form.control}
                name="role"
                label="Role"
                items={[
                  { id: "kitchen", label: "Kitchen", description: "Kitchen and void tickets, routed by tags." },
                  { id: "receipt", label: "Receipt", description: "Bills, receipts, refund receipts and the Z-report." },
                ]}
              />
              <RhfSelect
                control={form.control}
                name="paper_width"
                label="Paper width"
                items={[
                  { id: "80mm", label: "80 mm" },
                  { id: "58mm", label: "58 mm" },
                ]}
              />
            </div>
            <RhfSelect
              control={form.control}
              name="station_id"
              label="Station"
              // What binding to a station does, said once one is picked.
              description={stationId === NONE ? undefined : role === "kitchen" ? "A station-bound kitchen printer only takes items fired from that station (a bar printer at the bar station)." : "The station whose receipts print here. Set it on the station too."}
              items={[{ id: NONE, label: "Any station", description: "Serves the whole outlet." }, ...stations.filter((s) => !s.archived).map((s) => ({ id: s.id, label: s.name }))]}
            />
          </FormSection>

          {role === "kitchen" ? (
            <FormSection variant="label" title="What prints here" hint="Blank means everything.">
              <Controller
                control={form.control}
                name="include_tags"
                render={({ field }) => <TagsField label="Items tagged" value={field.value} onChange={field.onChange} placeholder={isDefaultKitchen ? "Items no other printer takes" : "All items"} isDisabled={!canEdit} />}
              />
              <Controller control={form.control} name="exclude_tags" render={({ field }) => <TagsField label="Except items tagged" value={field.value} onChange={field.onChange} placeholder="drinks…" isDisabled={!canEdit} />} />
              <RhfCheckboxGroup control={form.control} name="order_types" label="Order types" columns={2} options={ORDER_TYPES.map((t) => ({ id: t, label: ORDER_TYPE_LABEL[t]! }))} />
              <RhfCheckboxGroup control={form.control} name="sources" label="Ordered on" columns={2} options={(["pos", "guest"] as const).map((s) => ({ id: s, label: SOURCE_LABEL[s]! }))} />
              <RhfSwitch control={form.control} name="is_default_kitchen" description="Receives items that match no other printer. One per outlet.">
                Default kitchen printer
              </RhfSwitch>
            </FormSection>
          ) : null}

          <FormSection variant="label" title="Output">
            <div className="grid gap-3 sm:grid-cols-2">
              <RhfTextField control={form.control} name="copies" label="Copies" numeric inputMode="numeric" />
              <RhfSelect
                control={form.control}
                name="backup_printer_id"
                label="Backup printer if this fails"
                items={[{ id: NONE, label: "No backup" }, ...backups.map((p) => ({ id: p.id, label: p.name, description: `${p.ip}:${p.port}` }))]}
              />
            </div>
            <RhfSwitch control={form.control} name="code_page_cjk">
              Print Chinese, Japanese, Korean names
            </RhfSwitch>
            <RhfSwitch control={form.control} name="cut">
              Cut after each ticket
            </RhfSwitch>
            <RhfSwitch control={form.control} name="beep">
              Beep on kitchen tickets
            </RhfSwitch>
            {/* Rarely changed: the port and the status check, out of the way as the pricing rule's Exclusions are. */}
            <details className="group" open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}>
              <summary className="inline-flex min-h-8 cursor-default list-none items-center gap-1 rounded-[6px] text-[13px] text-ink-2 outline-none select-none hover:text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
                <Icon icon={ChevronRight} size={14} className="transition-transform duration-[120ms] group-open:rotate-90" />
                Advanced
              </summary>
              <div className="flex flex-col gap-4 pt-2">
                <RhfTextField control={form.control} name="port" label="Port" numeric inputMode="numeric" className="sm:max-w-[160px]" />
                <RhfSwitch control={form.control} name="supports_status">
                  Check paper and cover before printing
                </RhfSwitch>
              </div>
            </details>
          </FormSection>
        </FieldsLocked>
        </fieldset>

        {printer && !printer.archived ? (
          <FormSection variant="label" title="Test print">
            <div className="flex flex-wrap items-center gap-3">
              <Button onPress={() => test.mutate()} isPending={test.isPending} isDisabled={!canEdit}>
                Test print
              </Button>
              {testNote ? <span className="text-caption text-ink-2">{testNote}</span> : null}
            </div>
            <InlineError error={test.error} />
          </FormSection>
        ) : null}

        <Warnings warnings={warnings} />
        <InlineError error={save.error ?? archive.error} />
      </form>
      {confirm.dialog}
    </Sheet>
  );
}
