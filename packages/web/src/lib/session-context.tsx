"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useScopeState } from "@/components/ScopeState";
import type { Brand, Me, Merchant } from "./api/types";
import type { Scope } from "./cookies";

export type Session = {
  me: Me;
  merchant: Merchant;
  scope: Scope;
  /** The brands this person can see; the one in scope names the outlets a page lists. */
  brands: Brand[];
};

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ value, children }: { value: Session; children: ReactNode }) {
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/**
 * Who is signed in, their merchant, and the Brand ▸ Outlet scope. Server-rendered; the register is the source. The scope
 * is the one chosen in this tab, which changes on the press, before the server renders anything again.
 */
export function useSession(): Session {
  const ctx = useContext(SessionContext);
  const chosen = useScopeState()?.scope;
  const session = useMemo(() => (ctx && chosen && chosen !== ctx.scope ? { ...ctx, scope: chosen } : ctx), [ctx, chosen]);
  if (!session) throw new Error("useSession must be used inside the back-office layout");
  return session;
}
