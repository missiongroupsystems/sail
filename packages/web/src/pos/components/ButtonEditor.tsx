"use client";

import { AmountPad, Button, fieldLabel, FolderTile, InlineError, Menu, MenuItem, MenuTrigger, SectionRail, Sheet, TextField, Tile, TILE_COLOURS, tileBand, useLocale } from "@sail/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Label, Radio, RadioGroup } from "react-aria-components";
import { ApiError, idempotencyKey, toApiError } from "@/lib/api";
import { saveLayout, setProductPrice } from "../api/register";
import type { FolderTile as FolderTileData, Layout, LayoutPage, LayoutTile, OrderSnapshot } from "../api/types";
import { posKeys } from "../hooks/queries";
import { useApi } from "../hooks/useApi";
import { canRemove, canReprice, colourPage, duplicateTile, editAccess, findTile, moveTile, positionOf, removeTile, updateTile } from "../lib/button-edit";
import { priceFor } from "../lib/menu";
import { useNavStore } from "../state/nav";
import { useStationStore } from "../state/station";
import { useUiStore } from "../state/ui";
import { Frame } from "./Frame";
import { usePos } from "./PosContext";
import { sentences } from "./OverrideSheet";

const colourName = (c: string) => c.charAt(0).toUpperCase() + c.slice(1);

/**
 * Edit mode on the order screen: the station's buttons as they are, to recolour (one or a whole section), rename, move
 * (drag, or Move earlier and later), duplicate and, for a role the register lets change prices, reprice. Nothing is
 * saved until Save; a save over someone else's is refused by the register and said here, with the edits kept.
 */
export function ButtonEditor({ order }: { order: OrderSnapshot }) {
  const api = useApi();
  const qc = useQueryClient();
  const { menu, layout, staff, station, offline } = usePos();
  const editing = useUiStore((s) => s.editingButtons);
  const setEditing = useUiStore((s) => s.setEditingButtons);
  const [base, setBase] = useState<Layout | null>(layout ?? null);
  const [pages, setPages] = useState<LayoutPage[]>(layout?.pages ?? []);
  const [pageId, setPageId] = useState<string | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [colouring, setColouring] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [stale, setStale] = useState(false);

  // The buttons arrive after edit mode opened (a cold cache), or again after a refused save was reloaded.
  useEffect(() => {
    if (!base && layout) {
      setBase(layout);
      setPages(layout.pages);
    }
  }, [base, layout]);
  // Leaving the order screen (a tab, Back, a lock) leaves edit mode.
  useEffect(
    () =>
      useNavStore.subscribe((s) => {
        if (s.screen.kind !== "order" || s.screen.orderId !== order.id) useUiStore.getState().setEditingButtons(null);
      }),
    [order.id],
  );

  const page = pages.find((p) => p.id === pageId) ?? pages[0] ?? null;
  const folder = folderId ? (page?.tiles.find((t): t is FolderTileData => t.kind === "folder" && t.id === folderId) ?? null) : null;
  const shown: LayoutTile[] = folder?.tiles ?? page?.tiles ?? [];
  const tile = open ? findTile(pages, open) : null;
  const changed = base != null && JSON.stringify(base.pages) !== JSON.stringify(pages);

  const save = async () => {
    if (!base) return;
    setSaving(true);
    setError(null);
    // Each attempt is its own request: a retry with a new approval is not a replay of the refused one.
    const send = (overrideId: string | null) => saveLayout(api, { layout: { ...base, pages }, stationId: station.id, stationName: station.name }, { overrideId });
    try {
      let saved: Layout;
      try {
        saved = await send(editing?.overrideId ?? null);
      } catch (e) {
        // The approval runs out after two minutes: a lower role is asked for a Manager's PIN again, as for any approval.
        if (!(e instanceof ApiError && e.code === "permission_denied" && editAccess(staff.role) === "approval")) throw e;
        const grant = await useUiStore.getState().requestOverride({ subject: { action: "layouts.edit", target_kind: "station", target_id: station.id, args: {} }, title: "Save the menu buttons", quote: null, minRole: "manager" });
        if (!grant) return;
        saved = await send(grant.override_id);
      }
      qc.setQueryData(posKeys.layout(saved.id), saved);
      if (station.layout_id !== saved.id) useStationStore.getState().updateStation({ ...station, layout_id: saved.id });
      setEditing(null);
    } catch (e) {
      const err = toApiError(e);
      setStale(err.code === "version_conflict");
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  /** After a refused save: the buttons as the register has them now, the edits made here dropped on purpose. */
  const reload = async () => {
    setError(null);
    setStale(false);
    await qc.refetchQueries({ queryKey: posKeys.stations(station.outlet_id) });
    await qc.refetchQueries({ queryKey: ["pos", "layout"] });
    setBase(null);
  };

  return (
    <Frame
      sub={{
        title: "Menu buttons",
        actions: (
          <div className="flex items-center gap-2">
            <Button variant="quiet" size="lg" isDisabled={saving} onPress={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" size="lg" isDisabled={offline || !changed || stale} isPending={saving} onPress={() => void save()} className="min-w-[120px]">
              Save
            </Button>
          </div>
        ),
      }}
    >
      <div className="flex min-h-0 flex-1 gap-3 px-4 pb-4">
        <SectionRail
          items={pages.map((p) => ({ id: p.id, label: p.name }))}
          selectedId={page?.id ?? null}
          onSelect={(id) => {
            setPageId(id);
            setFolderId(null);
          }}
          folder={folder ? { label: folder.label, onBack: () => setFolderId(null) } : null}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <div className="flex min-h-12 shrink-0 items-center gap-3">
            {error ? (
              <>
                <InlineError error={stale ? sentences(error.message, "Your changes are not saved.") : error} className="min-w-0 flex-1" />
                {stale ? (
                  <Button variant="secondary" size="md" onPress={() => void reload()}>
                    Load theirs
                  </Button>
                ) : null}
              </>
            ) : (
              <div className="flex-1" />
            )}
            {page && !folder ? (
              <Button variant="quiet" size="md" onPress={() => setColouring(true)}>
                Colour {page.name}
              </Button>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            <TileGrid
              tiles={shown}
              label={folder?.label ?? page?.name ?? "Buttons"}
              onMove={(id, to) => setPages((p) => moveTile(p, id, to))}
              renderTile={(t, onPress) => {
                if (t.kind === "folder") return <FolderTile label={t.label} colour={t.color} count={t.tiles.length} onPress={onPress} />;
                const product = menu?.products[t.product_id];
                return <Tile label={t.label} colour={t.color} priceCents={product && !product.open_price ? priceFor(product, order.order_type) : null} soldOut={product?.sold_out} onPress={onPress} />;
              }}
              onOpen={setOpen}
            />
          </div>
        </div>
      </div>

      <ButtonSheet
        tile={tile}
        pages={pages}
        canPrice={canReprice(staff.role)}
        onChange={setPages}
        onOpenFolder={(id) => {
          setOpen(null);
          setFolderId(id);
        }}
        onClose={() => setOpen(null)}
      />
      <Sheet labelledClose isOpen={colouring} onOpenChange={setColouring} title={`Colour ${page?.name ?? ""}`} footer={<Button variant="primary" size="lg" onPress={() => setColouring(false)} className="min-w-[160px]">Done</Button>}>
        <Swatches
          label={`Colour for every button in ${page?.name ?? ""}`}
          value={page && page.tiles.every((t) => t.color === page.tiles[0]?.color) ? (page.tiles[0]?.color ?? null) : null}
          onChange={(c) => page && setPages((p) => colourPage(p, page.id, c))}
        />
      </Sheet>
    </Frame>
  );
}

/**
 * The buttons in a grid that a finger reorders: press and move a button to carry it, the others make room as it
 * passes over them, and it lands where it is let go. A tap (no movement) opens the button.
 */
function TileGrid({ tiles, label, onMove, onOpen, renderTile }: { tiles: LayoutTile[]; label: string; onMove: (id: string, to: number) => void; onOpen: (id: string) => void; renderTile: (t: LayoutTile, onPress: () => void) => React.ReactNode }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLDivElement>());
  const press = useRef<{ id: string; pointerId: number; x0: number; y0: number; grabX: number; grabY: number } | null>(null);
  const justDragged = useRef(false);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);

  // The carried button follows the finger from wherever the grid has reflowed it to.
  const follow = (d: { id: string; x: number; y: number } | null) => {
    const el = d ? els.current.get(d.id) : null;
    const grid = gridRef.current;
    if (!d || !el || !grid || !press.current) return;
    const g = grid.getBoundingClientRect();
    el.style.transform = `translate(${d.x - press.current.grabX - (g.left + el.offsetLeft)}px, ${d.y - press.current.grabY - (g.top + el.offsetTop)}px)`;
  };
  useLayoutEffect(() => follow(drag));

  const down = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    press.current = { id, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, grabX: e.clientX - r.left, grabY: e.clientY - r.top };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!drag) {
      if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 8) return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const next = { id: p.id, x: e.clientX, y: e.clientY };
    setDrag(next);
    for (const [id, el] of els.current) {
      if (id === p.id) continue;
      const r = el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        const to = tiles.findIndex((t) => t.id === id);
        if (to >= 0 && tiles.findIndex((t) => t.id === p.id) !== to) onMove(p.id, to);
        break;
      }
    }
  };
  const up = () => {
    if (drag) {
      const el = els.current.get(drag.id);
      if (el) el.style.transform = "";
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
    }
    press.current = null;
    setDrag(null);
  };

  return (
    <div ref={gridRef} role="list" aria-label={label} className="relative grid grid-cols-[repeat(auto-fill,136px)] content-start gap-4 max-[900px]:grid-cols-[repeat(auto-fill,minmax(120px,1fr))] max-[900px]:gap-3">
      {tiles.map((t) => (
        <div
          key={t.id}
          role="listitem"
          data-tile={t.id}
          ref={(el) => {
            if (el) els.current.set(t.id, el);
            else els.current.delete(t.id);
          }}
          // In the capture phase: the button inside stops its own pointer events from reaching here.
          onPointerDownCapture={(e) => down(e, t.id)}
          onPointerMoveCapture={move}
          onPointerUpCapture={up}
          onPointerCancelCapture={up}
          className={drag?.id === t.id ? "relative z-10 cursor-grabbing rounded-tile shadow-sheet" : undefined}
          style={{ touchAction: "none" }}
        >
          {renderTile(t, () => {
            if (!justDragged.current) onOpen(t.id);
          })}
        </div>
      ))}
    </div>
  );
}

/** One button: its label, colour, place and duplicates; its product's price for a role that may change it. */
function ButtonSheet({ tile, pages, canPrice, onChange, onOpenFolder, onClose }: { tile: LayoutTile | null; pages: LayoutPage[]; canPrice: boolean; onChange: (pages: LayoutPage[]) => void; onOpenFolder: (id: string) => void; onClose: () => void }) {
  const { menu } = usePos();
  const { money } = useLocale();
  const [label, setLabel] = useState("");
  const [pricing, setPricing] = useState(false);
  useEffect(() => {
    setLabel(tile?.label ?? "");
    setPricing(false);
  }, [tile?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a new button, not each keystroke
  const product = tile?.kind === "product" ? menu?.products[tile.product_id] : undefined;
  const pos = tile ? positionOf(pages, tile.id) : null;
  const apply = (next: LayoutPage[]) => onChange(next);

  return (
    <>
      <Sheet
        labelledClose
        isOpen={Boolean(tile) && !pricing}
        onOpenChange={(o) => (!o ? onClose() : undefined)}
        title={tile?.label ?? ""}
        footer={
          <>
            {tile?.kind === "folder" ? (
              <Button variant="secondary" size="lg" onPress={() => onOpenFolder(tile.id)}>
                Open folder
              </Button>
            ) : null}
            <div className="flex-1" />
            <Button variant="primary" size="lg" onPress={onClose} className="min-w-[160px]">
              Done
            </Button>
          </>
        }
      >
        {tile ? (
          <div className="flex flex-col gap-6">
            <TextField
              label="Label"
              value={label}
              maxLength={60}
              onChange={(v) => {
                setLabel(v);
                apply(updateTile(pages, tile.id, { label: v }));
              }}
            />
            <Swatches label="Colour" showLabel value={tile.color} onChange={(c) => apply(updateTile(pages, tile.id, { color: c }))} />
            {product && canPrice && !product.open_price ? (
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className={fieldLabel}>Price</span>
                  <span className="text-line text-ink tabular">{money(product.price)}</span>
                </div>
                <Button variant="secondary" size="md" onPress={() => setPricing(true)}>
                  Change price
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="md" isDisabled={!pos || pos.index === 0} onPress={() => pos && apply(moveTile(pages, tile.id, pos.index - 1))}>
                Move earlier
              </Button>
              <Button variant="secondary" size="md" isDisabled={!pos || pos.index >= pos.count - 1} onPress={() => pos && apply(moveTile(pages, tile.id, pos.index + 1))}>
                Move later
              </Button>
              {tile.kind === "product" ? (
                <MenuTrigger>
                  <Button variant="secondary" size="md">
                    Duplicate to…
                  </Button>
                  <Menu minWidth={220} onAction={(pageId) => apply(duplicateTile(pages, tile.id, String(pageId), idempotencyKey()))}>
                    {pages.map((p) => (
                      <MenuItem key={p.id} id={p.id}>
                        {p.name}
                      </MenuItem>
                    ))}
                  </Menu>
                </MenuTrigger>
              ) : null}
              {canRemove(pages, tile.id) ? (
                <Button
                  variant="quiet"
                  size="md"
                  className="text-status-alert!"
                  onPress={() => {
                    apply(removeTile(pages, tile.id));
                    onClose();
                  }}
                >
                  Remove this button
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Sheet>
      {product && pricing ? <PriceSheet product={product} onClose={() => setPricing(false)} /> : null}
    </>
  );
}

/** The product's price, through the register's own product change: it says plainly that it is not this button's alone. */
function PriceSheet({ product, onClose }: { product: { id: string; name: string; price: number }; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const { money } = useLocale();
  const [digits, setDigits] = useState(String(product.price));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const cents = Number(digits || "0");
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await setProductPrice(api, product.id, cents);
      await qc.invalidateQueries({ queryKey: ["pos", "menu"] });
      useUiStore.getState().notify({ text: `${product.name} is now ${money(cents)} everywhere it is sold`, tone: "success" }, 5000);
      onClose();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      labelledClose
      isOpen
      isDismissable={!busy}
      onOpenChange={(o) => (!o ? onClose() : undefined)}
      title={`Price of ${product.name}`}
      description={`Changes the price of ${product.name} everywhere it is sold, not just on this button.`}
      footer={
        <Button variant="primary" size="lg" isDisabled={cents <= 0 || cents === product.price} isPending={busy} onPress={() => void confirm()} className="min-w-[260px]">
          Change to {money(cents)}
        </Button>
      }
    >
      <div className="flex flex-col items-center gap-4 pt-2">
        <InlineError error={error} className="w-full" />
        <AmountPad digits={digits} onChange={setDigits} mode="cents" hint={`Now ${money(product.price)}`} />
      </div>
    </Sheet>
  );
}

/** The 12 curated colours, each a 44pt target. */
function Swatches({ label, showLabel = false, value, onChange }: { label: string; showLabel?: boolean; value: string | null; onChange: (c: string) => void }) {
  return (
    <RadioGroup aria-label={showLabel ? undefined : label} value={value} onChange={onChange} orientation="horizontal" className="flex flex-col gap-2">
      {showLabel ? <Label className={fieldLabel}>{label}</Label> : null}
      <div className="grid grid-cols-6 gap-2">
        {TILE_COLOURS.map((c) => (
          <Radio
            key={c}
            value={c}
            aria-label={colourName(c)}
            className="press pos-touch flex size-11 items-center justify-center rounded-full outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus data-[selected]:ring-2 data-[selected]:ring-ink data-[selected]:ring-offset-2 data-[selected]:ring-offset-surface"
          >
            <span className="size-9 rounded-full" style={{ backgroundColor: tileBand(c) }} />
          </Radio>
        ))}
      </div>
    </RadioGroup>
  );
}

