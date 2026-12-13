"use client";

import { AllergyPills, Button, containsText, Money, QuantityStepper, ReasonPicker, Sheet, sortTaxes, modifierLabel } from "@sail/ui";
import { Fragment, useEffect, useState } from "react";
import type { OrderSnapshot, SnapshotLine } from "../api/types";
import { updateLine } from "../api/register";
import { useApi } from "../hooks/useApi";
import { useVoidReasons } from "../hooks/queries";
import { SENT_LINE } from "../lib/courses";
import type { useOrderActions } from "../hooks/useOrderActions";
import { ModifierPicker, selectionFromLine, toModifiers, unmetRequirement, type Selection } from "./ModifierPicker";
import { usePos } from "./PosContext";
import { NO_NOTE, joinNote, QuickNotes, splitNote, type NoteParts } from "./QuickNotes";
import { GREY_PILL } from "./styles";
import { AllergyField } from "./Catalogue";
import { sameAllergens, sortAllergens } from "@sail/shared";

export type LineSheetProps = {
  order: OrderSnapshot;
  line: SnapshotLine | null;
  onClose: () => void;
  actions: ReturnType<typeof useOrderActions>;
};

/**
 * A line's choices as the sheet compares and prices them: each option of each group and how many of it ("2× Ondeh
 * ondeh" is not "1×"), in no order. A saved line's choices may come in another order than the picker's (a guest's line,
 * an older one: the picker puts required groups first); they are still the same choices.
 */
const choiceSet = (ms: readonly { group_id: string; product_id: string; quantity?: number }[]) =>
  ms
    .map((m) => `${m.group_id}:${m.product_id}×${m.quantity ?? 1}`)
    .sort()
    .join("|");

/**
 * The line sheet: quantity, quick notes, seat, hold, and Remove
 * (before sending: one tap, no reason) or Void (after sending: a reason, and manager approval).
 */
export function LineSheet({ order, line, onClose, actions }: LineSheetProps) {
  const { menu, station, offline } = usePos();
  const reasons = useVoidReasons();
  const [quantity, setQuantity] = useState(1);
  const [noteParts, setNoteParts] = useState<NoteParts>(NO_NOTE);
  const notes = joinNote(noteParts) ?? "";
  const [seat, setSeat] = useState<number | null>(null);
  const [course, setCourse] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection>({});
  const [allergies, setAllergies] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const api = useApi();
  /**
   * The register's figures for the choices on screen (a dry run of the quantity and options), so the box follows the
   * stepper both ways (A-N2) and a changed size or option (review 3, S5). `key` names the choices it priced: a figure for
   * anything else is never shown.
   */
  const [priced, setPriced] = useState<{ key: string; line: SnapshotLine } | null>(null);
  const [pricedFailed, setPricedFailed] = useState(false);
  const lineId = line?.id ?? null;
  const unsent = line ? line.status !== "fired" : false;
  const product = line ? menu?.products[line.product_id] : undefined;
  const editsModifiers = Boolean(unsent && menu && product && product.modifier_groups.length > 0);
  // Changed only when the picker's choices differ from the saved ones, counted as selected: an untouched line is the same
  // line even if the menu's limits were lowered since, so its counts are never clamped by being sent again unchanged.
  const savedChoices = line && editsModifiers ? choiceSet(line.modifiers) : null;
  const modifiersChanged = Boolean(editsModifiers && menu && product && savedChoices !== choiceSet(toModifiers(menu, product, selection, { clamp: false })));
  // What a save sends for the choices: only a change, and then as the picker takes them.
  const chosen = modifiersChanged && menu && product ? toModifiers(menu, product, selection).map((m) => ({ group_id: m.group_id, product_id: m.product_id, quantity: m.quantity })) : null;
  // The line and the order's version are in the key: a figure for another line, or for the order before it changed, never shows.
  const savedKey = line ? priceKey(line.id, order.version, line.quantity, savedChoices) : "";
  const currentKey = priceKey(lineId ?? "", order.version, quantity, chosen ? choiceSet(chosen) : savedChoices);
  const chosenJson = chosen ? JSON.stringify(chosen) : null;
  const unmetNow = editsModifiers && menu && product ? unmetRequirement(menu, product, selection) : null;
  useEffect(() => {
    setPricedFailed(false);
    if (!lineId || !unsent || currentKey === savedKey || offline || unmetNow) return;
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const res = await updateLine(api, order.id, lineId, { quantity, ...(chosenJson ? { modifiers: JSON.parse(chosenJson) as NonNullable<typeof chosen> } : {}), dry_run: true });
        const after = res.data.lines.find((l) => l.id === lineId);
        if (!gone && after) setPriced({ key: currentKey, line: after });
      } catch {
        // No figure is better than a wrong one: the box says the total shows once saved.
        if (!gone) {
          setPriced(null);
          setPricedFailed(true);
        }
      }
    }, 200);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [api, order.id, lineId, unsent, quantity, chosenJson, currentKey, savedKey, offline, unmetNow]);

  // What the line saves, as the sheet edits it: a change here from elsewhere puts the form back on the saved line.
  const savedValues = line ? JSON.stringify([line.id, line.quantity, line.notes, line.seat_no, line.course_no ?? null, choiceSet(line.modifiers), [...new Set(line.allergy_flags ?? [])].sort()]) : null;
  useEffect(() => {
    setPriced(null);
    if (!line) return;
    setQuantity(line.quantity);
    setNoteParts(splitNote(line.notes));
    setSeat(line.seat_no);
    setCourse(line.course_no ?? null);
    setSelection(selectionFromLine(line));
    setAllergies(line.allergy_flags ?? []);
    setRemoving(false);
    // Reset when another line opens or another till changes what this line saves, not when a refetched snapshot hands
    // over a new object with the same saved values: that would drop what was just tapped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedValues]);

  if (!line) return <Sheet labelledClose isOpen={false} onOpenChange={() => undefined} title="" children={null} />;

  const sent = line.status === "fired";
  const canEditModifiers = !sent && menu && product && product.modifier_groups.length > 0;
  const unmet = canEditModifiers ? unmetRequirement(menu, product, selection) : null;
  const contains = containsText(product?.allergens);
  const seats = Math.max(order.pax ?? 0, ...order.lines.map((l) => l.seat_no ?? 0), seat ?? 0, 1);

  // The saved note as these parts would write it: an old "No ice, Less sugar" opened and not touched is not a change.
  const unchangedNote = joinNote(splitNote(line.notes));
  // Courses on and a dine-in order: an unsent line can move to another course; a sent one shows its course.
  const courses = order.order_type === "dine_in" && line.course_no !== undefined ? (menu?.courses ?? []) : [];
  const courseChanged = courses.length > 0 && !sent && course !== (line.course_no ?? null);
  // The options on screen, each at its own count, sent only when they changed: "2× Ondeh ondeh" stays 2.
  const modifiers = canEditModifiers ? chosen : null;
  const allergiesChanged = !sent && !sameAllergens(allergies, line.allergy_flags);
  const changed = quantity !== line.quantity || (notes.trim() || null) !== unchangedNote || seat !== line.seat_no || courseChanged || modifiersChanged || allergiesChanged;

  const save = async () => {
    setBusy(true);
    const patch: Parameters<typeof actions.patchLine>[1] = {};
    if (quantity !== line.quantity) patch.quantity = quantity;
    if ((notes.trim() || null) !== unchangedNote) patch.notes = notes.trim() || null;
    if (seat !== line.seat_no) patch.seat_no = seat;
    if (courseChanged) patch.course_no = course;
    if (allergiesChanged) patch.allergy_flags = sortAllergens(allergies);
    // A course move alone sends only the course and leaves an Undo that names it; its revert puts the line back in its
    // course. With other changes in the same save (a choice's count among them) there is none, as for any other edit
    // here: an Undo must undo what it says and nothing more.
    const onlyCourse = courseChanged && patch.quantity === undefined && patch.notes === undefined && patch.seat_no === undefined && !modifiersChanged && !allergiesChanged;
    if (modifiers && !onlyCourse) patch.modifiers = modifiers;
    const undo = onlyCourse ? `Moved ${line.name} to ${course == null ? "no course" : (courses.find((c) => c.course_no === course)?.name ?? "no course")}` : undefined;
    const snap = await actions.patchLine(line.id, patch, undo);
    setBusy(false);
    if (snap) onClose();
  };

  // Hold a pending line; Fire a held one: it goes to the kitchen now.
  const holdOrFire = async () => {
    setBusy(true);
    const snap = line.status === "held" ? await actions.fireHeld(new Set(), { id: line.id, name: line.name }) : await actions.patchLine(line.id, { hold: true }, `Held ${line.name}`);
    setBusy(false);
    if (snap) onClose();
  };

  const remove = async (reason?: { id?: string; text: string }) => {
    setBusy(true);
    const snap = await actions.removeLine(line, reason, quantity < line.quantity ? quantity : undefined);
    setBusy(false);
    if (snap) onClose();
  };


  return (
    <Sheet labelledClose
      isOpen
      onOpenChange={(o) => (!o ? onClose() : undefined)}
      title={line.name}
      description={
        <>
          <span className="inline-flex items-center gap-2">
            Order {order.order_no}
          </span>
          {contains ? <span className="block">{contains}</span> : null}
        </>
      }
      isDismissable={!busy}
      footer={
        removing ? (
          <>
            <span className="mr-auto text-body text-ink-2">{`Sent · round ${line.fire_round}. Tap a reason to void it.`}</span>
            <Button variant="quiet" size="lg" onPress={() => setRemoving(false)} isDisabled={busy} className={GREY_PILL}>
              Keep the line
            </Button>
          </>
        ) : (
          <>
            <span className="mr-auto text-body text-ink-2">{sent ? `Sent · round ${line.fire_round}.` : line.status === "held" ? "Held." : "Not sent yet."}</span>
            {!offline ? (
              <Button variant="quiet" size="lg" isDisabled={busy} onPress={() => (sent ? setRemoving(true) : void remove())} className={GREY_PILL + (sent && !["manager", "finance", "admin"].includes(actions.role ?? "") ? " flex-col gap-0! py-1" : "")}>
                <span>{sent ? "Void item" : "Remove item"}</span>
                {sent && !["manager", "finance", "admin"].includes(actions.role ?? "") ? <span className="rounded-chip bg-status-bill-tint px-2 text-[12px] leading-[18px] text-status-bill">Manager approval</span> : null}
              </Button>
            ) : null}
            {!sent ? (
              <Button variant="secondary" size="lg" isDisabled={busy || offline} onPress={holdOrFire}>
                {line.status === "held" ? "Fire" : "Hold"}
              </Button>
            ) : null}
            {!sent ? (
              <Button variant="primary" size="lg" isDisabled={!changed || Boolean(unmet) || busy || offline} isPending={busy} onPress={save}>
                {unmet ?? "Save changes"}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {removing ? (
        <div className="flex flex-col gap-4">
          {/* The line's figures first, then the reasons; one tap on a reason removes it. */}
          <LineTotal line={line} taxMode={order.totals.tax_mode} />
          <p className="text-line font-medium text-ink">Reason for voiding it</p>
          {quantity < line.quantity ? (
            <p className="text-body text-ink-2">
              Voiding {quantity} of {line.quantity}.
            </p>
          ) : null}
          <ReasonPicker reasons={(reasons.data ?? []).map((r) => ({ id: r.id, name: r.name }))} onPick={(r) => void remove(r)} isDisabled={busy} />
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <section className="flex items-center justify-between gap-4">
            <h3 className="text-[16px] font-medium text-ink">Quantity</h3>
            <QuantityStepper value={quantity} onChange={setQuantity} min={1} max={sent ? line.quantity : 999} />
          </section>
          {sent ? <p className="text-body text-ink-2">{SENT_LINE}</p> : null}
          {currentKey === savedKey ? (
            <LineTotal line={line} taxMode={order.totals.tax_mode} />
          ) : !sent && priced?.key === currentKey ? (
            <LineTotal line={priced.line} taxMode={order.totals.tax_mode} />
          ) : sent ? (
            <>
              <LineTotal line={line} taxMode={order.totals.tax_mode} />
              <p className="text-body text-ink-2">Voiding {quantity} of {line.quantity}. The figures above are the whole line as sent.</p>
            </>
          ) : (
            <p className="rounded-tile border border-rule px-4 py-3 text-body text-ink-2" role="status">
              {quantity} × {line.name} · {pricedFailed || unmet ? "the register gives the total once saved." : "checking the price with the register…"}
            </p>
          )}
          {station.seats_enabled && order.order_type === "dine_in" && !sent ? (
            <section>
              <h3 className="mb-2 text-[16px] font-medium text-ink">Seat</h3>
              <div className="flex flex-wrap gap-2">
                {[null, ...Array.from({ length: seats }, (_, i) => i + 1)].map((s) => (
                  <Button key={s ?? "shared"} size="lg" variant={s === seat ? "primary" : "quiet"} onPress={() => setSeat(s)} className={"min-w-14" + (s === seat ? "" : " " + GREY_PILL)}>
                    {s ?? "Shared"}
                  </Button>
                ))}
                <Button size="lg" variant="quiet" onPress={() => setSeat(seats + 1)} className="rounded-chip">
                  + Seat
                </Button>
              </div>
            </section>
          ) : null}
          {courses.length && !sent ? (
            <section>
              <h3 className="mb-2 text-[16px] font-medium text-ink">Course</h3>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Course">
                {[null, ...courses.map((c) => c.course_no)].map((n) => (
                  <Button key={n ?? "none"} size="lg" variant={n === course ? "primary" : "quiet"} aria-pressed={n === course} onPress={() => setCourse(n)} className={"max-w-full min-w-14" + (n === course ? "" : " " + GREY_PILL)}>
                    <span className="truncate">{n == null ? "No course" : courses.find((c) => c.course_no === n)!.name}</span>
                  </Button>
                ))}
              </div>
            </section>
          ) : courses.length ? (
            <section className="flex items-center justify-between gap-4">
              <h3 className="text-[16px] font-medium text-ink">Course</h3>
              <span className="min-w-0 truncate text-body text-ink-2">{courses.find((c) => c.course_no === line.course_no)?.name ?? "No course"}</span>
            </section>
          ) : null}
          {canEditModifiers ? (
            <section>
              <h3 className="mb-2 text-[16px] font-medium text-ink">Choices</h3>
              <ModifierPicker menu={menu} product={product} selection={selection} onChange={setSelection} />
            </section>
          ) : line.modifiers.length ? (
            <section>
              <h3 className="mb-1 text-[16px] font-medium text-ink">Choices</h3>
              <ul className="text-body text-ink-2">
                {line.modifiers.map((m) => (
                  <li key={m.modifier_id}>· {modifierLabel(m)}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {!sent ? (
            <section>
              <h3 className="mb-2 text-[16px] font-medium text-ink">Notes</h3>
              <QuickNotes value={noteParts} onChange={setNoteParts} />
            </section>
          ) : line.notes ? (
            <p className="text-body text-ink-2 italic">{line.notes}</p>
          ) : null}
          {!sent ? (
            <AllergyField value={allergies} onChange={setAllergies} />
          ) : line.allergy_flags?.length ? (
            <section>
              <h3 className="mb-2 text-[16px] font-medium text-ink">Allergy</h3>
              <AllergyPills codes={line.allergy_flags} tone="alert" />
            </section>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}

/** The line's figures as the register priced them, in a bordered card: the items, its share of discounts and fees, tax, and the line total. */
function LineTotal({ line, taxMode }: { line: SnapshotLine; taxMode: string }) {
  const a = line.amounts;
  const row = (label: string, cents: number, signed = false) => (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-[13.5px] text-ink-2">{label}</dt>
      <dd>
        <Money cents={cents} signed={signed} size="body" className="text-[13.5px] text-ink" />
      </dd>
    </div>
  );
  return (
    <dl className="flex flex-col gap-1 rounded-tile border border-rule px-4 py-3" aria-label="Line total">
      {row(`${line.quantity} × ${line.name}`, a.base)}
      {a.discount ? row("Discounts", -Math.abs(a.discount), true) : null}
      {a.fee ? row("Service and fees", a.fee) : null}
      {line.taxes.length ? sortTaxes(line.taxes).map((t, i) => <Fragment key={i}>{row(taxMode === "inclusive" ? `${t.name} (included)` : t.name, t.amount)}</Fragment>) : a.tax ? row(taxMode === "inclusive" ? "Tax (included)" : "Tax", a.tax) : null}
      <div className="mt-1.5 flex items-center justify-between gap-3 border-t border-rule pt-2.5">
        <dt className="text-[15px] font-semibold text-ink">Line total</dt>
        <dd>
          <Money cents={a.total} size="title" className="text-ink" />
        </dd>
      </div>
    </dl>
  );
}

/** What a dry run priced: the quantity and, where the options can change, the options chosen. */
function priceKey(lineId: string, version: number, quantity: number, choices: string | null): string {
  return JSON.stringify([lineId, version, quantity, choices]);
}
