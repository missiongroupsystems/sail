"use client";

import { InlineError } from "@sail/ui";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ApiError } from "@/lib/api";
import type { Scope } from "@/lib/cookies";
import { choiceStamp, postScope, renderStands, scopeSaver, type StampedScope } from "@/lib/scope-save";

type ScopeState = {
  /** The scope as last chosen in this tab: it changes on the press, before it is saved. */
  scope: Scope;
  /** Why the last choice was not saved (the answer of POST /api/prefs); it was put back. */
  error: ApiError | null;
  /**
   * Choose a scope: shown at once, saved behind it. `refresh` renders the page again on the server once it is saved;
   * `revert` puts back what the page holds itself if it is not saved (the first of quick choices' is the one kept).
   * `rendered`: the page is already rendered for it (a link's scope), so it stays on screen even if it is not saved.
   */
  choose: (next: Scope, options?: { refresh?: boolean; revert?: () => void; rendered?: boolean }) => void;
  /** A page that follows the scope's outlet on its own says so while it is shown (`useFollowsScope`). */
  follow: () => () => void;
  /** Whether the page shown follows the scope's outlet on its own, so an outlet change needs no server render. */
  followed: () => boolean;
};

const ScopeStateContext = createContext<ScopeState | null>(null);

/**
 * The Brand ▸ Outlet scope for the back office's client side. A choice shows at once (the picker, the outlet tabs and
 * the pages that follow the scope's outlet), and is saved behind it (`scopeSaver`): the page's own requests for the
 * new outlet do not wait for the save. Only what cannot follow on the client (another brand's outlets, a page that
 * reads the scope on the server) is rendered again on the server, once the save has landed. A choice that is not
 * saved is put back, and the remembered scope with it, and the answer is shown above the page.
 */
export function ScopeStateProvider({ scope: rendered, chosenAt: renderedAt, followed: linked, children }: { scope: Scope; /** When the rendered scope was chosen. */ chosenAt: number; /** It came from a link, not from a choice. */ followed: boolean; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [scope, setScope] = useState<Scope>(rendered);
  const [error, setError] = useState<ApiError | null>(null);
  const saved = useRef<Scope>(rendered);
  const refresh = useRef(false);
  const restoring = useRef<Scope | null>(null);
  const revert = useRef<(() => void) | null>(null);
  const following = useRef(0);
  // When this tab's newest choice was made (`choiceStamp`); 0 before any.
  const chosenAt = useRef(0);

  const saver = useRef<ReturnType<typeof scopeSaver<StampedScope>> | null>(null);
  const save = useCallback((next: Scope) => {
    const stamped = { brandId: next.brandId, outletId: next.outletId, at: choiceStamp() };
    chosenAt.current = stamped.at;
    saver.current?.choose(stamped);
    return stamped;
  }, []);
  saver.current ??= scopeSaver<StampedScope>(postScope, (outcome) => {
    const restored = restoring.current === outcome.scope;
    if (restored) restoring.current = null;
    if (outcome.ok) {
      saved.current = { brandId: outcome.scope.brandId, outletId: outcome.scope.outletId };
      if (!restored) revert.current = null;
      if (!restored && refresh.current) {
        refresh.current = false;
        router.refresh();
      }
      return;
    }
    refresh.current = false;
    if (restored) return;
    // Put the choice back, here and in what the browser remembers (the route remembers a scope before the register answers).
    setError(outcome.error);
    setScope(saved.current);
    revert.current?.();
    revert.current = null;
    restoring.current = save(saved.current);
  });

  // A server render brings the scope as the server resolved it from the remembered choice: it stands unless it is older
  // than this tab's newest choice (`renderStands`).
  const { brandId, outletId } = rendered;
  useEffect(() => {
    if (!renderStands({ chosenAt: renderedAt, followed: linked }, { busy: saver.current?.busy ?? false, chosenAt: chosenAt.current })) return;
    saved.current = { brandId, outletId };
    setScope((s) => (s.brandId === brandId && s.outletId === outletId ? s : { brandId, outletId }));
  }, [brandId, outletId, renderedAt, linked]);

  useEffect(() => setError(null), [pathname]);

  const choose = useCallback((next: Scope, options?: { refresh?: boolean; revert?: () => void; rendered?: boolean }) => {
    setError(null);
    setScope(next);
    if (options?.rendered) saved.current = next;
    if (options?.refresh) refresh.current = true;
    // Quick choices are put back to what was there before the first of them.
    if (!saver.current?.busy) revert.current = options?.revert ?? null;
    save(next);
  }, [save]);
  const follow = useCallback(() => {
    following.current++;
    return () => {
      following.current--;
    };
  }, []);
  const followed = useCallback(() => following.current > 0, []);

  const value = useMemo(() => ({ scope, error, choose, follow, followed }), [scope, error, choose, follow, followed]);
  return <ScopeStateContext.Provider value={value}>{children}</ScopeStateContext.Provider>;
}

/** The client's scope state, or null outside the back-office frame (a page rendered on its own, in a test). */
export function useScopeState(): ScopeState | null {
  return useContext(ScopeStateContext);
}

/**
 * The scope a view works in: the one chosen in this tab (`ScopeStateProvider`), never only the one its server render
 * was made for, which can be older (a page the router kept for Back, or one rendered before the choice was saved).
 * `rendered` stands only outside the back-office frame.
 */
export function useScope(rendered: Scope): Scope {
  return useScopeState()?.scope ?? rendered;
}

/** A page that follows the scope's outlet on the client: while it is shown, an outlet change needs no server render. */
export function useFollowsScope() {
  const follow = useScopeState()?.follow;
  useEffect(() => follow?.(), [follow]);
}

/** Why the last scope choice was not saved, above the page. */
export function ScopeError() {
  const error = useScopeState()?.error ?? null;
  return <InlineError error={error} className="mb-4" />;
}
