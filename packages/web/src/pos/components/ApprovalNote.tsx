import { cx } from "@sail/ui";
import { approves } from "../lib/format";

/** Who approves an action above the signed-in role, as quiet text beside or under its button: "A Manager approves". */
export function ApprovalNote({ role, className }: { role: string; className?: string }) {
  return <span data-approval className={cx("text-body text-ink-2", className)}>{approves(role)}</span>;
}
