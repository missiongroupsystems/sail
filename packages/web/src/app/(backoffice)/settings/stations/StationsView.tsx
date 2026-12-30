"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Button, DataTable, Dialog, FieldText, EmptyState, InlineError, Sheet, StatusDot, Switch, type DataTableColumn, Pill, FieldsLocked } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { LOGO_HINT } from "@sail/shared";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { CellWithLogo, greyPill, greyPillAlert, SheetSection, WithLogo } from "@/components/office/parts";
import { applyServerErrors } from "@/components/office/server-errors";
import { CHANNEL_LABEL, label } from "@/components/backoffice/labels";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { useScope } from "@/components/ScopeState";
import { PairingPanel } from "@/components/backoffice/PairingPanel";
import { plural } from "@/components/backoffice/register";
import { RhfCheckboxGroup, RhfSelect, RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { ImageField } from "@/components/forms/ImageField";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, Outlet, Station } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { keys } from "@/lib/query";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";

const HOME_LABEL: Record<string, string> = { floor: "Floor plan", takeaway: "New takeaway order" };

/** "Lock after": seconds as the select's key; "default" is the register's idle limit, "0" locks after each order. */
const LOCK_AFTER = [
  { id: "default", label: "Default" },
  { id: "0", label: "After each order" },
  { id: "30", label: "30 seconds" },
  { id: "60", label: "1 minute" },
  { id: "180", label: "3 minutes" },
  { id: "300", label: "5 minutes" },
  { id: "900", label: "15 minutes" },
];
const lockAfterKey = (seconds: number | null | undefined) => (seconds == null ? "default" : String(seconds));
/**
 * The choices for a station: a time saved through the API that is none of them (20 seconds, 2 minutes) shows as its
 * own choice, in its place by length, rather than an empty select. The register's idle limit is not known here; a
 * longer choice is refused under the field when saved.
 */
function lockAfterItems(seconds: number | null | undefined): { id: string; label: string }[] {
  if (seconds == null || LOCK_AFTER.some((o) => o.id === String(seconds))) return LOCK_AFTER;
  const label = seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
  const at = LOCK_AFTER.findIndex((o) => o.id !== "default" && Number(o.id) > seconds);
  const items = [...LOCK_AFTER];
  items.splice(at < 0 ? items.length : at, 0, { id: String(seconds), label });
  return items;
}

/** "No choice" in a select, whose keys cannot be empty. */
const NONE = "none";

type SheetState = { mode: "create" } | { mode: "edit"; station: Station } | null;

// A station has no brand of its own to choose: it is on its outlet's brand, shown read-only in the sheet.
const Schema = z.object({
  name: z.string().trim().min(1, "Enter a name"),
  pay_before_firing: z.boolean(),
  seats_enabled: z.boolean(),
  home: z.enum(["floor", "takeaway"]),
  auto_lock: z.string(),
  kind: z.enum(["pos", "display", "customer"]),
  display_destination_ids: z.array(z.string()),
  /* A customer display's own: NONE stands for a choice left out. */
  shows_station_id: z.string(),
  waiting_channel_link_id: z.string(),
  payment_tender_type_id: z.string(),
  payment_image_url: z.string(),
})
  .refine((v) => v.kind !== "customer" || v.shows_station_id !== "", { path: ["shows_station_id"], message: "Choose the POS station it shows" })
  .refine((v) => !v.payment_image_url || v.payment_tender_type_id !== NONE, { path: ["payment_tender_type_id"], message: "Choose the payment method the image is for" });
type Values = z.infer<typeof Schema>;

function defaults(s: Station | null): Values {
  return { name: s?.name ?? "", pay_before_firing: s?.pay_before_firing ?? false, seats_enabled: s?.seats_enabled ?? true, home: s?.home ?? "floor", auto_lock: lockAfterKey(s?.auto_lock_seconds), kind: s?.kind ?? "pos", display_destination_ids: s?.display_destination_ids ?? [], shows_station_id: s?.shows_station_id ?? "", waiting_channel_link_id: s?.waiting_channel_link_id ?? NONE, payment_tender_type_id: s?.payment_tender_type_id ?? NONE, payment_image_url: s?.payment_image_url ?? "" };
}

export function StationsView({
  outlets,
  brands,
  scope: rendered,
  initialOutletId,
  initialStations,
}: {
  outlets: Outlet[];
  brands: Brand[];
  scope: Scope;
  initialOutletId: string | null;
  initialStations: Station[];
}) {
  const canCreate = useCan("stations.create");
  // The outlet and brand chosen in this tab, as on every page with the outlet row.
  const { outletId, setOutletId } = useOutletChoice(outlets, rendered, initialOutletId);
  const scope = useScope(rendered);
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);

  const stations = useQuery({
    queryKey: keys.stations(outletId ?? ""),
    // Archived stations come back only when asked (a register without the flag ignores it and lists the active ones).
    queryFn: () => req(api.GET("/v1/outlets/{id}/stations", { params: { path: { id: outletId! }, query: { include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialStations : undefined,
  });

  const brandOf = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const rows = (stations.data ?? []).filter((s) => (showArchived || !s.archived) && (!scope.brandId || !s.brand_id || s.brand_id === scope.brandId));

  // Only a live POS station can be shown: one archived since leaves its customer display with nothing to show.
  const posStations = (stations.data ?? []).filter((s) => s.kind === "pos" && !s.archived);
  const stationNames = new Map(posStations.map((s) => [s.id, s.name]));

  const columns: DataTableColumn<Station>[] = [
    { key: "name", header: "Name", sortable: true, isRowHeader: true, width: "1.4fr", render: (s) => (
        // The Home screen column says POS, kitchen display or customer display; a pill only for an archived station.
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-ink [overflow-wrap:anywhere]">
          {s.name}
          {s.archived ? <Pill size="sm" tone="neutral">Archived</Pill> : null}
        </span>
      ) },
    // One brand would repeat on every row: the column shows only when there is a brand to tell apart.
    ...(brands.length > 1 ? [{ key: "brand_id", header: "Brand", sortable: true, sortValue: (s: Station) => (s.brand_id ? brandOf.get(s.brand_id)?.name : ""), render: (s: Station) => <span className="text-ink-2">{s.brand_id ? <CellWithLogo logo={brandOf.get(s.brand_id)?.logo_url}>{brandOf.get(s.brand_id)?.name ?? "Unknown brand"}</CellWithLogo> : "—"}</span> } satisfies DataTableColumn<Station>] : []),
    { key: "pay_before_firing", header: "Pay before sending", sortable: true, render: (s) => (s.pay_before_firing ? "Yes" : "—") },
    { key: "seats_enabled", header: "Order by seat", sortable: true, render: (s) => (s.seats_enabled ? "On" : "Off") },
    { key: "home", header: "Home screen", sortable: true, render: (s) => (s.kind === "customer" ? <CustomerDisplayCell shows={stationNames.get(s.shows_station_id ?? "")} /> : s.kind === "display" ? (s.display_destination_ids.length ? "Kitchen display" : <StatusDot status="alert" label="Kitchen display · shows nothing yet" />) : (HOME_LABEL[s.home] ?? s.home)) },
    {
      key: "paired",
      header: "Pairing",
      sortable: true,
      render: (s) => (s.paired ? <StatusDot status="paid" label={s.device_label ? `Paired · ${s.device_label}` : "Paired"} /> : <Pill size="sm" tone="neutral">Not paired</Pill>),
    },
  ];


  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-4">
          <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
        </div>
        {canCreate.ok ? (
          <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })} isDisabled={!outletId}>
          Add station
        </Button>
        ) : null}
      </div>

      {outlets.length === 0 ? (
        <EmptyState title="No outlets yet" hint="Stations belong to an outlet. Add an outlet first." />
      ) : (
        <DataTable
          aria-label="Stations"
          columns={columns}
          rows={rows}
          rowKey={(s) => s.id}
          isLoading={stations.isPending}
          defaultSort={{ column: "name", direction: "ascending" }}
          onRowAction={(s) => setSheet({ mode: "edit", station: s })}
          rowClassName={(s) => (s.archived ? "text-ink-2" : undefined)}
          emptyState={<EmptyState variant="centred" title="No stations at this outlet" hint="Select Add station, then pair a device to it." />}
        />
      )}
      <InlineError error={stations.error} className="mt-4" />

      {outletId ? <StationSheet state={sheet} posStations={posStations} live={sheet?.mode === "edit" ? stations.data?.find((s) => s.id === sheet.station.id) : undefined} outletId={outletId} brand={brands.filter((b) => !b.archived).length > 1 ? (brandOf.get(outlets.find((o) => o.id === outletId)?.brand_id ?? "") ?? null) : null} onClose={() => setSheet(null)} /> : null}
    </>
  );
}

function CustomerDisplayCell({ shows }: { shows: string | undefined }) {
  return shows ? <>Customer display for {shows}</> : <StatusDot status="alert" label="Customer display · shows nothing yet" />;
}

function StationSheet({ state, live, posStations, outletId, brand, onClose }: { state: SheetState; /** The outlet's live POS stations, for a customer display to show one of. */ posStations: Station[]; live: Station | undefined; outletId: string; /** The outlet's brand, which every station of the outlet is on; null when the merchant has one brand. */ brand: Brand | null; onClose: () => void }) {
  const qc = useQueryClient();
  const station = state?.mode === "edit" ? state.station : null;
  // The subtitle follows the stations list, which the pairing panel refreshes while a code is out, so it says Paired
  // once the iPad pairs. The form keeps the station it was opened with.
  const now = live ?? station;
  const form = useForm<Values>({ resolver: zodResolver(Schema), defaultValues: defaults(station) });
  const reset = form.reset;
  useEffect(() => {
    if (state) reset(defaults(state.mode === "edit" ? state.station : null));
  }, [state, reset]);

  const settle = async () => {
    await qc.invalidateQueries({ queryKey: ["stations", outletId] });
    onClose();
  };

  const kind = form.watch("kind");
  const destinationIds = form.watch("display_destination_ids");
  const destinations = useQuery({
    queryKey: [...keys.displayDestinations(outletId), { includeArchived: false }],
    queryFn: () => req(api.GET("/v1/display-destinations", { params: { query: { outlet_id: outletId } } })).then((r) => r.data),
    enabled: state !== null && kind === "display",
  });
  const links = useQuery({
    queryKey: ["channel-links", "all", outletId],
    queryFn: () => req(api.GET("/v1/channel-links", { params: { query: { outlet_id: outletId } } })).then((r) => r.data),
    enabled: state !== null && kind === "customer",
  });
  const tenders = useQuery({
    queryKey: ["tender-types", "live"],
    queryFn: () => req(api.GET("/v1/tender-types")).then((r) => r.data),
    enabled: state !== null && kind === "customer",
  });
  const paymentImage = form.watch("payment_image_url");

  const save = useMutation<Station, ApiError, Values>({
    mutationFn: async (v) => {
      // A display shows destinations and has no menu or service settings of its own.
      // The lock is sent only when changed, so a station saved before the register's limit was lowered still saves.
      const autoLock = v.auto_lock !== lockAfterKey(station?.auto_lock_seconds) ? { auto_lock_seconds: v.auto_lock === "default" ? null : Number(v.auto_lock) } : {};
      const chosen = (id: string) => (id === NONE || id === "" ? null : id);
      const customer = { shows_station_id: chosen(v.shows_station_id), waiting_channel_link_id: chosen(v.waiting_channel_link_id), payment_tender_type_id: chosen(v.payment_tender_type_id), payment_image_url: v.payment_image_url || null };
      const body = v.kind === "customer" ? { name: v.name.trim(), ...customer } : v.kind === "display" ? { name: v.name.trim(), display_destination_ids: v.display_destination_ids } : { name: v.name.trim(), pay_before_firing: v.pay_before_firing, seats_enabled: v.seats_enabled, home: v.home, ...autoLock };
      const res = station
        ? await req(api.PATCH("/v1/stations/{id}", { params: { path: { id: station.id } }, body }))
        : await req(api.POST("/v1/stations", { body: { ...body, kind: v.kind, outlet_id: outletId } }));
      return res.data;
    },
    onSuccess: settle,
    // A refusal that names a field shows under it; the message also stays at the foot of the form.
    onError: (e) => applyServerErrors(form.setError, e, Object.keys(form.getValues()), { auto_lock_seconds: "auto_lock" }),
  });
  const archive = useMutation<Station, ApiError, boolean>({
    mutationFn: async (archived) => (await req(api.PATCH("/v1/stations/{id}", { params: { path: { id: station!.id } }, body: { archived } }))).data,
    onSuccess: settle,
  });
  const busy = save.isPending || archive.isPending;
  const [confirmArchive, setConfirmArchive] = useState(false);
  useEffect(() => setConfirmArchive(false), [state]);

  const mayEdit = useCan("stations.update");
  useFreshErrors(state, form.watch(), save, archive);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!busy}
      title={station ? station.name : "New station"}
      // The pairing status stays here: the Pairing panel below says only the moment a device pairs.
      description={
        now ? (
          now.paired ? (
            <StatusDot status="paid" label={now.device_label ? `Paired · ${now.device_label}` : "Paired"} />
          ) : (
            <StatusDot status="neutral" label="Not paired" muted />
          )
        ) : undefined
      }
      footer={
        <>
          {station && mayEdit.ok ? (
            <Button variant="secondary" onPress={() => (station.archived ? archive.mutate(false) : setConfirmArchive(true))} isPending={archive.isPending} isDisabled={save.isPending} className={`mr-auto ${station.archived ? greyPill : greyPillAlert}`}>
              {station.archived ? "Restore station" : "Archive station…"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="station-form" isPending={save.isPending} isDisabled={!mayEdit.ok || archive.isPending}>
            {station ? "Save changes" : "Add station"}
          </Button>
        </>
      }
    >
      <form id="station-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-8">
        {station?.archived ? (
          <p className="rounded-panel bg-surface-2 px-4 py-3 text-[14px] text-ink-2">
            Archived: no device can use it. Restoring brings it back unpaired, so pair a device again afterwards.
          </p>
        ) : null}
        <SheetSection>
          <RhfTextField control={form.control} name="name" label="Name" isRequired placeholder="Counter 1" autoFocus={!station} />
          {station ? null : (
            <RhfSelect
              control={form.control}
              name="kind"
              label="Kind"
              items={[
                { id: "pos", label: "POS station", description: "An iPad that takes orders and payments." },
                { id: "display", label: "Kitchen display", description: "Shows and bumps kitchen tickets, without a PIN." },
                { id: "customer", label: "Customer display", description: "Shows customers their order as the cashier keys it in." },
              ]}
            />
          )}
        </SheetSection>
        {kind === "display" ? (
          <SheetSection title="Kitchen display">
            <RhfCheckboxGroup control={form.control} name="display_destination_ids" label="Shows" options={(destinations.data ?? []).map((d) => ({ id: d.id, label: d.name }))} emptyHint={destinations.isPending ? "Loading…" : "Nothing to show yet. Add a kitchen display in Printing › Printers."} description={destinationIds.length === 0 ? "Tick at least one, or it shows no tickets." : undefined} />
          </SheetSection>
        ) : kind === "customer" ? (
          <>
            <SheetSection title="Customer display">
              <RhfSelect
                control={form.control}
                name="shows_station_id"
                label="Shows the order on"
                placeholder={posStations.length ? "Choose a POS station" : "No POS station at this outlet yet"}
                isRequired
                items={posStations.map((s) => ({ id: s.id, label: s.name }))}
              />
              <RhfSelect
                control={form.control}
                name="waiting_channel_link_id"
                label="Between customers"
                items={[
                  { id: NONE, label: "Logo and welcome only" },
                  ...(links.data ?? []).filter((l) => l.enabled || l.id === station?.waiting_channel_link_id).map((l) => ({ id: l.id, label: `Logo, welcome and the ${label(CHANNEL_LABEL, l.channel)} menu` })),
                ]}
                description="The logo and the colours are the brand’s own, set in Settings › Brands."
              />
            </SheetSection>
            <SheetSection title="Code to scan">
              <RhfSelect
                control={form.control}
                name="payment_tender_type_id"
                label="Payment method"
                items={[{ id: NONE, label: "None" }, ...(tenders.data ?? []).map((t) => ({ id: t.id, label: t.name }))]}
                description="While the cashier has this method chosen, the customer sees the image below with the amount."
              />
              <ImageField
                label="Payment QR code"
                noun="image"
                size={88}
                value={paymentImage}
                onChange={(value) => form.setValue("payment_image_url", value, { shouldDirty: true, shouldValidate: true })}
                onProblem={(message) => form.setError("payment_image_url", { type: "file", message })}
                error={form.formState.errors.payment_image_url?.message}
                hint={`${LOGO_HINT} The customer types the amount in their banking app, so use a code that does not fix one.`}
                isDisabled={!mayEdit.ok}
              />
            </SheetSection>
          </>
        ) : (
          <>
            <SheetSection>
              {/* Not a choice: the outlet belongs to one brand, and so does everything under it. */}
              {brand ? <FieldText label="Brand"><WithLogo logo={brand.logo_url}>{brand.name}</WithLogo></FieldText> : null}
              <RhfSelect
                control={form.control}
                name="home"
                label="Home screen"
                items={[
                  { id: "floor", label: "Floor plan", description: "Dine-in stations." },
                  { id: "takeaway", label: "New takeaway order", description: "Counter stations." },
                ]}
              />
            </SheetSection>
            {/* A field of its own, not one more row under Service; its list opens below it, never over its label. */}
            <SheetSection>
              <RhfSelect control={form.control} name="auto_lock" label="Lock after" shouldFlip={false} items={lockAfterItems(station?.auto_lock_seconds)} description="How long the iPad stays signed in without a touch." />
            </SheetSection>
            <SheetSection title="Service">
              <RhfSwitch control={form.control} name="pay_before_firing" description="An order sent from this station, of any type, goes to the kitchen only once it is paid in full.">
                Pay before sending
              </RhfSwitch>
              <RhfSwitch control={form.control} name="seats_enabled">
                Order by seat
              </RhfSwitch>
            </SheetSection>
          </>
        )}
        {/* How pairing works is said with the code, once one is issued. */}
        {station ? (
          <SheetSection title="Pairing">
            <PairingPanel station={station} />
          </SheetSection>
        ) : null}
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={save.error ?? archive.error} />
      </form>
    </Sheet>
    {station ? (
      <Dialog
        isOpen={confirmArchive}
        onOpenChange={(open) => !open && setConfirmArchive(false)}
        role="alertdialog"
        title={`Archive ${station.name}?`}
        footer={
          <>
            <Button variant="secondary" className={greyPill} onPress={() => setConfirmArchive(false)} isDisabled={archive.isPending}>
              Keep the station
            </Button>
            <Button variant="destructive" isPending={archive.isPending} onPress={() => archive.mutate(true, { onSuccess: () => setConfirmArchive(false) })}>
              Archive station
            </Button>
          </>
        }
      >
        <p>{station.paired ? `The device paired to it${station.device_label ? ` (${station.device_label})` : ""} is signed out at once, and anyone signed in on it is signed out too.` : "It stops appearing on this outlet's lists."} To use it again, restore it and pair a device afresh.</p>
        <InlineError error={archive.error} />
      </Dialog>
    ) : null}
    </>
    </FieldsLocked>
  );
}
