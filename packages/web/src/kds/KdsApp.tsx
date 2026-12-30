"use client";

import { Button, ConnectionIndicator, cx, deviceLocale, deviceTimeZone, Eyebrow, Icon, InlineError, LocaleProvider, Pill, SegmentedControl, useLocale, type ConnectionStatus, type LocaleSettings } from "@sail/ui";
import { Check, ChefHat, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type ReactNode, type Ref } from "react";
import { Button as AriaButton } from "react-aria-components";
import { ApiError, idempotencyKey, onOutcomeUnknown } from "@/lib/api";
import { merchantLocale } from "@/lib/locale";
import { POS_API_URL } from "@/pos/api/client";
import { actOnKitchenTicket, getMerchant, kitchenAllDay, listEvents, listKitchenTickets } from "@/pos/api/register";
import type { AllDayItem, KitchenTicket, Station } from "@/pos/api/types";
import { OutletStream } from "@/pos/events/stream";
import { useNow } from "@/pos/lib/device";
import { useThemeScheduler } from "@/pos/lib/theme";
import { GREY_PILL } from "@/pos/components/styles";
import { PairingScreen } from "@/pos/screens/PairingScreen";
import { useThemeStore, type ThemeMode } from "@/pos/state/ui";
import { boardChange, boardRefresher, coursesOn, heldOwners } from "./courses";
import { pageWords } from "./paging";
import { plainError } from "./plain-error";
import { registerUnreachable, retryDelay, unpairedBy } from "./recovery";
import { kdsApi } from "./api";
import { useDisplayStore } from "./state";
import { DONE_LIMIT, TicketCard, ticketTitle, toClear } from "./TicketCard";

const DEVICE_LOCALE: LocaleSettings = { currency: null, currencyExponent: null, locale: deviceLocale(), timeZone: deviceTimeZone() };


const keys = { merchant: ["kds", "merchant"] as const, tickets: ["kds", "tickets"] as const, allDay: ["kds", "all-day"] as const };

/**
 * The kitchen display (/kds): a paired display station shows the open tickets of
 * its destinations in fired order, with elapsed time, and bumps them with a tap.
 * No PIN: the screen is a wall fixture, and what it may see is decided by the
 * register from the station token.
 */
export default function KdsApp() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 }, mutations: { retry: false } } }));
  const token = useDisplayStore((s) => s.token);
  const station = useDisplayStore((s) => s.station);
  // A bump or recall whose answer was lost twice: show the register's tickets again.
  useEffect(() => onOutcomeUnknown(() => void queryClient.invalidateQueries()), [queryClient]);
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider settings={DEVICE_LOCALE}>{token && station ? <Board station={station} /> : <Pairing />}</LocaleProvider>
    </QueryClientProvider>
  );
}

/** Pairing asks the register for a display station, so a POS station's code is refused and its iPad stays paired. */
function Pairing() {
  const setPaired = useDisplayStore((s) => s.setPaired);
  return <PairingScreen device="screen" kind="display" hint="In the back office, open Settings › Stations, choose the kitchen display station and select “Pair a device”. Enter the 6 digits here." onPaired={(token, station: Station) => setPaired(token, station)} />;
}

function Board({ station }: { station: Station }) {
  const api = kdsApi();
  // A register that cannot answer for now (a restart, a short outage) is read again by itself, backing off to every
  // 30 s, so the board comes back with no one at the screen; a refusal is not retried, and a 401 un-pairs (T9-2).
  const merchant = useQuery({
    queryKey: keys.merchant,
    queryFn: () => getMerchant(api),
    staleTime: 10 * 60_000,
    retry: false,
    refetchInterval: (q) => (q.state.data === undefined && q.state.status === "error" && registerUnreachable(q.state.error) ? retryDelay(q.state.errorUpdateCount) : false),
    refetchIntervalInBackground: true,
  });
  // A read of a query with no data clears its error while it is on the wire: the last failure stays on screen until an
  // answer replaces it, and Try again looks busy only after a press, not during the screen's own reads.
  const [failed, setFailed] = useState<unknown>(null);
  if (merchant.error && merchant.error !== failed) setFailed(merchant.error);
  const [pressed, setPressed] = useState(false);
  const error = merchant.error ?? (merchant.isFetching ? failed : null);
  if (!merchant.data) {
    return (
      <main className="flex h-dvh w-full flex-col items-center justify-center bg-bg px-8">
        {error ? (
          <NotReached
            station={station}
            error={error}
            retrying={pressed}
            onRetry={() => {
              setPressed(true);
              void merchant.refetch().finally(() => setPressed(false));
            }}
          />
        ) : null}
      </main>
    );
  }
  return (
    <LocaleProvider settings={merchantLocale(merchant.data.settings)}>
      <Tickets station={station} warn={merchant.data.settings.kitchen_warn_minutes} late={merchant.data.settings.kitchen_late_minutes} />
    </LocaleProvider>
  );
}

/**
 * The register did not give this screen its settings. An outage keeps the pairing and says the board comes back by
 * itself. A refusal or an error offers Try again as the one button, and pairing again below it as a quiet text action
 * that asks before it unpairs: a wall screen unpaired by a stray tap needs a manager and a new code. The heading says
 * the pairing is gone only when the answer says so (a 401). The register's own words are never shown to the cook.
 */
function NotReached({ station, error, retrying, onRetry }: { station: Station; error: unknown; retrying: boolean; onRetry: () => void }) {
  const unpair = useDisplayStore((s) => s.unpair);
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const outage = registerUnreachable(error);
  return (
    <section aria-labelledby="kds-not-reached" className="flex w-full max-w-[440px] flex-col gap-6">
      <div>
        <Eyebrow>{station.name}</Eyebrow>
        <h1 id="kds-not-reached" className="mt-1 font-heading text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink">
          {outage ? "No connection" : unpairedBy(error) ? "This screen needs pairing again" : "Something went wrong"}
        </h1>
        {outage ? <p className="mt-2 text-[14.5px] text-ink-2">Tickets come back by themselves.</p> : null}
      </div>
      <div>
        <Button variant="primary" size="lg" isPending={retrying} onPress={onRetry}>
          Try again
        </Button>
      </div>
      {/* Pairing again stops this screen showing tickets until a manager enters a new code, so one tap only asks (as on
          the lock screen), and it sits apart from Try again as a quiet text action. The two share one place, as tall as
          the question from the start, so asking moves nothing on this centred screen. */}
      {outage ? null : (
        <div className="mt-6 grid items-start *:col-start-1 *:row-start-1">
          <div className={confirmUnpair ? "invisible" : undefined}>
            <Button variant="quiet" size="md" onPress={() => setConfirmUnpair(true)} className="px-0! font-normal text-ink-2 underline underline-offset-4 data-[hovered]:bg-transparent data-[pressed]:bg-transparent">
              Pair again
            </Button>
          </div>
          <div className={cx("flex flex-col gap-3 rounded-tile border border-rule bg-surface p-4", !confirmUnpair && "invisible")} role="group" aria-label="Pair this screen again">
            <p className="text-body text-ink wrap-anywhere">This screen stops showing {station.name} until it is paired again with a new code from the back office.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="destructive" size="lg" onPress={unpair}>
                Unpair this screen
              </Button>
              <Button variant="quiet" size="lg" onPress={() => setConfirmUnpair(false)} className={GREY_PILL}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** What the board holds, for the stream to tell which order events change it. */
type BoardOrders = { orderIds: ReadonlySet<string>; courses: boolean };

/**
 * Live updates: the outlet stream signals, events.list catches up (also after a reconnect), and the ticket queries
 * refetch, once for each batch of events however many of them change the board, and once for a burst of line events.
 */
function useTicketStream(outletId: string, board: RefObject<BoardOrders>): ConnectionStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<ConnectionStatus>("reconnecting");
  useEffect(() => {
    const api = kdsApi();
    const refresh = boardRefresher(() => {
      void qc.invalidateQueries({ queryKey: keys.tickets });
      void qc.invalidateQueries({ queryKey: keys.allDay });
    });
    const stream = new OutletStream({
      baseUrl: POS_API_URL,
      path: `/v1/outlets/${outletId}/stream`,
      getToken: () => useDisplayStore.getState().token,
      fetchEvents: (after) => listEvents(api, outletId, after),
      // Tickets keep the order as it was sent, so ticket events and a move (the table) change the board, and while
      // courses are on, whatever changes the held courses of an order on it: a burst of line events once (boardChange).
      onEvents: (events) => {
        const change = boardChange(events, board.current);
        if (change === "now") refresh.now();
        else if (change === "soon") refresh.soon();
      },
      onStatus: (s) => setStatus(s),
      onConnected: (first) => {
        if (!first) refresh.now();
      },
    });
    stream.start();
    return () => {
      stream.stop();
      refresh.stop();
    };
  }, [outletId, qc, board]);
  return status;
}

const THEMES: { id: ThemeMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "day", label: "Light" },
  { id: "service", label: "Dark" },
];

function Tickets({ station, warn, late }: { station: Station; warn: number; late: number }) {
  const api = kdsApi();
  const qc = useQueryClient();
  const { clock } = useLocale();
  const now = useNow(1000);
  const mode = useThemeStore((s) => s.mode);
  const setMode = useThemeStore((s) => s.setMode);
  // A display station cannot read the outlet record, so the schedule uses the default service hours; the switch overrides it.
  useThemeScheduler(null);
  const boardOrders = useRef<BoardOrders>({ orderIds: new Set(), courses: false });
  const status = useTicketStream(station.outlet_id, boardOrders);
  // Tickets left from an earlier business day are off the board; the bar says how many, and this view clears them (round 8, 10).
  // Done lists today's bumped tickets, the latest first, and a tap on one recalls it.
  const [view, setView] = useState<"board" | "earlier" | "done">("board");
  const earlierView = view === "earlier";
  const doneView = view === "done";
  const tickets = useQuery({ queryKey: [...keys.tickets, view], queryFn: () => listKitchenTickets(api, station.outlet_id, earlierView ? { earlier: "true" } : doneView ? { done: "true" } : {}) });
  const earlierCount = tickets.data?.earlier ?? 0;
  // The orders on the board and whether courses are on (the tickets carry held_courses), kept from the board's own
  // list, so the stream refetches for them whichever view is open.
  useEffect(() => {
    if (view !== "board" || !tickets.data) return;
    const data = tickets.data.data;
    boardOrders.current = { orderIds: new Set(data.map((t) => t.order_id)), courses: coursesOn(data) };
  }, [view, tickets.data]);
  // The button pressed is replaced by Back (or Back by it): focus follows to the button now in its place, so a keyboard
  // or switch user is not dropped at the top of the page.
  const doneRef = useRef<HTMLButtonElement>(null);
  const earlierRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const cameFrom = useRef<"done" | "earlier" | null>(null);
  const viewSeen = useRef(view);
  useEffect(() => {
    if (viewSeen.current === view) return;
    const from = viewSeen.current;
    viewSeen.current = view;
    if (view === "board") {
      (cameFrom.current === "earlier" ? (earlierRef.current ?? doneRef.current) : doneRef.current)?.focus();
    } else {
      cameFrom.current = view;
      if (from === "board") backRef.current?.focus();
    }
  }, [view]);
  useEffect(() => {
    if (earlierView && tickets.data && tickets.data.data.length === 0) setView("board");
  }, [earlierView, tickets.data]);
  const allDay = useQuery({ queryKey: keys.allDay, queryFn: () => kitchenAllDay(api, station.outlet_id) });
  const settle = () => Promise.all([qc.invalidateQueries({ queryKey: keys.tickets }), qc.invalidateQueries({ queryKey: keys.allDay })]);
  // "Table 4 bumped" for a few seconds after a bump, so the cook knows the tap landed (Recall in the bar undoes it).
  const [bumped, setBumped] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    if (!bumped) return;
    const t = setTimeout(() => setBumped(null), 4000);
    return () => clearTimeout(t);
  }, [bumped]);
  const act = useMutation<KitchenTicket, ApiError, { id: string; action: "bump" | "recall"; key: string; done?: string }>({
    mutationFn: ({ id, action, key }) => actOnKitchenTicket(api, id, action, { key }),
    onSuccess: (_t, v) => setBumped(v.done ? { text: v.done, at: Date.now() } : null),
    onSettled: settle,
  });
  // A refusal belongs to the view it was met in: it does not stay above the next one (T9-3).
  const { reset: resetAct } = act;
  useEffect(() => resetAct(), [view, resetAct]);
  const pendingId = act.isPending ? act.variables?.id : null;
  const board = useBoardPages(tickets.data);
  const words = pageWords(view);
  const open = useMemo(() => tickets.data?.data ?? [], [tickets.data]);
  // The one ticket of each order's tickets here that says which courses are still held: on the board only.
  const showsHeld = useMemo(() => (view === "board" ? heldOwners(open, toClear) : new Set<string>()), [view, open]);
  const last = tickets.data?.last_bumped ?? null;
  const lateCount = doneView ? 0 : open.filter((t) => !toClear(t) && (now - new Date(t.fired_at).getTime()) / 1000 >= late * 60).length;

  return (
    <main className="flex h-dvh w-full min-w-0 flex-col bg-bg">
      {/* The kitchen bar: what this screen is, how many tickets, Recall, the theme, the time and the connection. */}
      {/* Everything but the station's name keeps its size: the name truncates first, so the clock and the online state always fit (review 3, S6).
          On a wall screen (1600 px and wider) the bar's type and controls scale up as the cards' do (T9 look 8). */}
      <header className="flex h-14 shrink-0 items-center min-[1600px]:h-16 gap-x-4 border-b border-rule bg-surface px-5 max-[1180px]:gap-x-3 max-[960px]:gap-x-2 max-[960px]:px-4">
        {/* The left group gives way (its name truncates first, then the group clips); the right group never leaves the screen. */}
        <div className="flex min-w-0 flex-1 items-center gap-x-4 overflow-hidden max-[1180px]:gap-x-3 max-[960px]:gap-x-2">
        {/* The station's name is the screen's one name: it takes the room left over, on up to two lines, and truncates past that (whole on hover). */}
        <h1 className="min-w-[4.5rem] flex-1 font-heading text-[18px] leading-tight font-semibold text-ink line-clamp-2 min-[1600px]:text-[22px]" title={station.name}>
          {station.name}
        </h1>
        <p className="flex shrink-0 items-center gap-2 text-[14.5px] text-ink min-[1600px]:text-[17px]">
          <span className="tabular">{doneView ? (open.length >= DONE_LIMIT ? `Latest ${DONE_LIMIT} bumped` : `${open.length} bumped`) : earlierView ? `Earlier days · ${open.length}` : open.length === 1 ? "1 ticket" : `${open.length} tickets`}</span>
          {lateCount > 0 ? <Pill tone="alert" className="min-[1600px]:h-8 min-[1600px]:text-[15px]">{lateCount} late</Pill> : null}
        </p>
        {earlierView || doneView ? (
          <QuietButton buttonRef={backRef} onPress={() => setView("board")}>
            <Icon icon={ChevronLeft} size={18} className={BAR_ICON} />
            Back
          </QuietButton>
        ) : (
          <>
            <QuietButton buttonRef={doneRef} onPress={() => setView("done")}>
              Bumped
            </QuietButton>
            {earlierCount > 0 ? (
              <QuietButton buttonRef={earlierRef} onPress={() => setView("earlier")}>
                Earlier days · {earlierCount}
              </QuietButton>
            ) : null}
          </>
        )}
        {/* Tickets past the screen's edge: how many, and a page across to them (final review B-P10), named by the view's order. */}
        {board.before > 0 ? <PageButton icon={ChevronLeft} count={board.before} word={words.before} onPress={() => board.page(-1)} /> : null}
        {board.after > 0 ? <PageButton icon={ChevronRight} count={board.after} word={words.after} onPress={() => board.page(1)} trailing /> : null}
        </div>
        <AriaButton
          isDisabled={!last || act.isPending}
          onPress={() => last && act.mutate({ id: last.id, action: "recall", key: idempotencyKey() })}
          aria-label={last ? `Recall ${ticketTitle(last)}` : "Recall"}
          className="press flex min-h-12 shrink-0 items-center gap-2 rounded-full bg-surface-2 px-5 text-[15px] min-[1600px]:min-h-14 min-[1600px]:text-[18px] max-[960px]:min-w-12 max-[960px]:justify-center max-[960px]:px-3 font-medium text-ink outline-none transition-colors duration-[120ms] data-[hovered]:bg-surface-3 data-[pressed]:bg-surface-3 data-[disabled]:text-ink-disabled data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus"
        >
          <Icon icon={RotateCcw} size={18} className={BAR_ICON} />
          {/* Below a wide screen the button says Recall alone, and in portrait shows its icon alone (its name still names the
              ticket), so the bar keeps its room. */}
          <span className="max-w-[220px] truncate max-[1180px]:hidden min-[1600px]:max-w-[280px]">{last ? `Recall ${ticketTitle(last)}` : "Recall"}</span>
          <span className="hidden max-[1180px]:inline max-[960px]:hidden">Recall</span>
        </AriaButton>
        <SegmentedControl aria-label="Theme" options={THEMES} selectedId={mode} onSelect={(id) => setMode(id as ThemeMode)} className="shrink-0 p-0.5 min-[1600px]:*:min-h-12 min-[1600px]:*:text-[17px]" />
        <span className="shrink-0 text-[15px] whitespace-nowrap text-ink tabular min-[1600px]:text-[18px]">{clock(new Date(now))}</span>
        {/* Online is the normal state: the indicator shows only while the screen is reconnecting (offline, the bar under it says so), and stays a live region for screen readers. */}
        <ConnectionIndicator status={status} className={status === "reconnecting" ? "min-[1600px]:text-[15px]" : "sr-only"} />
      </header>
      {/* While the screen is cut off, one quiet line across the board says what that means for the cook; it goes when the screen is back. */}
      {status === "offline" ? (
        <p className="shrink-0 border-b border-rule bg-surface-2 px-5 py-2.5 text-[15px] text-ink min-[1600px]:text-[18px]">No connection. New tickets may be missing.</p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {/* Tickets run down each column to the foot of the screen and on into the next, oldest first; columns past the edge
            are a swipe or a page away, so every ticket and its Bump is reachable without hunting (final review B-P10). */}
        {/* The gutter sits outside the scrolling box, so a column paged away is clipped at the board's edge: nothing of it
            shows in the gutter or takes a tap (final2 B-6). */}
        <section aria-label="Tickets" className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
          <InlineError error={plainError(tickets.error, "read") ?? plainError(act.error, "tap")} className="mb-4" />
          {tickets.data && open.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              <Icon icon={doneView ? Check : ChefHat} size={22} className="text-ink-2" />
              <p className="max-w-[40ch] text-[15px] text-ink-2">{doneView ? "Nothing bumped yet." : "No tickets"}</p>
            </div>
          ) : null}
          <div ref={board.ref} className="relative min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden">
            {/* As many columns as fit: three or four on an iPad in landscape, more on a wall screen, two in portrait. */}
            <div className="h-full columns-[260px] gap-4 [column-fill:auto] min-[1600px]:columns-[320px]">
              {open.map((t) =>
                doneView ? (
                  <TicketCard key={t.id} ticket={t} now={now} warn={warn} late={late} pending={pendingId === t.id} recall onBump={() => act.mutate({ id: t.id, action: "recall", key: idempotencyKey(), done: `${ticketTitle(t)} recalled` })} />
                ) : (
                  <TicketCard key={t.id} ticket={t} now={now} warn={warn} late={late} pending={pendingId === t.id} showHeld={showsHeld.has(t.id)} onBump={() => act.mutate({ id: t.id, action: "bump", key: idempotencyKey(), done: `${ticketTitle(t)} ${toClear(t) ? "cleared" : "bumped"}` })} />
                ),
              )}
            </div>
            {/* Extends the board to whole pages, so the last page holds only its own columns. */}
            <span ref={board.spacer} aria-hidden className="pointer-events-none absolute top-0 left-0 h-px w-px" />
            {/* Where a swipe comes to rest: one mark at the start of each column, outside the columns. WebKit placed a card's
                own snap area in CSS columns one column gap to the right, so the board rested at 16 px, cutting the oldest
                column and counting it as before (T9-1). */}
            <span ref={board.snaps} aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-px" />
          </div>
        </section>
        <AllDay items={allDay.data ?? []} />
      </div>
      {bumped ? (
        <p key={bumped.at} role="status" className="pointer-events-none fixed bottom-5 left-5 z-40 flex items-center gap-3 rounded-sheet bg-(--toast) px-5 py-3.5 text-[15px] text-(--on-toast) shadow-float animate-rise-in">
          <Icon icon={Check} size={18} className="text-status-paid" />
          {bumped.text}
        </p>
      ) : null}
    </main>
  );
}

/**
 * How many tickets lie past each edge of the board, and a page across: the count follows scrolling, resizing and
 * every change to the tickets. A page is the board's whole width plus one column gap, so it always starts on a column;
 * the spacer makes the scrolling width a whole number of pages, so the last page never pulls back the columns before it
 * (final2 B-6).
 */
const COLUMN_GAP = 16;
function useBoardPages(data: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLSpanElement>(null);
  const snaps = useRef<HTMLSpanElement>(null);
  const [hidden, setHidden] = useState({ before: 0, after: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const pageWidth = el.clientWidth + COLUMN_GAP;
    let before = 0;
    let after = 0;
    let right = 0;
    const starts = new Set<number>();
    for (const card of el.querySelectorAll<HTMLElement>("[data-ticket]")) {
      const r = card.getBoundingClientRect();
      right = Math.max(right, r.right - box.left + el.scrollLeft);
      starts.add(Math.round(r.left - box.left + el.scrollLeft));
      if (r.right > box.right + 1) after++;
      else if (r.left < box.left - 1) before++;
    }
    const pages = Math.max(1, Math.ceil((right + COLUMN_GAP) / pageWidth - 0.01));
    if (spacer.current) spacer.current.style.left = `${pages * pageWidth - COLUMN_GAP - 1}px`;
    // A snap mark at each column's start (and at 0), rebuilt only when the columns move.
    const marks = snaps.current;
    const lefts = [...new Set([0, ...starts])].sort((a, b) => a - b);
    if (marks && marks.dataset.lefts !== lefts.join()) {
      marks.dataset.lefts = lefts.join();
      marks.replaceChildren(
        ...lefts.map((left) => {
          const m = document.createElement("span");
          m.style.cssText = `position:absolute;top:0;left:${left}px;width:1px;height:1px;scroll-snap-align:start`;
          return m;
        }),
      );
    }
    setHidden((h) => (h.before === before && h.after === after ? h : { before, after }));
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, [measure, data]);
  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    // From the page in view (a swipe may have left the board between pages) to the next whole page.
    const pageWidth = el.clientWidth + COLUMN_GAP;
    const at = dir > 0 ? Math.floor(el.scrollLeft / pageWidth + 0.01) : Math.ceil(el.scrollLeft / pageWidth - 0.01);
    el.scrollTo({ left: Math.max(0, (at + dir) * pageWidth), behavior: "smooth" });
  };
  return { ref, spacer, snaps, before: hidden.before, after: hidden.after, page };
}

/** The bar's icons grow with its type on a wall screen, by the cards' rule (from 1600 px wide, about a fifth larger). */
const BAR_ICON = "min-[1600px]:size-[21px]";

/** The kitchen bar's quiet pill, as Recall's. */
function QuietButton({ onPress, children, buttonRef }: { onPress: () => void; children: ReactNode; buttonRef?: Ref<HTMLButtonElement> }) {
  return (
    <AriaButton
      ref={buttonRef}
      onPress={onPress}
      className="press flex min-h-12 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-4 text-[15px] min-[1600px]:min-h-14 min-[1600px]:text-[18px] font-medium text-ink tabular outline-none transition-colors duration-[120ms] data-[hovered]:bg-surface-3 data-[pressed]:bg-surface-3 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus"
    >
      {children}
    </AriaButton>
  );
}

/** "3 newer" with its chevron, the word kept in portrait too: a bare "7 ›" did not say what it was (review 4 U7). */
function PageButton({ icon, count, word, onPress, trailing }: { icon: typeof ChevronLeft; count: number; word: string; onPress: () => void; trailing?: boolean }) {
  return (
    <QuietButton onPress={onPress}>
      {trailing ? null : <Icon icon={icon} size={18} className={BAR_ICON} />}
      <span>
        {count} <span>{word}</span>
      </span>
      {trailing ? <Icon icon={icon} size={18} className={BAR_ICON} /> : null}
    </QuietButton>
  );
}

function AllDay({ items }: { items: AllDayItem[] }) {
  return (
    <aside aria-label="To make" className="flex w-[240px] shrink-0 flex-col border-l border-rule bg-surface min-[1100px]:w-[280px] min-[1600px]:w-[320px]">
      <h2 className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <span className="font-heading text-[16px] font-semibold text-ink">To make</span>
      </h2>
      {items.length === 0 ? <p className="px-4 text-[15px] text-ink-2">Nothing to make</p> : null}
      <ul className="min-h-0 flex-1 divide-y divide-rule-subtle overflow-y-auto px-4 pb-4">
        {items.map((i) => (
          <li key={`${i.product_id}:${i.name}`} className="flex items-baseline justify-between gap-3 py-2.5">
            <span className="min-w-0 text-[15.5px] text-ink break-words hyphens-auto">{i.name}</span>
            <span className="shrink-0 font-heading text-[18px] font-semibold text-ink tabular">{i.quantity}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}
