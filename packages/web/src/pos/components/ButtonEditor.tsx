"use client";

import { AmountPad, Button, fieldLabel, FolderTile, InlineError, Menu, MenuItem, MenuTrigger, SectionRail, Sheet, Skeleton, Switch, TextField, Tile, TILE_COLOURS, tileBand, useLocale } from "@sail/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Label, Radio, RadioGroup } from "react-aria-components";
import { useConfirm } from "@/components/backoffice/Confirm";
import { useGuardedClose } from "@/components/backoffice/use-guarded-close";
import { ApiError, idempotencyKey, toApiError } from "@/lib/api";
import { getLayout, listStations, saveLayout, setProductPrice } from "../api/register";
import type { CompiledProduct, FolderTile as FolderTileData, Layout, LayoutPage, LayoutTile, OrderSnapshot, OrderType } from "../api/types";
import { posKeys, useChannelLink, useLayout, useMenu } from "../hooks/queries";
import { useApi } from "../hooks/useApi";
import { afterReload, canRemove, canReprice, colourPage, duplicateTile, editAccess, editHint, editorDraft, editorLoadError, findTile, guardLeave, LABEL_MAX, moveTo, ownPriceNote, pressMoved, pressStart, priceKeyed, releasedAsTap, reloadStationButtons, removeTile, resetTile, shownTiles, updateTile, type PressTrack } from "../lib/button-edit";
import { layoutFromMenu, priceFor } from "../lib/menu";
import { useStationStore } from "../state/station";
import { useUiStore } from "../state/ui";
import { tilePhoto } from "./Catalogue";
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
  const { menu, staff, station, offline } = usePos();
  // The buttons as stored, never the menu-matched ones the order screen shows: a save keeps a button whose product
  // is off the menu for now (archived, seasonal, another station's menu), hidden here until it is back.
  const layoutQ = useLayout(station.layout_id);
  const saved = layoutQ.data;
  const link = useChannelLink(station.outlet_id, station.brand_id);
  const menuQ = useMenu(link.data?.id);
  const stored = saved ?? (!station.layout_id && menu ? layoutFromMenu(menu) : undefined);
  const editing = useUiStore((s) => s.editingButtons);
  const setEditing = useUiStore((s) => s.setEditingButtons);
  const [base, setBase] = useState<Layout | null>(null);
  const [pages, setPages] = useState<LayoutPage[]>([]);
  // The station's photos switch: the grid here follows it at once, the order screen once it is saved.
  const [photos, setPhotos] = useState(false);
  const [pageId, setPageId] = useState<string | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [colouring, setColouring] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [stale, setStale] = useState(false);
  /** The save in flight, true once the buttons are saved. */
  const inFlight = useRef<Promise<boolean> | null>(null);

  const seed = (l: Layout) => {
    const draft = editorDraft(l, menu);
    setBase(draft);
    setPages(draft.pages);
    setPhotos(Boolean(draft.show_photos));
  };
  // The buttons arrive after edit mode opened (a cold cache), or after "Discard mine, use latest" found none yet: a fresh base ends stale.
  useEffect(() => {
    if (base || !stored) return;
    seed(stored);
    setStale(false);
  }, [base, stored]); // eslint-disable-line react-hooks/exhaustive-deps -- seeded once, from the stored buttons

  const page = pages.find((p) => p.id === pageId) ?? pages[0] ?? null;
  const folder = folderId ? (page?.tiles.find((t): t is FolderTileData => t.kind === "folder" && t.id === folderId) ?? null) : null;
  const shown: LayoutTile[] = shownTiles(folder?.tiles ?? page?.tiles ?? [], menu);
  const tile = open ? findTile(pages, open) : null;
  const changed = base != null && (JSON.stringify(base.pages) !== JSON.stringify(pages) || photos !== Boolean(base.show_photos));
  // Cancel with edits not saved asks once before it drops them.
  const confirm = useConfirm();
  const cancel = useGuardedClose(confirm, changed, () => setEditing(null));
  // ... and so does every other way out the user starts: a top tab, back, Switch user, Sign out.
  const ask = confirm.ask;
  useEffect(() => {
    if (!changed) return;
    // While a save is in flight a way out waits for it instead of offering to drop what is being saved.
    useUiStore.getState().setLeaveGuard(guardLeave(() => inFlight.current, (proceed) => ask({ title: "Discard changes?", body: "What you changed here is not saved.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", onConfirm: proceed })));
    return () => useUiStore.getState().setLeaveGuard(null);
  }, [changed, ask]);

  // The buttons could not be read: said, with Retry, instead of placeholders for ever.
  const loadError = editorLoadError({ ready: base != null, layoutId: station.layout_id, layout: layoutQ.error, link: link.error, menu: menuQ.error });
  const retryLoad = () => void (station.layout_id ? layoutQ.refetch() : link.error ? link.refetch() : menuQ.refetch());

  const [hint] = useState(() => editHint(typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches));

  const save = async () => {
    if (!base || inFlight.current) return;
    const run = saveOnce();
    inFlight.current = run;
    await run;
    inFlight.current = null;
  };
  /** True when the buttons were saved. */
  const saveOnce = async (): Promise<boolean> => {
    if (!base) return false;
    setSaving(true);
    setError(null);
    // Each attempt is its own request: a retry with a new approval is not a replay of the refused one.
    const send = (overrideId: string | null) => saveLayout(api, { layout: { ...base, pages, show_photos: photos }, stationId: station.id }, { overrideId });
    try {
      let saved: Layout;
      try {
        saved = await send(editing?.overrideId ?? null);
      } catch (e) {
        // The approval runs out after two minutes: a lower role is asked for a Manager's PIN again, as for any approval.
        if (!(e instanceof ApiError && e.code === "permission_denied" && editAccess(staff.role) === "approval")) throw e;
        const grant = await useUiStore.getState().requestOverride({ subject: { action: "layouts.edit", target_kind: "station", target_id: station.id, args: {} }, title: "Save the menu buttons", quote: null, minRole: "manager" });
        if (!grant) return false;
        // The new approval is the one edit mode holds from now on.
        setEditing({ orderId: order.id, overrideId: grant.override_id });
        saved = await send(grant.override_id);
      }
      qc.setQueryData(posKeys.layout(saved.id), saved);
      if (station.layout_id !== saved.id) useStationStore.getState().updateStation({ ...station, layout_id: saved.id });
      setEditing(null);
      return true;
    } catch (e) {
      const err = toApiError(e);
      setStale(err.code === "version_conflict");
      setError(err);
      return false;
    } finally {
      setSaving(false);
    }
  };

  /**
   * After a refused save: the buttons as the register has them now, the edits made here dropped on purpose. The
   * station's layout is read from the register again first: a refused first save means the station has one now.
   */
  const reload = async () => {
    setError(null);
    try {
      const now = await reloadStationButtons({ stations: () => listStations(api, station.outlet_id), layout: (id) => getLayout(api, id) }, station.id);
      if (now.layout) qc.setQueryData(posKeys.layout(now.layout.id), now.layout);
      const cur = useStationStore.getState().station;
      if (cur && cur.layout_id !== now.layoutId) useStationStore.getState().updateStation({ ...cur, layout_id: now.layoutId });
      // No layout and the menu not loaded yet: nothing to start from, so it stays stale (Save off) until there is.
      const next = afterReload(now, menu);
      if (next.base) seed(next.base);
      else {
        setBase(null);
        setPages([]);
        setPhotos(false);
      }
      setStale(next.stale);
    } catch (e) {
      setError(toApiError(e));
    }
  };

  return (
    <Frame
      sub={{
        title: "Menu buttons",
        note: hint,
        actions: (
          <div className="flex items-center gap-2">
            <Button variant="quiet" size="lg" isDisabled={saving} onPress={cancel}>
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
                    Discard mine, use latest
                  </Button>
                ) : null}
              </>
            ) : loadError ? (
              <>
                <InlineError error={toApiError(loadError)} className="min-w-0 flex-1" />
                <Button variant="secondary" size="md" onPress={retryLoad}>
                  Retry
                </Button>
              </>
            ) : (
              <div className="flex-1" />
            )}
            {base ? (
              <Switch isSelected={photos} onChange={setPhotos}>
                Show photos
              </Switch>
            ) : null}
            {page && !folder ? (
              <Button variant="quiet" size="md" onPress={() => setColouring(true)}>
                Colour {page.name}
              </Button>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            {!base ? (
              loadError ? null : (
                <div className="grid grid-cols-4 gap-4">
                  {Array.from({ length: 8 }, (_, i) => (
                    <Skeleton key={i} className="h-24 w-[136px]" />
                  ))}
                </div>
              )
            ) : (
              <TileGrid
                tiles={shown}
                label={folder?.label ?? page?.name ?? "Buttons"}
                onMove={(id, targetId) => setPages((p) => moveTo(p, id, targetId))}
                renderTile={(t, onPress) => {
                  if (t.kind === "folder") return <FolderTile label={t.label} colour={t.color} count={t.tiles.length} tall={photos} onPress={onPress} />;
                  const product = menu?.products[t.product_id];
                  return <Tile label={t.label} colour={t.color} priceCents={product && !product.open_price ? priceFor(product, order.order_type) : null} soldOut={product?.sold_out} photo={photos ? tilePhoto(product) : undefined} onPress={onPress} />;
                }}
                onOpen={setOpen}
              />
            )}
          </div>
        </div>
      </div>

      {confirm.dialog}
      <ButtonSheet
        tile={tile}
        pages={pages}
        siblings={shown}
        canPrice={canReprice(staff.role)}
        orderType={order.order_type}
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
          value={shown.length && shown.every((t) => t.color === shown[0]!.color) ? shown[0]!.color : null}
          onChange={(c) => page && setPages((p) => colourPage(p, page.id, c, menu))}
        />
      </Sheet>
    </Frame>
  );
}

/** A finger holds a button this long before it carries it: a quicker swipe scrolls the grid. */
const HOLD_MS = 250;
/** A carried button this close to the top or bottom of the grid's scroll area scrolls it. */
const EDGE_PX = 56;

/**
 * The buttons in a grid that a finger reorders: press and hold a button (a mouse: press and move) to carry it, the
 * others make room as it passes over them, and it lands where it is let go; near the top or bottom edge the grid
 * scrolls. A swipe scrolls the grid, and a tap opens the button, as does a hold let go without moving. Move earlier and later in its sheet do the same.
 */
function TileGrid({ tiles, label, onMove, onOpen, renderTile }: { tiles: LayoutTile[]; label: string; onMove: (id: string, targetId: string) => void; onOpen: (id: string) => void; renderTile: (t: LayoutTile, onPress: () => void) => React.ReactNode }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLDivElement>());
  type Press = { id: string; pointerId: number; el: HTMLDivElement; track: PressTrack; x: number; y: number; grabX: number; grabY: number; armed: boolean; timer: number | null };
  const press = useRef<Press | null>(null);
  const justDragged = useRef(false);
  const scrollDir = useRef(0);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const latest = useRef({ tiles, onMove });
  latest.current = { tiles, onMove };

  // The carried button follows the finger from wherever the grid has reflowed it to.
  const follow = (d: { id: string; x: number; y: number } | null) => {
    const el = d ? els.current.get(d.id) : null;
    const grid = gridRef.current;
    if (!d || !el || !grid || !press.current) return;
    const g = grid.getBoundingClientRect();
    el.style.transform = `translate(${d.x - press.current.grabX - (g.left + el.offsetLeft)}px, ${d.y - press.current.grabY - (g.top + el.offsetTop)}px)`;
  };
  useLayoutEffect(() => follow(drag));

  // The button under the finger makes room for the carried one.
  const over = (p: Press) => {
    const { tiles: list, onMove: move } = latest.current;
    for (const [id, el] of els.current) {
      if (id === p.id) continue;
      const r = el.getBoundingClientRect();
      if (p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) {
        const to = list.findIndex((t) => t.id === id);
        if (to >= 0 && list.findIndex((t) => t.id === p.id) !== to) move(p.id, id);
        break;
      }
    }
  };

  // Once a button is carried the grid does not scroll under the finger; before that, a swipe scrolls it as usual.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const hold = (e: TouchEvent) => {
      if (press.current?.armed) e.preventDefault();
    };
    grid.addEventListener("touchmove", hold, { passive: false });
    return () => grid.removeEventListener("touchmove", hold);
  }, []);

  // A press ends however the finger goes. The button lets go of a finger's pointer, so a swipe's moves and its cancel can
  // land outside it, and a press left open would lift the button once the hold time had passed.
  useEffect(() => {
    const gone = (e: PointerEvent) => {
      if (press.current?.pointerId === e.pointerId) end(false);
    };
    window.addEventListener("pointercancel", gone);
    window.addEventListener("pointerup", gone);
    return () => {
      window.removeEventListener("pointercancel", gone);
      window.removeEventListener("pointerup", gone);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- end reads the press through refs, and onOpen only when released

  // Near an edge, the carried button scrolls the grid, a little each frame.
  const carrying = drag != null;
  useEffect(() => {
    if (!carrying) return;
    let frame = 0;
    const tick = () => {
      const box = gridRef.current?.parentElement;
      const p = press.current;
      if (box && p && scrollDir.current) {
        box.scrollTop += scrollDir.current * 8;
        follow({ id: p.id, x: p.x, y: p.y });
        over(p);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [carrying]); // eslint-disable-line react-hooks/exhaustive-deps -- reads the latest press and tiles through refs

  const pickUp = (p: Press) => {
    p.armed = true;
    try {
      p.el.setPointerCapture(p.pointerId);
    } catch {
      // The pointer has already gone: nothing to carry.
    }
    setDrag({ id: p.id, x: p.x, y: p.y });
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p: Press = { id, pointerId: e.pointerId, el: e.currentTarget, track: pressStart(e.clientX, e.clientY), x: e.clientX, y: e.clientY, grabX: e.clientX - r.left, grabY: e.clientY - r.top, armed: false, timer: null };
    press.current = p;
    if (e.pointerType !== "mouse") p.timer = window.setTimeout(() => press.current === p && pickUp(p), HOLD_MS);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return;
    p.x = e.clientX;
    p.y = e.clientY;
    p.track = pressMoved(p.track, p.x, p.y);
    if (!p.armed) {
      if (!p.track.far) return;
      // A finger that moves before the hold is a swipe: the grid scrolls, nothing is carried.
      if (e.pointerType !== "mouse") return void end(false);
      pickUp(p);
    }
    setDrag({ id: p.id, x: p.x, y: p.y });
    const box = gridRef.current?.parentElement?.getBoundingClientRect();
    scrollDir.current = box ? (p.y < box.top + EDGE_PX ? -1 : p.y > box.bottom - EDGE_PX ? 1 : 0) : 0;
    over(p);
  };
  // Let go (`released`), or the press was taken over (a swipe, the system). A held button let go where it was lifted is a tap.
  const end = (released: boolean) => {
    const p = press.current;
    if (p?.timer) window.clearTimeout(p.timer);
    if (p?.armed) {
      const el = els.current.get(p.id);
      if (el) el.style.transform = "";
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      if (released && releasedAsTap(p.track)) onOpen(p.id);
    }
    press.current = null;
    scrollDir.current = 0;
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
          onPointerUpCapture={() => end(true)}
          onPointerCancelCapture={() => end(false)}
          onContextMenu={(e) => e.preventDefault()}
          className={drag?.id === t.id ? "relative z-10 cursor-grabbing rounded-tile shadow-sheet select-none [-webkit-touch-callout:none]" : "select-none [-webkit-touch-callout:none]"}
        >
          {renderTile(t, () => {
            if (!justDragged.current) onOpen(t.id);
          })}
        </div>
      ))}
    </div>
  );
}

/** A sheet as tall as what is in it, at the top right, so a short one leaves no empty space above its footer. */
const FIT_CONTENT = "sm:h-auto! sm:max-h-[calc(100%-16px)] sm:self-start";

/** One button: its label, colour, place and duplicates; its product's price for a role that may change it. */
function ButtonSheet({ tile, pages, siblings, canPrice, orderType, onChange, onOpenFolder, onClose }: { tile: LayoutTile | null; pages: LayoutPage[]; siblings: LayoutTile[]; canPrice: boolean; orderType: OrderType; onChange: (pages: LayoutPage[]) => void; onOpenFolder: (id: string) => void; onClose: () => void }) {
  const { menu } = usePos();
  const [label, setLabel] = useState("");
  const [pricing, setPricing] = useState(false);
  useEffect(() => {
    setLabel(tile?.label ?? "");
    setPricing(false);
  }, [tile?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a new button, not each keystroke
  const product = tile?.kind === "product" ? menu?.products[tile.product_id] : undefined;
  // Earlier and later among the buttons shown: one hidden while its product is off the menu keeps its place.
  const at = tile ? siblings.findIndex((t) => t.id === tile.id) : -1;
  const pos = at >= 0 ? { index: at, count: siblings.length } : null;
  const emptyLabel = !label.trim();
  const apply = (next: LayoutPage[]) => onChange(next);

  return (
    <>
      <Sheet
        labelledClose
        isOpen={Boolean(tile) && !pricing}
        isDismissable={!emptyLabel}
        onOpenChange={(o) => (!o && !emptyLabel ? onClose() : undefined)}
        title={tile?.label ?? ""}
        className={FIT_CONTENT}
        footer={
          <>
            {tile?.kind === "folder" ? (
              <Button variant="secondary" size="lg" onPress={() => onOpenFolder(tile.id)}>
                Open folder
              </Button>
            ) : null}
            <div className="flex-1" />
            <Button variant="primary" size="lg" isDisabled={emptyLabel} onPress={onClose} className="min-w-[160px]">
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
              maxLength={LABEL_MAX}
              onChange={(v) => {
                setLabel(v);
                apply(updateTile(pages, tile.id, { label: v }));
              }}
            />
            <Swatches label="Colour" showLabel value={tile.color} onChange={(c) => apply(updateTile(pages, tile.id, { color: c }))} />
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="md" isDisabled={!pos || pos.index === 0} onPress={() => pos && apply(moveTo(pages, tile.id, siblings[pos.index - 1]!.id))}>
                Move earlier
              </Button>
              <Button variant="secondary" size="md" isDisabled={!pos || pos.index >= pos.count - 1} onPress={() => pos && apply(moveTo(pages, tile.id, siblings[pos.index + 1]!.id))}>
                Move later
              </Button>
              {tile.kind === "product" ? (
                <MenuTrigger>
                  <Button variant="secondary" size="md">
                    Copy to…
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
              {product && canPrice && !product.open_price ? (
                <Button variant="secondary" size="md" onPress={() => setPricing(true)}>
                  Change price
                </Button>
              ) : null}
              {product ? (
                <Button
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    setLabel(product.name.slice(0, LABEL_MAX));
                    apply(resetTile(pages, tile.id, product.name));
                  }}
                >
                  Restore name and colour
                </Button>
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
                  Remove button
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Sheet>
      {product && pricing ? <PriceSheet product={product} orderType={orderType} onClose={() => setPricing(false)} /> : null}
    </>
  );
}

/**
 * The product's base price, through the register's own change: said plainly above the keypad that it is not this
 * button's alone, and that a price the order type has of its own stays. The confirm names the old price and the new.
 */
function PriceSheet({ product, orderType, onClose }: { product: CompiledProduct; orderType: OrderType; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const { money } = useLocale();
  const [pad, setPad] = useState({ digits: String(product.price), touched: false });
  const digits = pad.digits;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const cents = Number(digits || "0");
  const note = ownPriceNote(product, orderType, money);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await setProductPrice(api, product.id, cents);
      await qc.invalidateQueries({ queryKey: ["pos", "menu"] });
      useUiStore.getState().notify({ text: `${product.name} is now ${money(cents)}`, tone: "success" }, 5000);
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
      className={FIT_CONTENT}
      footer={
        <Button variant="primary" size="lg" isDisabled={cents <= 0 || cents === product.price} isPending={busy} onPress={() => void confirm()} className="min-w-[260px]">
          Change {money(product.price)} to {money(cents)}
        </Button>
      }
    >
      <div className="flex flex-col items-center gap-4 pt-2">
        <InlineError error={error} className="w-full" />
        <div className="w-full text-body text-ink">
          <p>Changes the base price of {product.name}, not just this button. A price set for one order type stays.</p>
          {note ? <p className="mt-1">{note}</p> : null}
        </div>
        <AmountPad digits={digits} onChange={(next) => setPad((cur) => priceKeyed(cur, next))} mode="cents" hint={`Now ${money(product.price)}`} />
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

