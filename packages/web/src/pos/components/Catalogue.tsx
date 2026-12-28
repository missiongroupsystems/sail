"use client";

import { ALLERGEN_OPTIONS, AmountPad, Button, containsText, cx, FolderTile, fromPrice, QuantityStepper, Sheet, SearchField, SectionRail, Skeleton, Tile, TogglePills, useLocale } from "@sail/ui";
import { useMemo, useState } from "react";
import type { CompiledProduct, FolderTile as FolderTileData, OrderSnapshot, ProductTile } from "../api/types";
import type { useOrderActions } from "../hooks/useOrderActions";
import { needsChoices, priceFor, searchMenu, tileIndex, tileRestriction } from "../lib/menu";
import { foldQuery } from "@sail/shared";
import { POS_API_URL } from "../api/client";
import { useUiStore } from "../state/ui";
import { defaultSelection, ModifierPicker, toModifiers, unmetRequirement, type Selection } from "./ModifierPicker";
import { usePos } from "./PosContext";
import { joinNote, NO_NOTE, QuickNotes, type NoteParts } from "./QuickNotes";

type Panel = { kind: "modifiers"; product: CompiledProduct } | { kind: "open-price"; product: CompiledProduct } | null;

export type CatalogueProps = {
  order: OrderSnapshot;
  actions: ReturnType<typeof useOrderActions>;
  activeSeat: number | null;
  /** Lines of a QR order still waiting for acceptance: not counted on the tiles. */
  waitingLineIds?: ReadonlySet<string>;
};

/**
 * Section rail, catalogue grid and search. One tap adds a simple
 * item; items with required choices open the modifier sheet over the grid.
 */
export function Catalogue({ order, actions, activeSeat, waitingLineIds }: CatalogueProps) {
  const { menu, layout, staff, offline } = usePos();
  const notify = useUiStore((s) => s.notify);
  const [pageId, setPageId] = useState<string | null>(null);
  const [folder, setFolder] = useState<FolderTileData | null>(null);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel>(null);

  const page = layout?.pages.find((p) => p.id === pageId) ?? layout?.pages[0] ?? null;
  const layoutTiles = useMemo(() => tileIndex(layout), [layout]);
  const results = useMemo(() => (menu && foldQuery(query) ? searchMenu(menu, query) : null), [menu, query]);
  // How many of each item the order holds (voided ones out, and a waiting QR order's, which is on no bill until
  // accepted): a count on its tile (review 3, S8).
  const onOrder = useMemo(() => {
    const n = new Map<string, number>();
    for (const l of order.lines) if (l.status !== "voided" && !waitingLineIds?.has(l.id)) n.set(l.product_id, (n.get(l.product_id) ?? 0) + l.quantity);
    return n;
  }, [order.lines, waitingLineIds]);

  // Search results keep the layout's colour and access level, so search is never a way around a restricted tile.
  const tiles: ProductTile[] | null = results ? results.map((p) => ({ id: `s:${p.id}`, kind: "product", label: p.name, color: layoutTiles.get(p.id)?.color ?? "stone", access_level: layoutTiles.get(p.id)?.access_level ?? "everyone", product_id: p.id })) : null;
  const shown = tiles ?? folder?.tiles ?? page?.tiles ?? [];
  // Photos are the station's choice (its layout's), off unless someone turned them on.
  const photos = layout?.show_photos === true;

  const press = (tile: ProductTile) => {
    if (!menu) return;
    const product = menu.products[tile.product_id];
    if (!product) return notify({ text: `${tile.label} is not on this menu`, remedy: "Add it to this menu in the back office.", tone: "alert", orderId: order.id });
    if (!product.available_now) return notify({ text: `${product.name}: ${product.unavailable_reason ?? "not available"}`, remedy: product.sold_out ? "Choose something else, or restore it from the sold-out list." : "Choose something else.", tone: "info", orderId: order.id });
    // Offline, an item is kept on the order and sent when the register is back; an open price needs a manager's approval through the register.
    if (offline && product.open_price) return notify({ text: "Offline", remedy: "An open price needs a Manager's approval, which needs a connection. Reconnecting…", tone: "alert", orderId: order.id });
    const restricted = tileRestriction(tile.access_level, staff.role);
    if (restricted && !product.open_price) return notify({ text: `${product.name} needs ${restricted} or above`, remedy: "Ask someone with that role to add it.", tone: "info", orderId: order.id });
    if (product.open_price) return setPanel({ kind: "open-price", product });
    if (needsChoices(menu, product)) return setPanel({ kind: "modifiers", product });
    void actions.addLine({ product, quantity: 1, seat: activeSeat, orderType: order.order_type });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-3">
      <SectionRail
        items={(layout?.pages ?? []).map((p) => ({ id: p.id, label: p.name }))}
        selectedId={query ? null : (page?.id ?? null)}
        onSelect={(id) => {
          setPageId(id);
          setFolder(null);
          setQuery("");
        }}
        folder={folder ? { label: folder.label, onBack: () => setFolder(null) } : null}
      />
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <SearchField value={query} onChange={setQuery} placeholder="Search the menu" className="shrink-0" />
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {!menu || !layout ? (
            <div className="grid grid-cols-4 gap-4">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-24 w-[136px]" />
              ))}
            </div>
          ) : (
            <>
              {query && results?.length === 0 ? <p className="px-1 py-2 text-body text-ink-2">Nothing on this menu matches “{query}”.</p> : null}
              <div className="grid grid-cols-[repeat(auto-fill,136px)] content-start gap-4 max-[900px]:grid-cols-[repeat(auto-fill,minmax(120px,1fr))] max-[900px]:gap-3" role="list" aria-label={folder ? folder.label : (page?.name ?? "Catalogue")}>
                {shown.map((tile) => {
                  if (tile.kind === "folder") return <FolderTile key={tile.id} label={tile.label} colour={tile.color} count={tile.tiles.length} tall={photos} onPress={() => setFolder(tile)} />;
                  const product = menu.products[tile.product_id];
                  const own = product && !product.open_price ? priceFor(product, order.order_type) : null;
                  // No price of its own, priced by a required choice: the lowest it can be ordered at, "from $9.00".
                  const from = product && own != null ? fromPrice(own, product.modifier_groups, menu.modifier_groups) : null;
                  return (
                    <Tile
                      key={tile.id}
                      label={tile.label}
                      colour={tile.color}
                      priceCents={from ?? own}
                      priceFrom={from != null}
                      soldOut={product?.sold_out}
                      unavailableReason={product ? (product.available_now ? null : product.unavailable_reason) : "Not on menu"}
                      capRemaining={product?.cap_remaining}
                      restrictedTo={tileRestriction(tile.access_level, staff.role)}
                      onOrder={onOrder.get(tile.product_id) || undefined}
                      needsChoice={product ? !product.open_price && needsChoices(menu, product) : false}
                      photo={photos ? tilePhoto(product) : undefined}
                      onPress={() => press(tile)}
                    />
                  );
                })}
              </div>
            </>
          )}
        </div>

        {menu && panel?.kind === "modifiers" ? (
          <ModifierSheet product={panel.product} orderType={order.order_type} onClose={() => setPanel(null)} onAdd={async (input) => {
            setPanel(null);
            await actions.addLine({ ...input, orderType: order.order_type, seat: activeSeat });
          }} />
        ) : null}
        {menu && panel?.kind === "open-price" ? (
          <OpenPriceSheet product={panel.product} onClose={() => setPanel(null)} onAdd={async (cents) => {
            setPanel(null);
            await actions.addLine({ product: panel.product, quantity: 1, openPrice: cents, orderType: order.order_type, seat: activeSeat });
          }} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * A button's photo with photos on: the product's small copy, straight from the register (a public address that changes
 * with the photo, so the device keeps it), or the photo itself when it has no small copy (one saved before there were
 * small copies, or by a client that sent none), or null for the quiet placeholder.
 */
export const tilePhoto = (product: CompiledProduct | undefined): string | null => (product?.image ? `${POS_API_URL}${product.image.small_url ?? product.image.url}` : null);

type AddInput = { product: CompiledProduct; quantity: number; modifiers: ReturnType<typeof toModifiers>; notes: string | null; allergyFlags: string[] };

/** The modifier sheet: over the catalogue, required groups first; Add stays disabled with the reason on the button. */
export function ModifierSheet({ product, orderType, onClose, onAdd }: { product: CompiledProduct; orderType: Parameters<typeof priceFor>[1]; onClose: () => void; onAdd: (input: AddInput) => Promise<void> }) {
  const { menu } = usePos();
  const { money } = useLocale();
  const [selection, setSelection] = useState<Selection>(() => (menu ? defaultSelection(menu, product) : {}));
  const [quantity, setQuantity] = useState(1);
  const [noteParts, setNoteParts] = useState<NoteParts>(NO_NOTE);
  const [allergies, setAllergies] = useState<string[]>([]);
  if (!menu) return null;
  const unmet = unmetRequirement(menu, product, selection);
  const contains = containsText(product.allergens);
  return (
    <Sheet labelledClose
      isOpen
      onOpenChange={(o) => (!o ? onClose() : undefined)}
      title={product.name}
      description={
        product.description || contains ? (
          <>
            {product.description}
            {contains ? <span className="block">{contains}</span> : null}
          </>
        ) : undefined
      }
      footer={
        <>
          <QuantityStepper value={quantity} onChange={setQuantity} />
          <div className="flex-1" />
          <Button
            variant="primary"
            size="lg"
            isDisabled={Boolean(unmet)}
            onPress={() => void onAdd({ product, quantity, modifiers: toModifiers(menu, product, selection), notes: joinNote(noteParts), allergyFlags: allergies })}
            className="min-w-[220px] text-[17px]"
          >
            {unmet ?? `Add ${quantity > 1 ? `${quantity} × ` : ""}${product.name}`}
          </Button>
        </>
      }
    >
      {/* The item's price before choices; its section is the one it was picked from. */}
      <p className="mb-5 font-heading text-[17px] font-semibold text-ink tabular">{money(priceFor(product, orderType))}</p>
      <ModifierPicker menu={menu} product={product} selection={selection} onChange={setSelection} />
      <section className="mt-6" aria-label="Notes for the kitchen">
        <h3 className="mb-2 text-[16px] font-medium text-ink">Notes</h3>
        <QuickNotes value={noteParts} onChange={setNoteParts} />
      </section>
      <AllergyField value={allergies} onChange={setAllergies} className="mt-6" />
    </Sheet>
  );
}

/** Open-price items: the amount pad, then Add (Manager approval when the role is below Manager). */
export function OpenPriceSheet({ product, onClose, onAdd }: { product: CompiledProduct; onClose: () => void; onAdd: (cents: number) => Promise<void> }) {
  const { money } = useLocale();
  const { staff } = usePos();
  const [digits, setDigits] = useState("");
  const cents = Number(digits || "0");
  const needsApproval = !["manager", "finance", "admin"].includes(staff.role);
  const contains = containsText(product.allergens);
  return (
    <Sheet labelledClose
      isOpen
      onOpenChange={(o) => (!o ? onClose() : undefined)}
      title={product.name}
      description={
        contains ? (
          <>
            Enter the price
            <span className="block">{contains}</span>
          </>
        ) : (
          "Enter the price"
        )
      }
      footer={
        <Button variant="primary" size="lg" isDisabled={cents <= 0} onPress={() => void onAdd(cents)} className="min-w-[260px]">
          Add {product.name} at {money(cents)}
          {needsApproval ? <span className="ml-2 rounded-chip bg-on-primary/15 px-2 text-caption text-on-primary">Manager approval</span> : null}
        </Button>
      }
    >
      <div className="flex justify-center pt-2">
        <AmountPad digits={digits} onChange={setDigits} mode="cents" hint="Open price · a Manager approves it" />
      </div>
    </Sheet>
  );
}

/** A guest's allergies for the kitchen: the allergen pills, none chosen to start, one tap each. */
export function AllergyField({ value, onChange, className }: { value: string[]; onChange: (codes: string[]) => void; className?: string }) {
  // The same pills as the back office, at the till's 44px touch height (the pills' own phone size).
  return <TogglePills label="Allergy" labelClassName="text-[16px] font-medium text-ink" options={ALLERGEN_OPTIONS} value={value} onChange={onChange} className={cx("[&_button]:h-11", className)} />;
}
