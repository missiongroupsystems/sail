"use client";

import { Badge, Button, QuantityStepper, SearchField, Sheet, Skeleton, TextField, soldOutText, useLocale } from "@sail/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { toApiError } from "@/lib/api";
import { markSoldOut, restoreStock, setDailyCap } from "../../api/register";
import type { CompiledProduct, StockEntry } from "../../api/types";
import { usePos } from "../../components/PosContext";
import { posKeys, useStock } from "../../hooks/queries";
import { useApi } from "../../hooks/useApi";
import { roleAtLeast } from "../../hooks/useOrderActions";
import { searchMenu } from "../../lib/menu";
import { foldQuery } from "@sail/shared";
import { todayAt } from "../../lib/format";
import { useUiStore } from "../../state/ui";

/** Sold-out list: search or browse, tap the item, then Today / Until… / Until I bring it back; Restore; a daily cap for Managers. */
export function SoldOutView() {
  const { clock, timeZone } = useLocale();
  const api = useApi();
  const qc = useQueryClient();
  const { station, menu, staff, offline } = usePos();
  const notify = useUiStore((s) => s.notify);
  const stock = useStock(station.outlet_id);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<CompiledProduct | null>(null);
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState("");
  const [cap, setCap] = useState(10);
  const canCap = roleAtLeast(staff.role, "manager");
  const canMark = roleAtLeast(staff.role, "cashier");

  const entries = useMemo(() => new Map((stock.data ?? []).map((e) => [e.product_id, e])), [stock.data]);
  const results = useMemo(() => (menu && foldQuery(query) ? searchMenu(menu, query).slice(0, 40) : []), [menu, query]);
  const affected = useMemo(() => (stock.data ?? []).filter((e) => e.sold_out || e.daily_cap != null).map((e) => ({ e, p: menu?.products[e.product_id] })).filter((x) => x.p), [stock.data, menu]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: posKeys.stock(station.outlet_id) });
    void qc.invalidateQueries({ queryKey: ["pos", "menu"] });
  };
  const run = async (label: string, fn: () => Promise<StockEntry>) => {
    setBusy(true);
    try {
      await fn();
      notify({ text: label, tone: "success" }, 4000);
      refresh();
      setPicked(null);
      setUntil("");
    } catch (e) {
      const err = toApiError(e);
      notify({ text: err.message, remedy: err.remedy ?? null, tone: "alert" }, 8000);
    } finally {
      setBusy(false);
    }
  };

  const entry = picked ? entries.get(picked.id) : undefined;
  const untilIso = until ? todayAt(until, timeZone) : null;

  const row = (p: CompiledProduct, e: StockEntry | undefined) => (
    <li key={p.id}>
      <AriaButton onPress={() => setPicked(p)} className="press pos-touch flex min-h-14 w-full items-center justify-between gap-3 rounded-tile px-4 text-left outline-none data-[pressed]:bg-surface-2 data-[hovered]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-status-seated">
        <span className="min-w-0">
          <span className="block truncate text-line text-ink">{p.name}</span>
          <span className="block truncate text-caption text-ink-2">{p.sku ? `${p.sku} · ` : ""}{e?.sold_out ? soldOutText(e, clock) : p.unavailable_reason ?? "Available"}{e?.daily_cap != null ? ` · cap ${e.daily_cap}${e.cap_remaining != null ? ` (${e.cap_remaining} left)` : ""}` : ""}</span>
        </span>
        {e?.sold_out ? <Badge tone="alert">Sold out</Badge> : e?.daily_cap != null ? <Badge tone="sent">Capped</Badge> : null}
      </AriaButton>
    </li>
  );

  return (
    <div className="flex w-full flex-col gap-4 px-4 pt-1 pb-4">
      <div>
        <h2 className="font-heading text-[22px] leading-tight font-semibold tracking-[-0.01em] text-ink">Sold out</h2>
        <p className="text-body text-ink-2">Search the menu, tap an item, then say for how long. Tiles update on every station.</p>
      </div>
      <SearchField value={query} onChange={setQuery} placeholder="Search the menu" label="Search the menu" />
      {foldQuery(query) ? (
        <section className="rounded-panel border border-rule bg-surface px-3 pb-3">
          <h2 className="-mx-3 mb-2 border-b border-rule px-5 py-3.5 font-heading text-[16px] font-semibold text-ink">Results</h2>
          {results.length === 0 ? <p className="px-2 py-2 text-body text-ink-2">Nothing on this menu matches "{query}".</p> : <ul className="flex flex-col gap-1">{results.map((p) => row(p, entries.get(p.id)))}</ul>}
        </section>
      ) : null}
      {/* The list sits in a panel with a title row, as the Printers page's. */}
      <section className="rounded-panel border border-rule bg-surface px-3 pb-3">
        <h2 className="-mx-3 mb-2 border-b border-rule px-5 py-3.5 font-heading text-[16px] font-semibold text-ink">Sold out or capped now</h2>
        {stock.isLoading && !stock.data ? <Skeleton lines={3} /> : affected.length === 0 ? <p className="px-2 py-2 text-body text-ink-2">Nothing is sold out at this outlet.</p> : <ul className="flex flex-col gap-1">{affected.map(({ e, p }) => row(p!, e))}</ul>}
      </section>

      <Sheet labelledClose isOpen={Boolean(picked)} onOpenChange={(o) => (!o ? setPicked(null) : undefined)} title={picked?.name ?? ""} description={entry?.sold_out ? soldOutText(entry, clock) : "Available now"} isDismissable={!busy}>
        {picked ? (
          <div className="flex flex-col gap-6">
            {!canMark ? <p className="text-body text-ink-2">Marking items sold out needs a Cashier or above.</p> : null}
            <section className="flex flex-col gap-2">
              <h3 className="text-line text-ink">Sold out</h3>
              <Button size="lg" isDisabled={offline || busy || !canMark} onPress={() => void run(`${picked.name} sold out for today`, () => markSoldOut(api, station.outlet_id, picked.id, "today"))} className="justify-start">
                Today
              </Button>
              <div className="flex items-end gap-2">
                <TextField label="Until" value={until} onChange={setUntil} placeholder="18:30" inputClassName="min-h-14 text-line tabular" className="w-[160px]" isInvalid={Boolean(until && !untilIso)} errorMessage={until && !untilIso ? "Enter a time, like 14:30" : undefined} />
                <Button size="lg" isDisabled={offline || busy || !canMark || !untilIso} onPress={() => untilIso && void run(`${picked.name} sold out until ${until}`, () => markSoldOut(api, station.outlet_id, picked.id, untilIso))}>
                  Until {until || "…"}
                </Button>
              </div>
              <Button size="lg" isDisabled={offline || busy || !canMark} onPress={() => void run(`${picked.name} sold out until restored`, () => markSoldOut(api, station.outlet_id, picked.id, "indefinite"))} className="justify-start">
                Until I bring it back
              </Button>
              {entry?.sold_out ? (
                <Button size="lg" variant="primary" isDisabled={offline || busy || !canMark} onPress={() => void run(`${picked.name} is back`, () => restoreStock(api, station.outlet_id, picked.id))}>
                  Restore {picked.name}
                </Button>
              ) : null}
            </section>
            <section className="flex flex-col gap-3">
              <h3 className="flex items-center gap-2 text-line text-ink">
                Daily cap {!canCap ? <Badge tone="bill">Manager</Badge> : null}
              </h3>
              <p className="text-body text-ink-2">{entry?.daily_cap != null ? `Capped at ${entry.daily_cap} a day · ${entry.cap_remaining ?? 0} left today.` : "No cap. Tiles show the count when 5 or fewer are left."}</p>
              <div className="flex items-center gap-3">
                <QuantityStepper value={cap} onChange={setCap} min={1} max={999} label="Daily cap" />
                <Button size="lg" isDisabled={offline || busy || !canCap} onPress={() => void run(`${picked.name} capped at ${cap} a day`, () => setDailyCap(api, station.outlet_id, picked.id, cap))}>
                  Set cap {cap}
                </Button>
                {entry?.daily_cap != null ? (
                  <Button size="lg" variant="quiet" isDisabled={offline || busy || !canCap} onPress={() => void run(`Cap removed from ${picked.name}`, () => setDailyCap(api, station.outlet_id, picked.id, null))}>
                    Remove cap
                  </Button>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
