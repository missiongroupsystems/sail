import type { PrintJob } from "../api/types";

/**
 * The till's one record of late tickets, kept with the late list itself so every screen reads the same one. A ticket
 * leaves the late list when it prints, and also when it is moved to another printer or expires: only its own status,
 * or that of the ticket that replaced it, says that it printed.
 */
export type LateTickets = {
  /** The tickets not printed within 10 seconds, as the register lists them. */
  jobs: PrintJob[];
  /** Every ticket that was late and is not known to have printed yet, by id, moved ones included. */
  open: string[];
  /** One of them expired, or can no longer be found: the rest printing is not "all tickets printed". */
  lost: boolean;
  /** When the last of them printed; null while any is open, and when one was lost. */
  recoveredAt: number | null;
};

type Outcome = "open" | "printed" | "lost";

/** The late tickets to look up: those that left the late list since the record was made. */
export function leftLateList(prev: LateTickets | undefined, late: readonly PrintJob[]): string[] {
  const now = new Set(late.map((j) => j.id));
  return (prev?.open ?? []).filter((id) => !now.has(id));
}

/**
 * The record after a read of the late list. `recent` is the outlet's recent tickets, read when some have left the late
 * list; null when that read failed, which leaves those tickets open until the next one.
 */
export function nextLateTickets(prev: LateTickets | undefined, late: PrintJob[], recent: readonly PrintJob[] | null, now: number): LateTickets {
  const lateIds = new Set(late.map((j) => j.id));
  const tracked = [...new Set([...(prev?.open ?? []), ...lateIds])];
  if (!tracked.length) return { jobs: late, open: [], lost: false, recoveredAt: prev?.recoveredAt ?? null };

  const byId = new Map((recent ?? []).map((j) => [j.id, j]));
  const outcome = (id: string, seen: ReadonlySet<string> = new Set()): Outcome => {
    if (lateIds.has(id)) return "open";
    if (recent === null) return "open";
    const job = byId.get(id);
    if (!job || seen.has(id)) return "lost";
    const path = new Set(seen).add(id);
    if (job.status === "rerouted") return job.rerouted_to ? outcome(job.rerouted_to, path) : "lost";
    // Retry prints a second ticket beside the first: both are waited for, and either one stands for an expired first.
    const retries = recent.filter((j) => j.reprint_of === id).map((j) => outcome(j.id, path));
    if (retries.includes("open")) return "open";
    if (job.status === "printed") return "printed";
    if (job.status === "expired") return retries.includes("printed") ? "printed" : "lost";
    return "open";
  };

  const outcomes = tracked.map((id) => ({ id, is: outcome(id) }));
  const open = outcomes.filter((o) => o.is === "open").map((o) => o.id);
  const lost = (prev?.lost ?? false) || outcomes.some((o) => o.is === "lost");
  if (open.length) return { jobs: late, open, lost, recoveredAt: null };
  return { jobs: late, open: [], lost: false, recoveredAt: lost ? null : now };
}
