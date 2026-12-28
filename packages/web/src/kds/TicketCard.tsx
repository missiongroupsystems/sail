import { AllergyNote, AllergyPills, cx, mentionsAllergy, Pill, useLocale } from "@sail/ui";
import { Ban, Flame, Pencil, RotateCcw } from "lucide-react";
import { Fragment } from "react";
import { Button as AriaButton } from "react-aria-components";
import { allergenNames } from "@sail/shared";
import type { KitchenTicket, KitchenTicketLine } from "@/pos/api/types";
import { formatElapsed, ORDER_TYPE_LABEL } from "@/pos/lib/format";
import { courseSections, heldText } from "./courses";

/** How many bumped tickets the register's Done list holds (kitchen_tickets.list with done=true), the latest first. */
export const DONE_LIMIT = 50;

/** A ticket with nothing left to make (cancelled, or every line voided) is cleared rather than bumped. */
export function toClear(t: KitchenTicket): boolean {
  return t.status === "cancelled" || (t.lines.length > 0 && t.lines.every((l) => l.quantity - l.voided_quantity <= 0));
}

export function ticketTitle(t: KitchenTicket): string {
  if (t.order_type === "dine_in" && t.table_name) return `Table ${t.table_name}`;
  return t.customer_name ? `${t.customer_name} · ${t.order_no}` : t.order_no;
}

const AGE_CHIP = { neutral: "bg-surface-2 text-ink", warn: "bg-status-sent-tint text-status-sent", late: "bg-status-alert text-surface" } as const;

/**
 * A ticket, read from a metre and a half through steam: the table or order in large type, the time it has waited
 * in a chip that turns amber then red, the quantity leading every line. The whole
 * card is the bump target; the Bump pill in its footer is part of it. In the Done list (`recall`) the chip says when it
 * was bumped ("Bumped 2:32 pm"), the card is the recall target instead, with a quiet Recall, and a ticket with nothing left
 * to make is shown but not offered.
 *
 * With courses on, the lines sit under a quiet heading per course, as sent, and the one ticket of its order the board
 * picks (`showHeld`) says at its foot which courses are still held. With courses off it reads exactly as before.
 */
export function TicketCard({ ticket: t, now, warn, late, pending, onBump, recall = false, showHeld = false }: { ticket: KitchenTicket; now: number; warn: number; late: number; pending: boolean; onBump: () => void; recall?: boolean; showHeld?: boolean }) {
  const { clock } = useLocale();
  const seconds = Math.max(0, (now - new Date(t.fired_at).getTime()) / 1000);
  const cancelled = t.status === "cancelled";
  // Nothing left to make (every line voided): cleared like a cancelled ticket, not bumped as New (review 3, S8).
  const voided = !cancelled && toClear(t);
  const clear = cancelled || voided;
  const tone = clear || recall ? "neutral" : seconds >= late * 60 ? "late" : seconds >= warn * 60 ? "warn" : "neutral";
  const items = t.lines.reduce((n, l) => n + l.quantity - l.voided_quantity, 0);
  const title = ticketTitle(t);
  // Under the title only what the cook acts on: the order type (a table's title already says dine-in) and the time it
  // is wanted by, in ink. Who took the order and how stay off the kitchen's card; the printed ticket still carries them.
  const orderType = t.order_type === "dine_in" ? null : ORDER_TYPE_LABEL[t.order_type as keyof typeof ORDER_TYPE_LABEL];
  const readyBy = t.ready_by ? `Ready by ${clock(t.ready_by)}` : null;
  // A pill marks the exception: every ticket arrives new, and its age is in the timer.
  const bumpedAt = recall && t.bumped_at ? clock(t.bumped_at) : null;
  // In the Done list a ticket with nothing left to make is shown, not offered: recalling it would put nothing on the board.
  const inert = recall && clear;
  // The Done list shows the courses as sent, but never what is still held: that may no longer be true.
  const heldCourses = showHeld && !recall && t.held_courses?.length ? t.held_courses : null;
  const held = heldCourses ? heldText(heldCourses) : null;
  // A line's flags and an allergy note are inside the one button, so its name says them: "..., Laksa, allergy: Peanuts, Milk".
  const allergies = t.lines.flatMap((l) => {
    if (l.quantity - l.voided_quantity <= 0) return [];
    return [...(l.allergy_flags?.length ? [`${l.name}, allergy: ${allergenNames(l.allergy_flags).join(", ")}`] : []), ...(mentionsAllergy(l.notes) ? [`${l.name}, allergy: ${l.notes}`] : [])];
  });
  const state = recall ? (inert ? { label: cancelled ? "Cancelled" : "Voided", tone: "neutral" as const, icon: Ban } : null) : cancelled ? { label: "Cancelled", tone: "alert" as const, icon: Ban } : voided ? { label: "Voided", tone: "alert" as const, icon: Ban } : t.status === "recalled" ? { label: "Recalled", tone: "seated" as const, icon: RotateCcw } : t.status === "in_progress" ? { label: "In progress", tone: "sent" as const, icon: Flame } : null;
  return (
    <AriaButton
      data-ticket
      onPress={onBump}
      isDisabled={pending || inert}
      aria-label={`${inert ? "" : recall ? "Recall " : clear ? "Clear " : "Bump "}${title}, ${items} ${items === 1 ? "item" : "items"}${bumpedAt ? `, bumped ${bumpedAt}` : ""}${tone === "late" ? ", late" : ""}${t.changed && !recall ? ", changed" : ""}${cancelled ? ", cancelled" : voided ? ", voided" : ""}${held ? `, held ${held}` : ""}${allergies.map((a) => `, ${a}`).join("")}`}
      className={cx(
        "press pos-touch relative mb-4 flex w-full min-w-0 break-inside-avoid flex-col overflow-hidden rounded-panel border border-rule bg-surface text-left shadow-e1 outline-none",
        "transition-colors duration-[120ms] data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-status-seated",
        inert ? "cursor-default" : "data-[disabled]:opacity-45",
        t.status === "recalled" && "shadow-e2",
      )}
    >
      <span className="flex flex-col gap-1 px-4 pt-3.5 pb-2.5">
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className={cx("block font-heading text-[22px] leading-tight font-semibold break-words hyphens-auto min-[1600px]:text-[26px]", cancelled ? "text-ink-2 line-through" : "text-ink")}>
              {/* The order number never splits ("P-" / "0007"); a long name wraps between words, hyphenated only when one word is wider than the card. */}
              {t.order_type === "dine_in" && t.table_name ? (
                `Table ${t.table_name}`
              ) : (
                <>
                  {t.customer_name ? <>{t.customer_name} · </> : null}
                  <span className="whitespace-nowrap">{t.order_no}</span>
                </>
              )}
            </span>
          </span>
          {/* Late is the timer's red. */}
          <span className={cx("shrink-0 rounded-full px-2.5 py-1 font-heading text-[15px] leading-none font-semibold tabular min-[1600px]:text-[18px]", AGE_CHIP[tone])}>{bumpedAt ? `Bumped ${bumpedAt}` : formatElapsed(seconds)}</span>
        </span>
        {/* The time it is wanted by, in ink, and an add-on round as the printed ticket says it, on a row of their own across the card. */}
        {readyBy || t.round_no > 1 ? (
          <span className="flex items-center justify-between gap-3">
            {readyBy ? <span className="min-w-0 text-[16px] leading-tight font-semibold text-ink min-[1600px]:text-[19px]">{readyBy}</span> : <span />}
            {t.round_no > 1 ? <span className="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[14.5px] leading-none font-medium text-ink tabular min-[1600px]:text-[17px]">Round {t.round_no}</span> : null}
          </span>
        ) : null}
        {/* How to pack it, at a modifier's size in ink. */}
        {orderType ? <span className="block text-[16px] leading-tight font-medium text-ink min-[1600px]:text-[19px]">{orderType}</span> : null}
      </span>
      {/* Changed is news for the cook making it; on a ticket already done it is not. */}
      {t.changed && !clear && !recall ? (
        <span className="flex flex-wrap items-center gap-2 px-4 pb-2.5">
          <Pill tone="alert" icon={Pencil}>Changed</Pill>
        </span>
      ) : null}
      <span className="flex flex-1 flex-col gap-2 border-t border-rule px-4 py-3">
        {courseSections(t.lines).map((s, i) => (
          <Fragment key={s.course_no ?? "none"}>
            {/* A course's heading, at a modifier line's size in the secondary ink, so it reads from across the kitchen; the lines with no course have none. */}
            {s.course_no != null ? (
              <span data-course className={cx("block text-[14.5px] leading-[1.25] font-semibold tracking-[0.04em] text-ink-2 uppercase break-words min-[1600px]:text-[17px]", i > 0 && "pt-1.5")}>
                {s.name ?? `Course ${s.course_no}`}
              </span>
            ) : null}
            {s.lines.map((l) => (
              <TicketLine key={l.id} line={l} quiet={recall} />
            ))}
          </Fragment>
        ))}
      </span>
      {/* Every held course, wrapping between courses: each course stays with its count (and its separator) where it fits. */}
      {heldCourses ? (
        <span className="block border-t border-rule px-4 py-2.5 text-[14.5px] leading-[1.3] text-ink-2 break-words min-[1600px]:text-[17px]">
          {"Held: "}
          {heldCourses.map((h, i) => (
            <Fragment key={h.course_no}>
              {i > 0 ? " " : null}
              <span className="inline-block max-w-full">{`${h.name}\u00a0${h.quantity}${i < heldCourses.length - 1 ? "\u00a0·" : ""}`}</span>
            </Fragment>
          ))}
        </span>
      ) : null}
      <span className="flex items-center justify-between gap-2 border-t border-rule px-3 py-2.5">
        {state ? (
          <Pill tone={state.tone} icon={state.icon}>
            {state.label}
          </Pill>
        ) : null}
        {/* Recall is quiet: a stray tap in the Done list puts a finished ticket back on every screen. */}
        {inert ? null : (
          <span aria-hidden className={cx("ml-auto flex h-11 min-w-[104px] items-center justify-center rounded-full px-5 text-[15px] font-semibold", recall ? "bg-surface-2 text-ink" : "bg-primary text-on-primary")}>
            {recall ? "Recall" : clear ? "Clear" : "Bump"}
          </span>
        )}
      </span>
    </AriaButton>
  );
}

/** A line of the ticket. What was voided of it is the footer's Voided pill, quiet in the Done list as the footer's is. */
function TicketLine({ line: l, quiet }: { line: KitchenTicketLine; quiet: boolean }) {
  const left = l.quantity - l.voided_quantity;
  const struck = left <= 0;
  const allergy = !struck && mentionsAllergy(l.notes);
  return (
    <span className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 min-[1600px]:grid-cols-[2.25rem_minmax(0,1fr)]">
      <span className={cx("font-heading text-[18px] leading-[1.25] font-semibold tabular min-[1600px]:text-[22px]", struck ? "text-ink-2 line-through" : "text-ink")}>{struck ? l.quantity : left}</span>
      <span className="min-w-0">
        <span className={cx("flex flex-wrap items-baseline gap-x-2 text-[17px] leading-[1.25] font-medium min-[1600px]:text-[21px]", struck ? "text-ink-2" : "text-ink")}>
          <span className={cx("min-w-0 break-words hyphens-auto", struck && "line-through")}>{l.name}</span>
          {l.seat_no != null ? <span className="shrink-0 text-[16px] font-medium text-ink-2 tabular min-[1600px]:text-[19px]">S{l.seat_no}</span> : null}
        </span>
        {struck ? null : <AllergyPills codes={l.allergy_flags} tone="alert" size="lg" labelled className="my-1" />}
        {l.modifiers.map((m, i) => (
          <span key={i} className={cx("block text-[16px] leading-[1.3] break-words min-[1600px]:text-[19px]", struck ? "text-ink-2 line-through" : "text-ink")}>
            {m}
          </span>
        ))}
        {/* A note that speaks of an allergy reads as a flagged allergen does: "⚠ Allergy · no prawns". */}
        {l.notes && allergy ? (
          <AllergyNote note={l.notes} className="my-1" />
        ) : l.notes ? (
          <span className={cx("block text-[14.5px] leading-[1.3] break-words min-[1600px]:text-[17px]", struck ? "font-medium italic text-ink-2 line-through" : "font-medium italic text-status-sent")}>{l.notes}</span>
        ) : null}
        {struck || l.voided_quantity > 0 ? (
          <Pill size="sm" tone={quiet ? "neutral" : "alert"} icon={Ban} className="mt-1 min-[1600px]:h-7 min-[1600px]:px-2.5 min-[1600px]:text-[13px]">
            {struck ? "Voided" : `${l.voided_quantity} voided`}
          </Pill>
        ) : null}
      </span>
    </span>
  );
}
