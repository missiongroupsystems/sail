"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { canMergeInto, plural, sortAllergens } from "@sail/shared";
import { formatBpsText, useLocale } from "@sail/ui";
import { useCallback, useMemo } from "react";
import { ApiError, idempotencyKey, toApiError } from "@/lib/api";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import type { PosApi } from "../api/client";
import * as reg from "../api/register";
import { reportUnreachable } from "../events/stream";
import type { CheckPayment, CheckSnapshot, CompiledProduct, ManualRule, MutationResult, OrderSnapshot, OrderType, OverrideAction, OverrideSubject, PaymentIntent, PaymentResult, ReceiptChannel, RefundRequest, RefundResult, Role, SnapshotLine } from "../api/types";
import { acceptHoldLaterBody, courseRefusal, courseWriteStep, fireCourseBody, fireHoldLaterBody, joinsHeldCourse, SENT_LINE } from "../lib/courses";
import { needsSignedIn } from "../lib/format";
import { lockAfterOrder, noteOrderWorked } from "../lib/lock";
import { firableHeldIds } from "../lib/waiting-lines";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { applySnapshot, dropPendingLine, holdPendingLine, posKeys, refreshStock, releasePendingLine, withPendingLines } from "./queries";
import { useApi } from "./useApi";

/**
 * The Sends on the wire, shared by every screen that offers Send, by order and by what they send (`sendKey`): only an
 * identical second tap joins the first. A different Send (another course, the dock's) takes its own turn after it.
 */
const sending = new Map<string, Promise<OrderSnapshot | null>>();
const sendKey = (orderId: string, courseNo: number | null = null, holdLater = false) => `${orderId}|${courseNo ?? "all"}|${holdLater ? "hold-later" : "send"}`;
/** How many times a retry that meets "still being processed" asks again, a little later each time, before it says so. */
const PROCESSING_WAITS = 5;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * The last write this station queued on each order. Writes to one order go one after another, each with the version
 * the one before it left, so fast taps never race each other into a 409 (the register would refuse every add sent
 * with a version an earlier add had already moved on).
 */
const writes = new Map<string, Promise<unknown>>();

/**
 * The versions this station's own writes left on each order (the last few), taken only from the order a successful
 * write of this station returned, never from a read: a version conflict whose newer version is one of them was this
 * station's own write, not another station's.
 */
const ownVersions = new Map<string, number[]>();
const OWN_VERSIONS_KEPT = 20;
/** Keeps the version of the order a write of this station's own returned (`result.data`). */
export function noteOwnVersion(orderId: string, result: unknown) {
  const version = (result as { data?: { version?: unknown } } | null)?.data?.version;
  if (typeof version !== "number") return;
  const kept = [...(ownVersions.get(orderId) ?? []), version].slice(-OWN_VERSIONS_KEPT);
  ownVersions.set(orderId, kept);
}
/** The order has left this station's cache: its versions go with it. */
export function forgetOwnVersions(orderId: string) {
  ownVersions.delete(orderId);
}
/** The register refused a version, and the version it has now is one this station's own write left: that version, else null. */
function ownConflictVersion(orderId: string, e: unknown): number | null {
  if (!(e instanceof ApiError) || e.code !== "version_conflict") return null;
  const current = e.details?.current_version;
  return typeof current === "number" && (ownVersions.get(orderId) ?? []).includes(current) ? current : null;
}

/**
 * A write held back a moment on each order (a count of bills chosen on Even goes 250 ms after its tap, so a run of
 * taps sends only the last). Any other write this station makes to the order sends it first, so the writes go in the
 * order of the taps: none is lost and none is sent twice.
 */
const heldWrites = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => Promise<unknown> }>();
/**
 * A held write that has gone and not landed yet. The writes behind it wait for it, and are not sent when it failed
 * (it resolved to nothing): a Pre-bill or a payment never goes on bills other than the ones on screen.
 */
const landing = new Map<string, Promise<boolean>>();

/** Thrown in place of a write that waited behind a held write which failed; that failure was said already. */
export class HeldWriteFailed extends Error {
  constructor() {
    super("An earlier change to the order did not go through");
  }
}

function sendHeld(orderId: string, send: () => Promise<unknown>) {
  const landed = send().then(Boolean, () => false);
  landing.set(orderId, landed);
  void landed.then(() => {
    if (landing.get(orderId) === landed) landing.delete(orderId);
  });
}

/** Holds `send` back `ms`, in place of the write already held on the order. `send` resolves to nothing when it fails. */
export function holdWrite(orderId: string, ms: number, send: () => Promise<unknown>) {
  dropHeldWrite(orderId);
  const held = {
    send,
    timer: setTimeout(() => {
      if (heldWrites.get(orderId) !== held) return;
      heldWrites.delete(orderId);
      sendHeld(orderId, send);
    }, ms),
  };
  heldWrites.set(orderId, held);
}

/** Forgets the write held on the order: a later choice has taken its place. */
export function dropHeldWrite(orderId: string) {
  const held = heldWrites.get(orderId);
  if (!held) return;
  clearTimeout(held.timer);
  heldWrites.delete(orderId);
}

/** Sends the write held on the order now, so it takes its turn before whatever comes next. */
export function flushHeldWrite(orderId: string) {
  const held = heldWrites.get(orderId);
  if (!held) return;
  clearTimeout(held.timer);
  heldWrites.delete(orderId);
  sendHeld(orderId, held.send);
}

/** Sends the held write now and waits for it to land: true when it did, or when none was held. */
export function landHeldWrite(orderId: string): Promise<boolean> {
  flushHeldWrite(orderId);
  return landing.get(orderId) ?? Promise.resolve(true);
}

/**
 * Every write this station makes to an order goes through here: the write held on the order first, then the writes
 * already queued, then this one, which reads the order's version only when its turn comes. When the held write failed,
 * this one is not sent (`HeldWriteFailed`), unless it is itself a newer held write (`held`): that one takes its place
 * and goes on its own merits.
 */
export function inTurn<T>(orderId: string, write: () => Promise<T>, opts: { held?: boolean } = {}): Promise<T> {
  noteOrderWorked(orderId);
  flushHeldWrite(orderId);
  const held = opts.held ? undefined : landing.get(orderId);
  const previous = writes.get(orderId) ?? Promise.resolve();
  const result = previous.then(async () => {
    if (held && !(await held)) throw new HeldWriteFailed();
    return write();
  });
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  writes.set(orderId, settled);
  void settled.then(() => {
    if (writes.get(orderId) === settled) writes.delete(orderId);
  });
  return result;
}

/** Ready from a list of orders: in this station's turn on the order, with the newer of the list's version and the open order's, read then. */
export function markReadyInTurn(api: PosApi, qc: QueryClient, order: { id: string; version: number }): Promise<MutationResult> {
  return inTurn(order.id, async () => {
    const res = await reg.markReady(api, order.id, { expectedVersion: Math.max(order.version, qc.getQueryData<OrderSnapshot>(posKeys.order(order.id))?.version ?? 0) });
    noteOwnVersion(order.id, res);
    return res;
  });
}

const RANK: Record<Role, number> = { server: 10, cashier: 20, manager: 30, finance: 40, admin: 50 };
const MIN_ROLE: Record<OverrideAction, Role> = { "lines.void_fired": "manager", "lines.add_open_price": "manager", "adjustments.apply_manual": "server", "adjustments.remove": "server", "payments.record": "cashier", "refunds.create": "manager", "orders.reopen": "manager", "payments.void": "manager", "layouts.edit": "manager" };

/** Adds to an order that wait for the add before them and then go to the register in one request. */
type AddBatchResult = { snap: OrderSnapshot | null; refused: Map<string, unknown>; merged: Record<string, string> };
type AddBatch = { bodies: reg.LineInput[]; names: string[]; key: string; open: boolean; maybeLanded: boolean; reported: Set<string>; done: Promise<AddBatchResult> };
/** How many items the adds carry: a tap is a line on the wire, even when the register puts it on a line already there. */
const itemsOf = (bodies: reg.LineInput[]) => bodies.reduce((n, l) => n + l.quantity, 0);
/** The batch of each order still taking taps: it closes when its request goes. */
const addBatches = new Map<string, AddBatch>();

export function roleAtLeast(role: Role | null | undefined, min: Role): boolean {
  return role ? RANK[role] >= RANK[min] : false;
}

/** The call never reached the register (no network, or no reply in time), as opposed to the register saying no. */
const unreachable = (e: unknown) => e instanceof ApiError && e.status === 0 && e.code === "unavailable";

/** Resolves once the station hears from the register again. */
function whenOnline(): Promise<void> {
  return new Promise((resolve) => {
    if (useConnectionStore.getState().status === "online") return resolve();
    const stop = useConnectionStore.subscribe((s) => {
      if (s.status !== "online") return;
      stop();
      resolve();
    });
  });
}

export type AddLineInput = {
  product: CompiledProduct;
  quantity: number;
  modifiers?: { group_id: string; product_id: string; name: string; price: number; quantity?: number }[];
  notes?: string | null;
  /** A guest's allergies (allergen codes), for the kitchen. */
  allergyFlags?: string[];
  seat?: number | null;
  hold?: boolean;
  openPrice?: number | null;
  orderType: OrderType;
};

/**
 * Every change to one order, with the register's rules applied on the client
 * side of the contract: optimistic lines that never show a guessed amount,
 * `expected_version` on edits with a quiet retry for new lines, Undo for T1
 * actions, and the manager approval sheet for T3 actions.
 */
export function useOrderActions(orderId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const role = useSessionStore((s) => s.staff?.role ?? null);
  const mayReadInvoice = roleAtLeast(role, OP_MIN_ROLE["documents.invoice_pdf"] ?? "server");
  const { money } = useLocale();
  const { notify, showUndo, beginMutation, endMutation, requestOverride } = useUiStore.getState();

  const key = useMemo(() => posKeys.order(orderId), [orderId]);
  const snapshot = useCallback(() => qc.getQueryData<OrderSnapshot>(key), [qc, key]);

  /**
   * One write, sent with the version it is given; refused because this station's own earlier write moved the order
   * on, it goes once more, still in its turn, with the version the conflict named, the one that write left. Never with
   * a version read again: another station's change made since then conflicts again and says so. A conflict with
   * another station's change is thrown as it came.
   */
  const sendOwn = useCallback(
    async <T,>(exec: (expectedVersion: number | null) => Promise<T>, version: () => number | null): Promise<T> => {
      let res: T;
      try {
        res = await exec(version());
      } catch (e) {
        const proved = ownConflictVersion(orderId, e);
        if (proved === null) throw e;
        // The screen catches up with this station's own write; the retry does not wait for that read.
        void qc.invalidateQueries({ queryKey: key });
        res = await exec(proved);
      }
      noteOwnVersion(orderId, res);
      return res;
    },
    [key, orderId, qc],
  );

  /** A write outside `run` (pre-bill, payments, refunds), in this station's turn on the order, with the version read then. */
  const inOrderTurn = useCallback(<T,>(exec: (expectedVersion: number | null) => Promise<T>): Promise<T> => inTurn(orderId, () => sendOwn(exec, () => snapshot()?.version ?? null)), [orderId, sendOwn, snapshot]);

  const fail = useCallback(
    (e: unknown) => {
      const err = toApiError(e);
      // A write that waited behind a change that failed: that failure has been said.
      if (e instanceof HeldWriteFailed) return;
      if (unreachable(e)) reportUnreachable();
      notify({ text: err.message, remedy: err.remedy ?? null, tone: "alert", orderId }, 8000);
    },
    [notify, orderId],
  );

  /**
   * Run a register mutation with `expected_version`, keep the snapshot it
   * returns, and handle a version conflict: refetch, then either retry once
   * without a version (safe for adding lines) or tell the user in one line.
   * It waits for this station's earlier writes to the order (see `inTurn`), and
   * reads the version only then; a conflict with this station's own write is
   * read again and retried once (`sendOwn`), so the message is for another station's.
   */
  const run = useCallback(
    async (exec: (expectedVersion: number | null) => Promise<MutationResult>, opts: { versioned?: boolean; onConflict?: "retry-unversioned" | "refetch" | "rethrow"; onRetried?: () => void; held?: boolean } = {}): Promise<OrderSnapshot | null> => {
      beginMutation(orderId);
      try {
        return await inTurn(orderId, async () => {
          try {
            const res = await sendOwn(exec, () => (opts.versioned === false ? null : (snapshot()?.version ?? null)));
            applySnapshot(qc, res.data);
            for (const w of res.warnings) notify({ text: w, tone: "info", orderId }, 6000);
            return res.data;
          } catch (e) {
            if (e instanceof ApiError && e.code === "version_conflict") {
              await qc.invalidateQueries({ queryKey: key });
              if (opts.onConflict === "rethrow") throw e;
              if (opts.onConflict === "retry-unversioned") {
                const res = await exec(null);
                noteOwnVersion(orderId, res);
                applySnapshot(qc, res.data);
                opts.onRetried?.();
                return res.data;
              }
              notify({ text: "The order changed on another station", remedy: "Check the order and try again.", tone: "info", orderId }, 6000);
              return null;
            }
            throw e;
          }
        }, { held: opts.held });
      } finally {
        endMutation(orderId);
      }
    },
    [beginMutation, endMutation, key, notify, orderId, qc, sendOwn, snapshot],
  );

  /**
   * Manager approval: if the role is below the action's minimum,
   * ask first; if the register still says permission_denied with
   * override_allowed, ask then. Returns null when the approval was declined.
   */
  const withApproval = useCallback(
    async <T,>(subject: OverrideSubject, title: string, quote: string | null, exec: (overrideId: string | null) => Promise<T>, minRole: Role = MIN_ROLE[subject.action]): Promise<T | null> => {
      const ask = async (needed: Role = minRole) => {
        const grant = await requestOverride({ subject, title, quote, minRole: needed });
        return grant;
      };
      if (!roleAtLeast(role, minRole)) {
        const grant = await ask();
        if (!grant) return null;
        return exec(grant.override_id);
      }
      try {
        return await exec(null);
      } catch (e) {
        if (e instanceof ApiError && e.code === "permission_denied" && e.details?.override_allowed) {
          // The register names the role it needs; the prompt asks for that one.
          const required = e.details.required_role;
          const grant = await ask(typeof required === "string" && ["server", "cashier", "manager", "finance", "admin"].includes(required) ? (required as Role) : minRole);
          if (!grant) return null;
          return exec(grant.override_id);
        }
        throw e;
      }
    },
    [requestOverride, role],
  );

  const addLine = useCallback(
    async (input: AddLineInput) => {
      const lineId = idempotencyKey();
      const idem = idempotencyKey();
      const now = new Date().toISOString();
      const courseNo = input.product.default_course_no !== undefined && input.orderType === "dine_in" ? input.product.default_course_no : undefined;
      // A line that joins a held course is held by the register: it shows held from the tap (`joinsHeldCourse`).
      const held = input.hold === true || (input.hold === undefined && joinsHeldCourse(snapshot(), courseNo));
      const optimistic: SnapshotLine = {
        id: lineId,
        product_id: input.product.id,
        name: input.product.name,
        kitchen_name: input.product.kitchen_name,
        sku: input.product.sku,
        quantity: input.quantity,
        unit_price: 0,
        open_price: input.openPrice ?? null,
        modifiers: (input.modifiers ?? []).map((m) => ({ modifier_id: `${m.group_id}:${m.product_id}`, product_id: m.product_id, name: m.name, quantity: m.quantity ?? 1, price: m.price, group_id: m.group_id })),
        notes: input.notes ?? null,
        allergy_flags: sortAllergens(input.allergyFlags ?? []),
        seat_no: input.seat ?? null,
        // Where the register will put it (the product's course, else its section's): only for where the line shows while
        // its add is on the wire. The request leaves the course out, so the register applies its own default.
        ...(courseNo !== undefined ? { course_no: courseNo } : {}),
        source: "pos",
        round_id: null,
        status: held ? "held" : "pending",
        fire_round: null,
        fired_at: null,
        voided_at: null,
        void_reason: null,
        amounts: { base: 0, discount: 0, net: 0, fee: 0, tax: 0, total: 0 },
        taxes: [],
        tax_class_id: input.product.tax_class_id,
        tags: input.product.tags,
        category_id: input.product.category_id,
        sort: Number.MAX_SAFE_INTEGER,
        added_by: useSessionStore.getState().staff?.name ?? null,
        added_by_id: useSessionStore.getState().staff?.id ?? null,
        created_at: now,
        optimistic: true,
      };
      // The same item as an unsent line on the order raises that line, as the register will (`merge`), by the register's
      // own rules (`canMergeInto`). Its price is the register's to judge: a line of another price comes back as its own.
      const s0 = snapshot();
      const same = s0 && input.openPrice == null ? s0.lines.find((l) => canMergeInto(l, { ...optimistic, unit_price: undefined }, { frozen: s0.pricing_status === "frozen", bills: s0.checks?.length ?? 0, named: new Set((s0.manual_applications ?? []).flatMap((a) => a.line_ids ?? [])) })) : undefined;
      holdPendingLine(orderId, optimistic, same?.id ?? null);
      qc.setQueryData<OrderSnapshot>(key, (s) => (s ? withPendingLines(s) : s));
      const body: reg.LineInput = {
        line_id: lineId,
        product_id: input.product.id,
        quantity: input.quantity,
        modifiers: input.modifiers?.map((m) => ({ group_id: m.group_id, product_id: m.product_id, quantity: m.quantity ?? 1 })),
        notes: input.notes ?? null,
        // Left out when none, so an unflagged add is the request it always was.
        ...(input.allergyFlags?.length ? { allergy_flags: sortAllergens(input.allergyFlags) } : {}),
        seat_no: input.seat ?? null,
        // Left out unless asked for: the register then holds a line that joins a held course.
        ...(input.hold !== undefined ? { hold: input.hold } : {}),
        open_price: input.openPrice ?? null,
      };
      const label = `Added ${input.product.name}${input.quantity > 1 ? ` ×${input.quantity}` : ""}`;
      // Taps that come while an add is on its way wait for it and then go to the register together, in one request
      // (round 8, 4: thirty taps took thirty round trips one after another). The batch still takes its turn after the
      // request before it, with the version that one returned, so a burst never conflicts with itself (C-6); a conflict
      // is another station's.
      let batch: AddBatch | null = null;
      // The line this tap's items are on: its own, or the line the register raised with them.
      let joined = lineId;
      try {
        // A request that may have reached the register (its reply never came) is sent again exactly as it was, with the
        // same lines and key: the register then replays its answer instead of refusing the key for a different request.
        // Its version is kept here, because the order's version on screen moves on when the station hears the add landed.
        const send = (b: AddBatch, overrideId: string | null) => {
          let sent: number | null = null;
          // The line each tap joined, when the register raised a line already on the order instead of adding one.
          const merged: Record<string, string> = {};
          // The register has answered for these taps: their lines leave the pending list before its order goes on screen,
          // so a raise is never counted twice.
          const landed = (bodies: reg.LineInput[], res: reg.AddLinesResult) => {
            Object.assign(merged, res.merged);
            for (const one of bodies) releasePendingLine(orderId, one.line_id);
            return res;
          };
          // A version conflict means another station changed the order meanwhile; adding is safe to replay.
          const exec = () =>
            run(
              (expected) => {
                // Its turn has come: the lines that waited for it are the batch, and later taps start the next one.
                b.open = false;
                // A version conflict proves the request did not land, so its unversioned retry (expected null) goes as it is.
                sent = b.maybeLanded && expected !== null ? sent : expected;
                return reg.addLines(api, orderId, b.bodies, { key: b.key, expectedVersion: sent, overrideId, merge: true }).then((res) => landed(b.bodies, res));
              },
              {
                onConflict: "retry-unversioned",
                // An add replayed after a lost reply keeps the version it was first sent with, so its 409 may be this
                // station's own earlier add landing on reconnect: no news to anyone then.
                onRetried: () => {
                  if (!b.maybeLanded) notify({ text: `The order changed on another station. Your ${itemsOf(b.bodies) === 1 ? "1 new item was" : `${itemsOf(b.bodies)} new items were`} kept`, tone: "info", orderId }, 4000);
                },
              },
            );
          // An add that never reached the register keeps its lines on screen and is sent again, with the same line ids
          // and key (so it lands once), as soon as the station is back online.
          // The register takes a request's lines all or none: when it refuses a batch (one line sold out, over its day's
          // cap), each line goes again on its own, so only the line it refuses is lost. A batch whose reply may have been
          // lost is never split: it may have landed.
          const split = async (e: unknown): Promise<AddBatchResult> => {
            if (b.bodies.length < 2 || b.maybeLanded || !(e instanceof ApiError) || e.status < 400 || e.status >= 500 || e.code === "version_conflict") throw e;
            const refused = new Map<string, unknown>();
            let snap: OrderSnapshot | null = null;
            for (const one of b.bodies) {
              try {
                snap = (await run((expected) => reg.addLines(api, orderId, [one], { expectedVersion: expected, overrideId, merge: true }).then((res) => landed([one], res)), { onConflict: "retry-unversioned" })) ?? snap;
              } catch (err) {
                refused.set(one.line_id, err);
              }
            }
            return { snap, refused, merged };
          };
          return (async (): Promise<AddBatchResult> => {
            for (;;) {
              try {
                return { snap: await exec(), refused: new Map(), merged };
              } catch (e) {
                if (!unreachable(e)) return split(e);
                b.maybeLanded = true;
                reportUnreachable();
                notify({ text: b.bodies.length === 1 ? `Offline · ${b.names[0]} is kept` : `Offline · ${plural(itemsOf(b.bodies), "new item")} are kept`, remedy: "It sends when you are back online.", tone: "info", orderId }, 8000);
                await whenOnline();
              }
            }
          })();
        };
        const queued = (overrideId: string | null): Promise<OrderSnapshot | null> => {
          // An open price goes on its own (it may need an approval the other lines do not).
          const batchable = overrideId == null && body.open_price == null;
          const open = batchable ? addBatches.get(orderId) : undefined;
          // Each tap learns its own line's fate.
          const mine = (r: AddBatchResult) => {
            if (r.refused.has(lineId)) throw r.refused.get(lineId);
            joined = r.merged[lineId] ?? lineId;
            return r.snap;
          };
          if (open?.open) {
            open.bodies.push(body);
            open.names.push(input.product.name);
            batch = open;
            return open.done.then(mine);
          }
          const b: AddBatch = { bodies: [body], names: [input.product.name], key: idem, open: batchable, maybeLanded: false, reported: new Set(), done: Promise.resolve({ snap: null, refused: new Map(), merged: {} }) };
          batch = b;
          if (b.open) addBatches.set(orderId, b);
          b.done = send(b, overrideId).finally(() => {
            if (addBatches.get(orderId) === b) addBatches.delete(orderId);
          });
          return b.done.then(mine);
        };
        const snap = input.openPrice != null ? await withApproval({ action: "lines.add_open_price", target_kind: "order", target_id: orderId, args: { lines: [{ line_id: lineId, product_id: input.product.id, quantity: input.quantity, open_price: input.openPrice }] } }, `Add ${input.product.name} at ${money(input.openPrice)}`, "Open price · needs a Manager", queued) : await queued(null);
        if (!snap) {
          dropPendingLine(qc, orderId, lineId);
          return null;
        }
        // Undo takes off what this tap added: the line goes when nothing else is on it. The line (its own or one it
        // joined) is undone only while it is still unsent with at least the tap on it: a replayed answer may name a line
        // since sent, voided or lowered, and Undo must not take items off it that are not this tap's.
        const undone = joined;
        const target = snap.lines.find((l) => l.id === undone);
        if (!(target && (target.status === "pending" || target.status === "held") && target.quantity >= input.quantity)) return snap;
        showUndo(label, async () => {
          try {
            await run((expected) => reg.voidLine(api, orderId, undone, { reason_text: "Undo", quantity: input.quantity }, { expectedVersion: expected }));
          } catch (e) {
            fail(e);
          }
        }, { screen: true });
        return snap;
      } catch (e) {
        dropPendingLine(qc, orderId, lineId);
        // A refusal is said once per batch, not once per tap it turned down.
        const b = batch as AddBatch | null;
        const said = toApiError(e).message;
        if (!b?.reported.has(said)) fail(e);
        b?.reported.add(said);
        return null;
      } finally {
        releasePendingLine(orderId, lineId);
      }
    },
    [api, fail, key, money, notify, orderId, qc, run, showUndo, snapshot, withApproval],
  );

  /**
   * A line change refused: a line another device sent meanwhile (409 `line_sent`) is said in the POS's words and the
   * order is read again; anything else in the register's words. Only a change that moved the line's course (`course`)
   * says a sent item keeps its course, as a course write says it; any other change says what a sent line's sheet says.
   * An Undo refused so is dropped: the line it would put back is with the kitchen.
   */
  const failLine = useCallback(
    (e: unknown, opts: { undo?: boolean; course?: boolean } = {}) => {
      const r = courseRefusal(e);
      if (r.kind !== "line_sent") return fail(e);
      if (opts.undo) useUiStore.getState().clearUndo();
      void qc.invalidateQueries({ queryKey: key });
      notify({ text: r.text, remedy: opts.course ? r.remedy : SENT_LINE, tone: "info", orderId }, 8000);
    },
    [fail, key, notify, orderId, qc],
  );

  const patchLine = useCallback(
    async (lineId: string, patch: reg.LinePatch, undoLabel?: string | null) => {
      try {
        const before = snapshot()?.lines.find((l) => l.id === lineId);
        const snap = await run((expected) => reg.updateLine(api, orderId, lineId, patch, { expectedVersion: expected }));
        if (snap && undoLabel && before) {
          const revert: reg.LinePatch = {};
          // A move into a held course holds the line too (the register's rule): Undo puts its status back with it.
          const after = snap.lines.find((l) => l.id === lineId);
          if (patch.hold !== undefined || (after && after.status !== before.status)) revert.hold = before.status === "held";
          if (patch.quantity !== undefined) revert.quantity = before.quantity;
          if (patch.seat_no !== undefined) revert.seat_no = before.seat_no;
          if (patch.notes !== undefined) revert.notes = before.notes;
          if (patch.allergy_flags !== undefined) revert.allergy_flags = sortAllergens(before.allergy_flags ?? []);
          if (patch.course_no !== undefined) revert.course_no = before.course_no ?? null;
          showUndo(undoLabel, async () => {
            try {
              await run((expected) => reg.updateLine(api, orderId, lineId, revert, { expectedVersion: expected }));
            } catch (e) {
              failLine(e, { undo: true, course: revert.course_no !== undefined });
            }
          }, { screen: true });
        }
        return snap;
      } catch (e) {
        failLine(e, { course: patch.course_no !== undefined });
        return null;
      }
    },
    [api, failLine, orderId, run, showUndo, snapshot],
  );

  /** Remove (before sending, no reason needed) or Void (after sending, with a reason and manager approval). */
  const removeLine = useCallback(
    async (line: SnapshotLine, reason?: { id?: string; text: string }, quantity?: number) => {
      const body = { reason_id: reason?.id, reason_text: reason && !reason.id ? reason.text : undefined, quantity };
      try {
        if (line.status === "fired") {
          const qty = quantity ?? line.quantity;
          return await withApproval(
            { action: "lines.void_fired", target_kind: "order_line", target_id: line.id, args: { quantity: qty } },
            `Void ${line.name} ×${qty}`,
            // A part of the line names its count, not the whole line's price: the register has not priced the part yet.
            `${qty < line.quantity ? `${qty} of ${line.quantity} · already sent` : `already sent · ${money(line.amounts.base)}`}${line.kitchen_name ? " · prints a void ticket" : ""}`,
            (overrideId) => run((expected) => reg.voidLine(api, orderId, line.id, body, { expectedVersion: expected, overrideId })),
          );
        }
        return await run((expected) => reg.voidLine(api, orderId, line.id, body, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, money, orderId, run, withApproval],
  );

  // A second tap while the first Send is on the wire joins it: sent again with the old version, it came back 409 and
  // said the order had changed on another station.
  const send = useCallback(() => {
    const k = sendKey(orderId);
    const inFlight = sending.get(k);
    if (inFlight) return inFlight;
    const request = (async () => {
      try {
        const res = await run((expected) => reg.fireOrder(api, orderId, {}, { expectedVersion: expected }));
        // Once the lines are with the kitchen, taking one back is a void with a reason, from the line: an Undo left on screen
        // voided a sent line as "Undo", with no reason asked, for a Manager (final visual review 2).
        if (res) useUiStore.getState().clearUndo();
        if (res) notify({ text: "Sent to the kitchen", tone: "success", orderId }, 3000);
        // The order as the station has it now: a line added while the Send was on the wire keeps the station open.
        if (res) lockAfterOrder(api, "sent", snapshot() ?? res);
        return res;
      } catch (e) {
        fail(e);
        return null;
      } finally {
        sending.delete(k);
      }
    })();
    sending.set(k, request);
    return request;
  }, [api, fail, notify, orderId, run, snapshot]);

  const holdAllNew = useCallback(async () => {
    const s = snapshot();
    if (!s) return null;
    const ids = s.lines.filter((l) => l.status === "pending" && !l.optimistic).map((l) => l.id);
    if (!ids.length) return null;
    try {
      let last: OrderSnapshot | null = null;
      for (const id of ids) last = await run((expected) => reg.updateLine(api, orderId, id, { hold: true }, { expectedVersion: expected }));
      if (last) {
        showUndo(`Held ${ids.length} ${ids.length === 1 ? "line" : "lines"}`, async () => {
          try {
            for (const id of ids) await run((expected) => reg.updateLine(api, orderId, id, { hold: false }, { expectedVersion: expected }));
          } catch (e) {
            fail(e);
          }
        }, { screen: true });
      }
      return last;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, fail, orderId, run, showUndo, snapshot]);

  /**
   * Fire held lines: send them to the kitchen now, in one request (`orders.fire` with `line_ids`). With `waiting` (a
   * waiting QR round's lines, which stay held for Accept), Fire all: every held line of the order's own; with `ids`, a
   * group's Fire all: those lines, as shown under it; with a line id, that line alone (`name` for the notice). A second
   * tap while the first is on the wire joins it: sent again, it named lines already sent and came back "Nothing to send".
   */
  const fireHeld = useCallback((waiting: ReadonlySet<string>, only?: { id: string; name: string } | { ids: readonly string[] }) => {
    const s = snapshot();
    if (!s) return Promise.resolve(null);
    const ids = only ? ("ids" in only ? [...only.ids] : [only.id]) : firableHeldIds(s.lines, waiting);
    if (!ids.length) return Promise.resolve(null);
    const k = `${orderId}|held|${[...ids].sort().join(",")}`;
    const inFlight = sending.get(k);
    if (inFlight) return inFlight;
    const request = (async () => {
      try {
        const res = await run((expected) => reg.fireOrder(api, orderId, { line_ids: ids }, { expectedVersion: expected }));
        if (res) useUiStore.getState().clearUndo();
        if (res) notify({ text: only && "name" in only ? `${only.name} sent to the kitchen` : "Sent to the kitchen", tone: "success", orderId }, 3000);
        return res;
      } catch (e) {
        fail(e);
        return null;
      } finally {
        sending.delete(k);
      }
    })();
    sending.set(k, request);
    return request;
  }, [api, fail, notify, orderId, run, snapshot]);

  /**
   * A course write: a send by course or a course hold. It takes its turn with the order's other writes. A
   * request whose reply never came is sent again exactly as it was (same key, same version) once the station is back
   * online, so it lands once; "still being processed" on that retry is waited out, not shown. A send that names its
   * course is safe without a version, as adds are: a version conflict sends it again with none, under a new key (the
   * first one is spent on the refusal). The register's course refusals are said in words (`courseWriteStep`).
   */
  const courseWrite = useCallback(
    async (exec: (expectedVersion: number | null, key: string) => Promise<MutationResult>, what: string, opts: { namedSend?: boolean } = {}): Promise<OrderSnapshot | null> => {
      let idem = idempotencyKey();
      let retry = false;
      let unversioned = false;
      let waits = 0;
      // The version the request first went with: a replay of it keeps it, so it is the identical request.
      let sent: { version: number | null } | null = null;
      for (;;) {
        // The turn's first call sends the request as it first went; a second is the retry with the version a conflict
        // proved this station's own (`sendOwn`), and from then on that is the request.
        let calls = 0;
        try {
          return await run(
            (expected) => {
              if (calls++ > 0 && expected !== null) sent = { version: expected };
              sent ??= { version: unversioned ? null : expected };
              return exec(sent.version, idem);
            },
            { onConflict: "rethrow" },
          );
        } catch (e) {
          const step = courseWriteStep(e, { retry, namedSend: Boolean(opts.namedSend), unversioned });
          if (step.do === "replay") {
            retry = true;
            reportUnreachable();
            notify({ text: `Offline · ${what} is kept`, remedy: "It sends when you are back online.", tone: "info", orderId }, 8000);
            await whenOnline();
            continue;
          }
          if (step.do === "wait" && waits < PROCESSING_WAITS) {
            waits += 1;
            await pause(250 * waits);
            continue;
          }
          if (step.do === "unversioned") {
            unversioned = true;
            idem = idempotencyKey();
            sent = { version: null };
            continue;
          }
          if (step.do === "conflict") {
            notify({ text: "The order changed on another station", remedy: "Check the order and try again.", tone: "info", orderId }, 6000);
            return null;
          }
          if (step.do === "fail" || step.do === "wait") {
            fail(e);
            return null;
          }
          await qc.invalidateQueries({ queryKey: key });
          if (step.do === "done") {
            if (step.say) notify({ text: step.say, tone: "info", orderId }, 4000);
            return null;
          }
          if (step.read.includes("menu")) void qc.invalidateQueries({ queryKey: ["pos", "menu"] });
          if (step.read.includes("rounds")) void qc.invalidateQueries({ queryKey: ["pos", "rounds"] });
          notify({ text: step.text, remedy: step.remedy, tone: "info", orderId }, 8000);
          return null;
        }
      }
    },
    [fail, key, notify, orderId, qc, run],
  );

  /**
   * Send one course (`holdLater`: and hold every later one). An identical second tap, from the header or anywhere,
   * joins the first; any other Send queues behind it in the order's turn and goes too.
   */
  const sendCourse = useCallback(
    (courseNo: number, name: string, opts: { holdLater?: boolean } = {}) => {
      const k = sendKey(orderId, courseNo, Boolean(opts.holdLater));
      const inFlight = sending.get(k);
      if (inFlight) return inFlight;
      const request = (async () => {
        try {
          const res = await courseWrite((expected, idem) => reg.fireOrder(api, orderId, opts.holdLater ? fireHoldLaterBody(courseNo) : fireCourseBody(courseNo), { key: idem, expectedVersion: expected }), `Send ${name}`, { namedSend: true });
          if (res) useUiStore.getState().clearUndo();
          if (res) notify({ text: `${name} sent to the kitchen`, tone: "success", orderId }, 3000);
          return res;
        } finally {
          sending.delete(k);
        }
      })();
      sending.set(k, request);
      return request;
    },
    [api, courseWrite, notify, orderId],
  );

  const holdCourse = useCallback((courseNo: number, name: string) => courseWrite((expected, k) => reg.holdCourse(api, orderId, courseNo, { key: k, expectedVersion: expected }), `Hold ${name}`), [api, courseWrite, orderId]);

  const changeType = useCallback(
    async (input: reg.ChangeTypeInput) => {
      try {
        return await run((expected) => reg.changeOrderType(api, orderId, input, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const moveTable = useCallback(
    async (tableId: string) => {
      try {
        return await run((expected) => reg.moveTable(api, orderId, tableId, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const attachCustomer = useCallback(
    async (customerId: string) => {
      try {
        return await run((expected) => reg.attachCustomer(api, orderId, customerId, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const detachCustomer = useCallback(async () => {
    try {
      return await run((expected) => reg.detachCustomer(api, orderId, { expectedVersion: expected }));
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, fail, orderId, run]);

  const updateDetails = useCallback(
    async (patch: reg.DetailsPatch) => {
      try {
        return await run((expected) => reg.updateOrderDetails(api, orderId, patch, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const cancel = useCallback(
    async (reason: string) => {
      try {
        return await run((expected) => reg.cancelOrder(api, orderId, reason, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const markReady = useCallback(async () => {
    try {
      return await run((expected) => reg.markReady(api, orderId, { expectedVersion: expected }));
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, fail, orderId, run]);

  /** A rule no override can stand in for, above this role: say so now, rather than ask for a PIN the register then refuses. */
  const signedInOnly = useCallback(
    (rule: Pick<ManualRule, "name" | "min_role" | "override_allowed">, verb: "apply" | "remove") => {
      if (roleAtLeast(role, rule.min_role) || rule.override_allowed) return false;
      notify({ text: `${rule.name} ${needsSignedIn(rule.min_role).replace(/^Needs/, "needs")}`, remedy: `Switch user to ${verb} it.`, tone: "alert", orderId }, 8000);
      return true;
    },
    [notify, orderId, role],
  );

  /** Apply a manual rule. The rule's own minimum role decides whether to ask a manager first. */
  const applyDiscount = useCallback(
    async (rule: ManualRule, enteredValue: number | null, reason: string | null, lineIds: string[] | null) => {
      const applicationId = idempotencyKey();
      const input: reg.AdjustmentInput = { application_id: applicationId, rule_key: rule.rule_key, entered_value: enteredValue, reason, line_ids: lineIds };
      const valueText = rule.value.type === "open" && enteredValue != null ? (rule.calc === "percent" ? formatBpsText(enteredValue) : money(enteredValue)) : null;
      try {
        if (signedInOnly(rule, "apply")) return null;
        // Above this role, the approver is shown what it does in money first: the register's dry run of it, never a
        // figure worked out here (final review B-P15). Without one the sheet still names the action.
        let effect: string | null = null;
        if (!roleAtLeast(role, rule.min_role)) {
          try {
            const dry = await reg.applyAdjustment(api, orderId, input, { dryRun: true });
            const adj = dry.data.adjustments.find((a) => a.manual_application_id === applicationId);
            if (adj) effect = `${adj.total === 0 ? "No change" : `${rule.kind === "fee" ? "Fee" : "Discount"} ${money(adj.total, { signed: true })}`} · New total ${money(dry.data.totals.total)}`;
          } catch {
            effect = null;
          }
        }
        return await withApproval(
          { action: "adjustments.apply_manual", target_kind: "order", target_id: orderId, args: { rule_key: rule.rule_key, entered_value: enteredValue, line_ids: lineIds } },
          `Apply ${rule.name}${valueText ? ` · ${valueText}` : ""}`,
          [effect, reason ? `Reason: ${reason}` : null].filter(Boolean).join(" · ") || null,
          (overrideId) => run((expected) => reg.applyAdjustment(api, orderId, input, { expectedVersion: expected, overrideId })),
          rule.min_role,
        );
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, money, orderId, role, run, signedInOnly, withApproval],
  );

  /** Remove a manual rule: the same role rule as applying it. */
  const removeDiscount = useCallback(
    async (applicationId: string, rule: Pick<ManualRule, "name" | "min_role" | "override_allowed">) => {
      try {
        if (signedInOnly(rule, "remove")) return null;
        return await withApproval(
          { action: "adjustments.remove", target_kind: "order", target_id: orderId, args: { application_id: applicationId } },
          `Remove ${rule.name}`,
          null,
          (overrideId) => run((expected) => reg.removeAdjustment(api, orderId, applicationId, { expectedVersion: expected, overrideId })),
          rule.min_role,
        );
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run, signedInOnly, withApproval],
  );

  /* ---- Bills: the register recomputes every split; the response is the only source of amounts. ---- */

  /** `held`: the count of bills held back on the Bill screen, which an earlier held count that failed does not stop. */
  const splitEven = useCallback(
    async (n: number, opts: { held?: boolean } = {}) => {
      try {
        return await run((expected) => reg.splitEven(api, orderId, n, { expectedVersion: expected }), { held: opts.held });
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const splitBySeat = useCallback(
    async (shared: "even" | "manual") => {
      try {
        return await run((expected) => reg.splitBySeat(api, orderId, shared, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const allocate = useCallback(
    async (moves: reg.AllocationMove[], addChecks?: number) => {
      try {
        return await run((expected) => reg.allocateLines(api, orderId, moves, addChecks, { expectedVersion: expected }));
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run],
  );

  const unsplit = useCallback(async () => {
    try {
      return await run((expected) => reg.unsplit(api, orderId, { expectedVersion: expected }));
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, fail, orderId, run]);

  /** Pre-bill for one bill, or every unpaid bill when `checkId` is omitted; marks the table "bill requested". */
  const prebill = useCallback(
    async (checkId?: string | null) => {
      try {
        const res = await inOrderTurn((expected) => reg.printPrebill(api, orderId, checkId, { expectedVersion: expected }));
        applySnapshot(qc, res.data);
        const n = res.jobs?.length ?? 0;
        // With no receipt printer the table is still marked as asking for the bill, but nothing prints: said as a failure.
        notify(n ? { text: `Printing ${n === 1 ? "the bill" : `${n} bills`}`, tone: "success", orderId } : { text: "No receipt printer. Table marked as asking for the bill.", tone: "alert", orderId }, n ? 4000 : 8000);
        for (const w of res.warnings) notify({ text: w, tone: "info", orderId }, 6000);
        return res.data;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, inOrderTurn, notify, orderId, qc],
  );

  /* ---- Payments ---- */

  /** The bill's balance moved since it was loaded (payments.record replies 400 `validation` with `details.balance`): refresh so the prefilled amount follows the register. */
  const refreshIfBalanceChanged = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.code === "validation" && e.details && typeof e.details.balance === "number") void qc.invalidateQueries({ queryKey: key });
    },
    [key, qc],
  );

  /** A dry run: the register's rounding and change for this tender and amount; nothing is recorded. */
  const previewPayment = useCallback(
    async (checkId: string, input: Omit<reg.PaymentInput, "payment_id" | "dry_run">): Promise<PaymentResult | null> => {
      try {
        return await reg.recordPayment(api, checkId, { ...input, payment_id: idempotencyKey(), dry_run: true });
      } catch (e) {
        refreshIfBalanceChanged(e);
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) throw e;
        fail(e);
        return null;
      }
    },
    [api, fail, refreshIfBalanceChanged],
  );

  /**
   * Record a payment. The caller keeps `payment_id` for the whole attempt, so a
   * double tap or a retry after a timeout records once. Cashier+;
   * a Server gets the approval sheet of the role the method needs.
   */
  const pay = useCallback(
    async (check: CheckSnapshot, input: Omit<reg.PaymentInput, "dry_run">, tender: { name: string; is_cash: boolean; requires_approval?: boolean }, opts: { onRefused?: (e: ApiError) => void; dueCents?: number | null } = {}): Promise<PaymentResult | null> => {
      beginMutation(orderId);
      try {
        // The approver sees what the guest is charged: the amount, the tip and the total, as the register's dry run gave it (B-N1).
        const tip = input.tip_cents ?? 0;
        const due = opts.dueCents ?? null;
        const res = await withApproval(
          { action: "payments.record", target_kind: "order", target_id: orderId, args: { check_id: check.id, tender_type_id: input.tender_type_id, amount: input.amount, tip_cents: tip, reference: input.reference ?? null } },
          tender.is_cash ? `Charge ${money(due ?? input.amount)} cash` : `Charge ${money(due ?? input.amount)} by ${tender.name}`,
          [`${check.label} · balance ${money(check.balance)}`, `Amount ${money(input.amount)}`, tip ? `Tip ${money(tip)}` : null, due != null && due !== input.amount ? `Total charged ${money(due)}` : null].filter(Boolean).join(" · "),
          (overrideId) => inOrderTurn((expected) => reg.recordPayment(api, check.id, input, { key: input.payment_id, expectedVersion: expected, overrideId })),
          // The sheet a Server gets names the role the register will ask for (its paymentRole).
          tender.requires_approval && !roleAtLeast(role, "cashier") ? "manager" : undefined,
        );
        if (!res) return null;
        applySnapshot(qc, res.data);
        for (const w of res.warnings) notify({ text: w, tone: "info", orderId }, 6000);
        return res;
      } catch (e) {
        if (e instanceof ApiError && e.code === "version_conflict") {
          await qc.invalidateQueries({ queryKey: key });
          notify({ text: "The order changed on another station", remedy: "Check the bill and try again.", tone: "info", orderId }, 6000);
          return null;
        }
        // The answer was lost (no reply, or the register failed while replying): read the order again before saying
        // anything. A payment the register recorded under this payment id is shown as taken; a retry reuses the id.
        if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) {
          const taken = await reg.getOrder(api, orderId).catch(() => null);
          const recorded = taken?.checks.flatMap((c) => c.payments).find((p) => p.id === input.payment_id && p.status === "recorded");
          if (taken && recorded) {
            applySnapshot(qc, taken);
            // The payment row as the register recorded it; nothing is added up here.
            return { data: taken, payment: { ...recorded, change_due: recorded.change_cents }, events: [], warnings: [] };
          }
        }
        refreshIfBalanceChanged(e);
        // The register's refusal is shown as it is given; the screen may also point at the field it names.
        if (e instanceof ApiError) opts.onRefused?.(e);
        fail(e);
        return null;
      } finally {
        endMutation(orderId);
      }
    },
    [api, beginMutation, endMutation, fail, inOrderTurn, key, money, notify, orderId, qc, refreshIfBalanceChanged, role, withApproval],
  );

  /**
   * Send a payment to the card terminal. The register answers at once with a pending payment; the terminal's answer
   * arrives on the event stream. `intent_id` is kept by the caller for the attempt, so a retry never sends twice.
   */
  const startTerminal = useCallback(
    async (check: CheckSnapshot, input: { intent_id: string; tender_type_id: string; amount: number; tip_cents?: number }): Promise<PaymentIntent | null> => {
      try {
        const intent = await inOrderTurn((expected) => reg.startTerminalPayment(api, check.id, input, { key: input.intent_id, expectedVersion: expected }));
        void qc.invalidateQueries({ queryKey: posKeys.paymentIntents(orderId) });
        return intent;
      } catch (e) {
        if (e instanceof ApiError && e.code === "version_conflict") await qc.invalidateQueries({ queryKey: key });
        refreshIfBalanceChanged(e);
        fail(e);
        return null;
      }
    },
    [api, fail, inOrderTurn, key, orderId, qc, refreshIfBalanceChanged],
  );

  const cancelTerminal = useCallback(
    async (intentId: string) => {
      try {
        const intent = await reg.cancelTerminalPayment(api, intentId);
        void qc.invalidateQueries({ queryKey: posKeys.paymentIntents(orderId) });
        return intent;
      } catch (e) {
        void qc.invalidateQueries({ queryKey: posKeys.paymentIntents(orderId) });
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, qc],
  );

  /** Void a payment taken in error (Manager+, or a manager's approval bound to this payment). */
  const voidPayment = useCallback(
    async (payment: CheckPayment, reason: string) => {
      beginMutation(orderId);
      try {
        const res = await withApproval({ action: "payments.void", target_kind: "payment", target_id: payment.id, args: { amount: payment.amount } }, `Void ${money(payment.amount)} by ${payment.tender}`, `Reason: ${reason}`, (overrideId) => inOrderTurn((expected) => reg.voidPayment(api, payment.id, reason, { expectedVersion: expected, overrideId })));
        if (!res) return null;
        applySnapshot(qc, res.data);
        void qc.invalidateQueries({ queryKey: posKeys.paymentIntents(orderId) });
        notify({ text: res.void.status === "voided" ? `Voided ${money(payment.amount)} by ${payment.tender}` : `Voiding ${money(payment.amount)} on the terminal`, tone: "success", orderId }, 5000);
        return res;
      } catch (e) {
        if (e instanceof ApiError && e.code === "version_conflict") await qc.invalidateQueries({ queryKey: key });
        fail(e);
        return null;
      } finally {
        endMutation(orderId);
      }
    },
    [api, beginMutation, endMutation, fail, inOrderTurn, key, money, notify, orderId, qc, withApproval],
  );

  const complete = useCallback(async () => {
    try {
      return await run((expected) => reg.completeOrder(api, orderId, { expectedVersion: expected }));
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, fail, orderId, run]);

  /** What would stop a reopen (a terminal payment, another business day, a refund), asked before any reason or PIN. */
  const reopenRefusal = useCallback(() => reg.reopenRefusal(api, orderId), [api, orderId]);

  /** Reopen a completed order (Manager+, same business day): the approval sheet for anyone below Manager. */
  const reopen = useCallback(
    async (reason: string) => {
      try {
        const res = await withApproval({ action: "orders.reopen", target_kind: "order", target_id: orderId, args: {} }, "Reopen this order", `Reason: ${reason}`, (overrideId) => run((expected) => reg.reopenOrder(api, orderId, reason, { expectedVersion: expected, overrideId })));
        // The reversal is said once, by the order's own note above the bill (ReopenedNote), not again in a toast (final2 B Low).
        return res;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, orderId, run, withApproval],
  );

  /* ---- Receipts and documents ---- */

  const printReceipt = useCallback(
    async (checkId: string) => {
      try {
        const jobs = await reg.printReceipt(api, checkId);
        notify({ text: jobs.length ? `Receipt sent to ${jobs[0]!.printer_name}` : "Receipt sent", tone: "success", orderId }, 4000);
        return jobs;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, notify, orderId],
  );

  const sendReceipt = useCallback(
    async (checkId: string, channel: ReceiptChannel, destination?: string) => {
      try {
        const res = await reg.sendReceipt(api, checkId, channel, destination);
        for (const w of res.warnings) notify({ text: w, tone: "info", orderId }, 6000);
        return res.data;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, notify, orderId],
  );

  const issueInvoice = useCallback(
    async (checkId: string) => {
      try {
        // Issuing moves the order's version on without returning the order: in turn, and read again before the next write.
        // The version read is not taken for this station's own: another station may have written since.
        const inv = await inTurn(orderId, async () => {
          const issued = await reg.issueInvoice(api, checkId);
          const fresh = await reg.getOrder(api, orderId).catch(() => null);
          if (fresh) applySnapshot(qc, fresh);
          else void qc.invalidateQueries({ queryKey: key });
          return issued;
        });
        // A role that may read the PDF opens it from the receipt screen; only one that may not is sent to the back office (M5).
        notify({ text: `${inv.reused ? "Invoice" : "Invoice issued"} ${inv.invoice_no}`, remedy: mayReadInvoice ? undefined : "The PDF is in the back office under the order.", tone: "success", orderId }, 6000);
        return inv;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, key, notify, orderId, qc, mayReadInvoice],
  );

  /** Download the bill's issued invoice as a PDF (Safari and the iPad open it in their viewer). */
  const openInvoicePdf = useCallback(
    async (checkId: string, invoiceNo: string) => {
      try {
        const blob = await reg.invoicePdf(api, checkId);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${invoiceNo}.pdf`;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [api, fail],
  );

  /**
   * The invoice control wherever an invoice is shown: issue it first when the bill has none, then open its PDF for a
   * role that may read it (review 2, N8; the Bill screen did this already, M19).
   */
  const getInvoice = useCallback(
    async (checkId: string, invoiceNo: string | null) => {
      const no = invoiceNo ?? (await issueInvoice(checkId))?.invoice_no ?? null;
      if (no && mayReadInvoice) await openInvoicePdf(checkId, no);
      return no;
    },
    [issueInvoice, mayReadInvoice, openInvoicePdf],
  );

  /* ---- Refunds: the quote is the register's; Manager+ or an approval for the signed-in role. ---- */

  const quoteRefund = useCallback(
    async (checkId: string, request: RefundRequest, tenderSplit?: reg.TenderSplit) => {
      return reg.quoteRefund(api, checkId, request, tenderSplit);
    },
    [api],
  );

  /** `refund_id` doubles as the idempotency key; the caller keeps one per attempt so a retry after a timeout never refunds twice. */
  const refund = useCallback(
    async (check: CheckSnapshot, input: Omit<reg.RefundInput, "refund_id"> & { refund_id?: string }, total: number, tip = 0): Promise<RefundResult | null> => {
      const refundId = input.refund_id ?? idempotencyKey();
      beginMutation(orderId);
      try {
        const res = await withApproval({ action: "refunds.create", target_kind: "check", target_id: check.id, args: { request: input.request, tender_split: input.tender_split, total, ...(tip > 0 ? { tip } : {}) } }, tip > 0 ? `Refund ${money(total)} and a ${money(tip)} tip` : `Refund ${money(total)}`, `${check.label} · ${input.reason}`, (overrideId) => inOrderTurn((expected) => reg.createRefund(api, check.id, { ...input, refund_id: refundId }, { key: refundId, expectedVersion: expected, overrideId })));
        if (!res) return null;
        applySnapshot(qc, res.data);
        void qc.invalidateQueries({ queryKey: posKeys.refunds(orderId) });
        for (const w of res.warnings) notify({ text: w, tone: "info", orderId }, 6000);
        return res;
      } catch (e) {
        fail(e);
        return null;
      } finally {
        endMutation(orderId);
      }
    },
    [api, beginMutation, endMutation, fail, inOrderTurn, money, notify, orderId, qc, withApproval],
  );

  const printRefundReceipt = useCallback(
    async (refundId: string) => {
      try {
        const jobs = await reg.printRefundReceipt(api, refundId);
        notify({ text: jobs.length ? `Refund receipt sent to ${jobs[0]!.printer_name}` : "Refund receipt sent", tone: "success", orderId }, 4000);
        return jobs;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, notify, orderId],
  );

  /* ---- Scan to Order: a held round is accepted (sent) or rejected with a reason. ---- */

  /** A decision whose answer was lost: the order as it is now when the round no longer waits, otherwise the error is shown. */
  const lostDecision = useCallback(
    async (e: unknown, roundId: string): Promise<OrderSnapshot | null> => {
      try {
        const outletId = snapshot()?.outlet_id;
        if (!outletId) throw e;
        const snap = await reg.afterLostDecision(api, e, outletId, roundId, orderId);
        if (snap) applySnapshot(qc, snap);
        return snap;
      } catch (err) {
        fail(err);
        return null;
      }
    },
    [api, fail, orderId, qc, snapshot],
  );

  /** `holdLater`: send the round's first course and hold the rest of it (the register picks the course). */
  const acceptRound = useCallback(
    async (roundId: string, opts: { holdLater?: boolean } = {}) => {
      try {
        const snap = await run((expected) => reg.acceptRound(api, roundId, { expectedVersion: expected }, opts.holdLater ? acceptHoldLaterBody() : {}), { versioned: false });
        void qc.invalidateQueries({ queryKey: ["pos", "rounds"] });
        return snap;
      } catch (e) {
        void qc.invalidateQueries({ queryKey: ["pos", "rounds"] });
        // Courses went off before the accept with hold: nothing was accepted; say so, and the round offers plain Accept again.
        const r = opts.holdLater ? courseRefusal(e) : null;
        if (r?.kind === "stale") {
          void qc.invalidateQueries({ queryKey: ["pos", "menu"] });
          void qc.invalidateQueries({ queryKey: key });
          notify({ text: r.text, remedy: r.remedy, tone: "info", orderId }, 8000);
          return null;
        }
        return lostDecision(e, roundId);
      }
    },
    [api, key, lostDecision, notify, orderId, qc, run],
  );

  /** A reject as sold out names the products: the register rejects and marks them in one request (review 4 U1). */
  const rejectRound = useCallback(
    async (roundId: string, reason: string, soldOut: string[] = []) => {
      try {
        const snap = await run((expected) => reg.rejectRound(api, roundId, reason, { expectedVersion: expected }, soldOut), { versioned: false });
        void qc.invalidateQueries({ queryKey: ["pos", "rounds"] });
        if (snap && soldOut.length) refreshStock(qc, snap.outlet_id);
        return snap;
      } catch (e) {
        void qc.invalidateQueries({ queryKey: ["pos", "rounds"] });
        const snap = await lostDecision(e, roundId);
        if (snap && soldOut.length) refreshStock(qc, snap.outlet_id);
        return snap;
      }
    },
    [api, lostDecision, qc, run],
  );

  /* ---- Printing ---- */

  const reprint = useCallback(
    async (jobId: string) => {
      try {
        const jobs = await reg.reprintJob(api, jobId);
        void qc.invalidateQueries({ queryKey: ["pos", "print-jobs"] });
        notify({ text: jobs.length ? `Reprint sent to ${jobs[0]!.printer_name}` : "Reprint sent", tone: "success", orderId }, 4000);
        return jobs;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [api, fail, notify, orderId, qc],
  );

  return useMemo(
    () => ({
      addLine,
      patchLine,
      removeLine,
      send,
      sendCourse,
      holdCourse,
      holdAllNew,
      fireHeld,
      changeType,
      moveTable,
      attachCustomer,
      detachCustomer,
      updateDetails,
      cancel,
      markReady,
      applyDiscount,
      removeDiscount,
      splitEven,
      splitBySeat,
      allocate,
      unsplit,
      prebill,
      previewPayment,
      pay,
      startTerminal,
      cancelTerminal,
      voidPayment,
      complete,
      reopen,
      reopenRefusal,
      printReceipt,
      sendReceipt,
      issueInvoice,
      openInvoicePdf,
      getInvoice,
      mayReadInvoice,
      quoteRefund,
      refund,
      printRefundReceipt,
      acceptRound,
      rejectRound,
      reprint,
      role,
    }),
    [addLine, patchLine, removeLine, send, sendCourse, holdCourse, holdAllNew, fireHeld, changeType, moveTable, attachCustomer, detachCustomer, updateDetails, cancel, markReady, applyDiscount, removeDiscount, splitEven, splitBySeat, allocate, unsplit, prebill, previewPayment, pay, startTerminal, cancelTerminal, voidPayment, complete, reopen, reopenRefusal, printReceipt, sendReceipt, issueInvoice, openInvoicePdf, getInvoice, mayReadInvoice, quoteRefund, refund, printRefundReceipt, acceptRound, rejectRound, reprint, role],
  );
}

export type OrderActions = ReturnType<typeof useOrderActions>;
