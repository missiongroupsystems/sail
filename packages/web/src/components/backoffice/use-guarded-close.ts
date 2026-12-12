"use client";

import type { ConfirmRequest } from "./Confirm";

/**
 * A sheet's close (scrim, Escape, × and Cancel) that asks before it drops what was typed. Not dirty, it closes at once.
 * `confirm` is the sheet's own useConfirm, whose dialog the sheet already renders.
 */
export function useGuardedClose(confirm: { ask: (r: ConfirmRequest) => void }, dirty: boolean, onClose: () => void): () => void {
  return () => (dirty ? confirm.ask({ title: "Discard changes?", body: "What you changed here is not saved.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", onConfirm: onClose }) : onClose());
}
