"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { Button, Dialog, EmptyState, Group, InlineError, Sheet, Skeleton, StatusDot, Switch, TextField, useLocale } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { boKeys, can, roleIs, type Printer, type Relay } from "@/components/backoffice/register";
import { RelayCard, RelayPairingPanel, RelayStatus } from "@/components/backoffice/RelayPairingPanel";
import { FormSection } from "@/components/forms/fields";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useSession } from "@/lib/session-context";
import { useFreshErrors } from "@/lib/fresh-errors";
import { greyPill, greyPillAlert } from "@/components/office/parts";

/** What a print hub is, said once: over the list, or in its place while there is none. */
const WHAT_IT_IS = "A print hub is the device at the outlet that passes tickets to its printers.";

export function RelaysView({ outlets, scope, initialOutletId, initialRelays, initialPrinters }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; initialRelays: Relay[]; initialPrinters: Printer[] }) {
  const { dayClock, locale } = useLocale();
  const { me } = useSession();
  const qc = useQueryClient();
  const admin = roleIs(me, "admin");
  const canPair = can(me, "relays.pair");
  const { outletId, setOutletId } = useOutletChoice(outlets, scope, initialOutletId);
  const [showArchived, setShowArchived] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const relays = useQuery({
    queryKey: [...boKeys.relays(outletId ?? ""), { includeArchived: true }],
    queryFn: () => req(api.GET("/v1/relays", { params: { query: { outlet_id: outletId!, include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialRelays : undefined,
    refetchInterval: 15_000,
  });
  const printers = useQuery({
    queryKey: boKeys.printers(outletId ?? ""),
    queryFn: () => req(api.GET("/v1/printers", { params: { query: { outlet_id: outletId!, include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    initialData: outletId === initialOutletId ? initialPrinters : undefined,
  });

  const rows = (relays.data ?? []).filter((r) => showArchived || !r.archived).sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: "base", numeric: true }));
  const open = (relays.data ?? []).find((r) => r.id === openId) ?? null;
  const invalidate = () => qc.invalidateQueries({ queryKey: ["relays"] });

  const create = useMutation<{ data: Relay }, ApiError, string>({
    mutationFn: (name) => req(api.POST("/v1/relays", { body: { outlet_id: outletId!, name } })),
    onSuccess: async (r) => {
      await invalidate();
      setCreating(false);
      setOpenId(r.data.id);
    },
  });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-4">
          <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
        </div>
        <Button size="sm" variant="primary" onPress={() => { setNewName(""); setCreating(true); }} isDisabled={!outletId || !admin}>
          Add print hub
        </Button>
      </div>

      {outlets.length === 0 ? (
        <EmptyState title="No outlets yet" hint="A print hub belongs to an outlet. Add an outlet first." />
      ) : (
        <section aria-label="Print hubs">
          {relays.isPending ? (
            <Skeleton lines={3} />
          ) : rows.length === 0 ? (
            <EmptyState variant="quiet" title="No print hub at this outlet" hint={admin ? WHAT_IT_IS : `${WHAT_IT_IS} An Admin adds and pairs print hubs.`} />
          ) : (
            <>
            <p className="mb-4 text-body text-ink-2">{WHAT_IT_IS}</p>
            <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(r.id)}
                    className="press block h-full w-full rounded-[14px] text-left outline-none transition-colors duration-[120ms] hover:[&>span]:border-rule-strong hover:[&>span]:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  >
                    <RelayCard
                      relay={r}
                      className="h-full"
                      detail={r.paired_at ? <span className="text-caption text-ink-3 tabular">{`Paired ${dayClock(r.paired_at)}`}</span> : undefined}
                    />
                  </button>
                </li>
              ))}
            </ul>
            </>
          )}
        </section>
      )}
      <InlineError error={relays.error} className="mt-4" />

      <Dialog
        isOpen={creating}
        onOpenChange={(o) => !o && setCreating(false)}
        title="New print hub"
        footer={
          <>
            <Button variant="quiet" onPress={() => setCreating(false)}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={!newName.trim()} isPending={create.isPending} onPress={() => create.mutate(newName.trim())}>
              Add print hub
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 pt-2">
          <TextField label="Name" value={newName} onChange={setNewName} placeholder="Front counter" autoFocus />
          <InlineError error={create.error} />
        </div>
      </Dialog>

      <RelaySheet relay={open} printers={printers.data ?? []} canEdit={admin} canPair={canPair} onClose={() => setOpenId(null)} />
    </>
  );
}

function RelaySheet({ relay, printers, canEdit, canPair, onClose }: { relay: Relay | null; printers: Printer[]; canEdit: boolean; canPair: boolean; onClose: () => void }) {
  const confirm = useConfirm();
  const { dayClock } = useLocale();
  const qc = useQueryClient();
  const [name, setName] = useState(relay?.name ?? "");
  useEffect(() => setName(relay?.name ?? ""), [relay?.id, relay?.name]);

  const patch = useMutation<{ data: Relay }, ApiError, { name?: string; archived?: boolean }>({
    mutationFn: (body) => req(api.PATCH("/v1/relays/{id}", { params: { path: { id: relay!.id } }, body })),
    onSuccess: async (_r, body) => {
      await qc.invalidateQueries({ queryKey: ["relays"] });
      if (body.archived !== undefined) onClose();
    },
  });
  const printerName = (id: string) => printers.find((p) => p.id === id)?.name ?? "Unknown printer";
  const statuses = relay ? Object.entries(relay.printer_status) : [];

  useFreshErrors(relay?.id ?? null, null, patch);
  return (
    <Sheet
      isOpen={relay !== null}
      onOpenChange={(o) => !o && onClose()}
      title={relay?.name ?? "Print hub"}
      description={relay ? <RelayStatus relay={relay} /> : undefined}
      footer={
        <>
          {relay && canEdit ? (
            <Button variant="secondary" onPress={() => (relay.archived ? patch.mutate({ archived: false }) : confirm.ask({ title: "Archive this print hub?", body: "Printers behind it stop printing until they are on another print hub. You can restore it later.", confirmLabel: "Archive print hub", cancelLabel: "Keep the print hub", onConfirm: () => patch.mutate({ archived: true }) }))} isPending={patch.isPending && patch.variables?.archived !== undefined} className={`mr-auto ${relay.archived ? greyPill : greyPillAlert}`}>
              {relay.archived ? "Restore print hub" : "Archive print hub…"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose}>
            Close
          </Button>
          {canEdit ? (
            <Button variant="primary" isDisabled={!name.trim() || name.trim() === relay?.name} isPending={patch.isPending && patch.variables?.name !== undefined} onPress={() => patch.mutate({ name: name.trim() })}>
              Save name
            </Button>
          ) : null}
        </>
      }
    >
      {relay ? (
        <div className="flex flex-col gap-8">
          <FormSection>
            <TextField label="Name" value={name} onChange={setName} isDisabled={!canEdit} />
          </FormSection>
          <FormSection variant="label" title="Pairing" hint="The print hub takes the code on its first start. Codes expire in 15 minutes and work once.">
            <RelayPairingPanel relay={relay} canPair={canPair && !relay.archived} />
          </FormSection>
          <FormSection variant="label" title="Printers" hint="Whether the print hub could reach each printer when it last reported (every 30 s).">
            {statuses.length === 0 ? (
              <p className="text-ink-2">No report yet. The print hub reports each printer once it is online.</p>
            ) : (
              <Group>
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {statuses.map(([id, s]) => (
                  <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5">
                    <span className="text-ink">{printerName(id)}</span>
                    <span className="inline-flex items-baseline gap-3">
                      <StatusDot status={s.ok ? "paid" : "alert"} label={s.ok ? "Reachable" : s.error || "Not reachable"} />
                      <span className="text-caption text-ink-2 tabular">{dayClock(s.checked_at)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              </Group>
            )}
          </FormSection>
          <InlineError error={patch.error} />
        </div>
      ) : null}
      {confirm.dialog}
    </Sheet>
  );
}
