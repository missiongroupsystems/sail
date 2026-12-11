"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Button, DataTable, EmptyState, InlineError, Sheet, TagsField, TextField, type DataTableColumn, Pill, FieldsLocked } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { greyPill, SheetSection, TwoLine, WithLogo } from "@/components/office/parts";
import { CHANNEL_LABEL } from "@/components/backoffice/labels";
import { RhfSelect, RhfSwitch } from "@/components/forms/fields";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, ChannelLink, MenuSummary, Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useFollowsScope, useScope } from "@/components/ScopeState";
import { keys } from "@/lib/query";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";
import { plural } from "@/components/backoffice/register";

type SheetState = { mode: "create" } | { mode: "edit"; link: ChannelLink } | null;

const Schema = z.object({
  channel: z.enum(["pos", "scan_to_order"]),
  outlet_id: z.string().min(1, "Choose an outlet"),
  brand_id: z.string().min(1, "Choose a brand"),
  menu_id: z.string().min(1, "Choose a menu"),
  enabled: z.boolean(),
  hold_orders: z.boolean(),
  open_on_first_scan: z.boolean(),
  service_requests: z.array(z.string().trim().min(1).max(40)).max(5, "Up to 5 table request labels"),
});
type Values = z.infer<typeof Schema>;

const DEFAULT_REQUESTS = ["Water", "Cutlery", "Bill", "Call staff"];

function defaults(l: ChannelLink | null): Values {
  return {
    channel: l?.channel ?? "scan_to_order",
    outlet_id: l?.outlet_id ?? "",
    brand_id: l?.brand_id ?? "",
    menu_id: l?.menu_id ?? "",
    enabled: l?.enabled ?? true,
    hold_orders: l?.hold_orders ?? false,
    open_on_first_scan: l?.open_on_first_scan ?? true,
    service_requests: l?.service_requests ?? DEFAULT_REQUESTS,
  };
}

/** Channel links: which menu a brand serves at an outlet on each channel, with the Scan to order behaviours. */
export function ChannelsView({ initialLinks, outlets, brands, menus, scope: rendered }: { initialLinks: ChannelLink[]; outlets: Outlet[]; brands: Brand[]; menus: MenuSummary[]; /** The scope the page was rendered for; the list is the channels of the brand chosen in this tab. */ scope: Scope }) {
  const brandId = useScope(rendered).brandId;
  useFollowsScope();
  const canCreate = useCan("channel_links.create");
  const [sheet, setSheet] = useState<SheetState>(null);
  const links = useQuery({
    // Keyed by the brand, so another brand in the scope picker shows its own list, not the one read before.
    queryKey: [...keys.channelLinks, brandId],
    queryFn: () => req(api.GET("/v1/channel-links", { params: { query: { include_archived: "true", brand_id: brandId ?? undefined } } })).then((r) => r.data),
    // The links the server read are that brand's: another brand's list is asked for.
    initialData: brandId === rendered.brandId ? initialLinks : undefined,
  });
  const outletName = useMemo(() => new Map(outlets.map((o) => [o.id, o.name])), [outlets]);
  const brandOf = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const menuName = useMemo(() => new Map(menus.map((m) => [m.id, m.name])), [menus]);

  const columns: DataTableColumn<ChannelLink>[] = [
    // The channel is a value in plain words; a pill only for a link that is switched off.
    { key: "channel", header: "Channel", isRowHeader: true, sortable: true, render: (l) => (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
          {CHANNEL_LABEL[l.channel]}
          {l.enabled ? null : <Pill size="sm" tone="neutral">Off</Pill>}
        </span>
      ),
    },
    { key: "outlet", header: "Outlet", sortable: true, sortValue: (l) => outletName.get(l.outlet_id), render: (l) => <TwoLine primary={outletName.get(l.outlet_id) ?? "—"} /> },
    // One brand would repeat on every row: the column shows only when there is a brand to tell apart.
    ...(brands.length > 1 ? [{ key: "brand", header: "Brand", sortable: true, sortValue: (l: ChannelLink) => brandOf.get(l.brand_id)?.name, render: (l: ChannelLink) => <span className="whitespace-nowrap"><WithLogo logo={brandOf.get(l.brand_id)?.logo_url}>{brandOf.get(l.brand_id)?.name ?? "—"}</WithLogo></span> } satisfies DataTableColumn<ChannelLink>] : []),
    { key: "menu", header: "Menu", render: (l) => <span className="text-ink-2">{menuName.get(l.menu_id) ?? "—"}</span> },
    {
      key: "behaviour",
      header: "Scan to order",
      render: (l) =>
        l.channel === "scan_to_order" ? (
          <span className="text-ink-2 break-words">
            {l.hold_orders ? "Holds orders for staff" : "Sends straight to kitchen"} · {l.open_on_first_scan ? "opens on first scan" : "staff open the table"}
            {l.service_requests.length ? ` · ${plural(l.service_requests.length, "request")}` : ""}
          </span>
        ) : (
          <span className="text-ink-2">—</span>
        ),
    },
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-end gap-3">
        {canCreate.ok ? (
          <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
          Add channel link
        </Button>
        ) : null}
      </div>
      <DataTable
        aria-label="Channel links"
        columns={columns}
        rows={links.data ?? []}
        isLoading={links.isPending}
        rowKey={(l) => l.id}
        defaultSort={{ column: "outlet", direction: "ascending" }}
        onRowAction={(l) => setSheet({ mode: "edit", link: l })}
        rowClassName={(l) => (l.enabled ? undefined : "text-ink-2")}
        emptyState={<EmptyState variant="centred" title="No channel links yet" hint="Select Add channel link to put a menu live at an outlet." />}
      />
      <InlineError error={links.error} className="mt-4" />
      <LinkSheet state={sheet} outlets={outlets} brands={brands} menus={menus} onClose={() => setSheet(null)} />
    </>
  );
}

function LinkSheet({ state, outlets, brands, menus, onClose }: { state: SheetState; outlets: Outlet[]; brands: Brand[]; menus: MenuSummary[]; onClose: () => void }) {
  const qc = useQueryClient();
  const link = state?.mode === "edit" ? state.link : null;
  const form = useForm<Values>({ resolver: zodResolver(Schema), defaultValues: defaults(link) });
  const reset = form.reset;
  useEffect(() => {
    if (state) reset(defaults(state.mode === "edit" ? state.link : null));
  }, [state, reset]);
  // A channel is on its outlet's brand: choosing the outlet sets it, and the menus offered are that brand's.
  const outletId = useWatch({ control: form.control, name: "outlet_id" });
  const outletBrand = outlets.find((o) => o.id === outletId)?.brand_id ?? "";
  const setValue = form.setValue;
  useEffect(() => {
    if (!link && form.getValues("brand_id") !== outletBrand) {
      setValue("brand_id", outletBrand);
      // A menu chosen for another outlet's brand is not one of this brand's.
      setValue("menu_id", "");
    }
  }, [link, outletBrand, setValue, form]);
  const brandId = useWatch({ control: form.control, name: "brand_id" });
  const channel = useWatch({ control: form.control, name: "channel" });
  const enabled = useWatch({ control: form.control, name: "enabled" });
  const brandMenus = menus.filter((m) => m.brand_id === brandId && !m.archived);

  const settle = async () => {
    await qc.invalidateQueries({ queryKey: keys.channelLinks });
    onClose();
  };
  const save = useMutation<unknown, ApiError, Values>({
    mutationFn: (v) =>
      link
        ? req(api.PATCH("/v1/channel-links/{id}", { params: { path: { id: link.id } }, body: { menu_id: v.menu_id, enabled: v.enabled, hold_orders: v.hold_orders, open_on_first_scan: v.open_on_first_scan, service_requests: v.service_requests } }))
        : req(api.POST("/v1/channel-links", { body: { channel: v.channel, outlet_id: v.outlet_id, brand_id: v.brand_id, menu_id: v.menu_id, enabled: v.enabled, hold_orders: v.hold_orders, open_on_first_scan: v.open_on_first_scan, service_requests: v.service_requests } })),
    onSuccess: settle,
  });

  const mayEdit = useCan("channel_links.update");
  useFreshErrors(state, form.watch(), save);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!save.isPending}
      title={link ? `${CHANNEL_LABEL[link.channel]} link` : "New channel link"}
      description={link ? undefined : "One link per channel, outlet and brand."}
      footer={
        <>
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="link-form" isDisabled={!mayEdit.ok} isPending={save.isPending}>
            {link ? "Save changes" : "Add channel link"}
          </Button>
        </>
      }
    >
      <form id="link-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-8">
        <SheetSection>
          <RhfSelect
            control={form.control}
            name="channel"
            label="Channel"
            isDisabled={!!link}
            items={[
              { id: "pos", label: "POS", description: "Stations at the outlet." },
              { id: "scan_to_order", label: "Scan to order", description: "Guests ordering from a QR code at the table." },
            ]}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <RhfSelect control={form.control} name="outlet_id" label="Outlet" isDisabled={!!link} items={outlets.map((o) => ({ id: o.id, label: o.name }))} placeholder="Choose an outlet" />
            <TextField label="Brand" value={brands.find((b) => b.id === brandId)?.name ?? "—"} isReadOnly description={brandId ? "The outlet's brand." : "Set by the outlet."} />
          </div>
          <RhfSelect control={form.control} name="menu_id" label="Menu" items={brandMenus.map((m) => ({ id: m.id, label: m.name }))} placeholder={brandId ? (brandMenus.length ? "Choose a menu" : "This brand has no menus yet") : "Choose a brand first"} isDisabled={!brandId || brandMenus.length === 0} />
          <RhfSwitch control={form.control} name="enabled" description={enabled ? undefined : "Disabled links stop serving the menu without being deleted."}>
            Enabled
          </RhfSwitch>
        </SheetSection>
        {channel === "scan_to_order" ? (
          <SheetSection title="Scan to order">
            <RhfSwitch control={form.control} name="hold_orders" description="Guest orders wait for a staff member to send them, instead of going straight to the kitchen.">
              Hold orders for staff
            </RhfSwitch>
            <RhfSwitch control={form.control} name="open_on_first_scan" description="The first scan at a free table opens the order. Off: staff seat the table first.">
              Open the table on first scan
            </RhfSwitch>
            <Controller
              control={form.control}
              name="service_requests"
              render={({ field, fieldState }) => (
                <TagsField
                  label="Table request labels"
                  description="Up to 5."
                  value={field.value}
                  // A sixth label is not added, and the field says why, instead of dropping it without a word.
                  onChange={(v) => {
                    if (v.length > 5) return form.setError("service_requests", { message: "Up to 5 table request labels" });
                    form.clearErrors("service_requests");
                    field.onChange(v);
                  }}
                  normalise={false}
                  placeholder="Water, Cutlery, Bill"
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                />
              )}
            />
          </SheetSection>
        ) : null}
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={save.error} />
      </form>
    </Sheet>
    </FieldsLocked>
  );
}
