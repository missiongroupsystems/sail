import { flushSync } from "react-dom";
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";

/**
 * The register refuses a change it cannot use with a 400 and a plain message. When the refusal names a field (a
 * validation issue with a `path`, or `details.field`), the message belongs under that field; the whole message is
 * still shown at the foot of the form, so nothing is refused silently.
 */
export type ServerFieldError = { field: string; message: string };

type Issue = { path?: unknown; message?: unknown };

/** Field names the refusal points at, as dotted paths ("components.0.bps"), with a message for each. */
export function serverFieldErrors(error: { message: string; details?: Record<string, unknown> } | null | undefined): ServerFieldError[] {
  if (!error?.details) return [];
  const out: ServerFieldError[] = [];
  const issues = Array.isArray(error.details.issues) ? (error.details.issues as Issue[]) : [];
  issues.forEach((issue, i) => {
    // A path is an array of keys, or (from some registers) already dotted: "components.0.bps".
    const field = Array.isArray(issue.path) ? issue.path.map(String).join(".") : typeof issue.path === "string" ? issue.path : "";
    if (!field) return;
    // The register's own message describes the first issue in plain words, unless it only prefixes the field's name.
    const own = typeof issue.message === "string" ? issue.message : null;
    const message = i === 0 && !(own && error.message.startsWith(`${field}:`)) ? error.message : (own ?? error.message);
    if (!out.some((e) => e.field === field)) out.push({ field, message });
  });
  if (typeof error.details.field === "string" && !out.some((e) => e.field === error.details!.field)) out.push({ field: error.details.field, message: error.message });
  return out;
}

/**
 * Puts each refusal that names one of `fields` under that field of a react-hook-form form. `rename` maps the API's
 * field name to the form's where they differ. Returns how many fields were marked.
 */
export function applyServerErrors<T extends FieldValues>(
  setError: UseFormSetError<T>,
  error: { message: string; details?: Record<string, unknown> } | null | undefined,
  fields: readonly string[],
  rename: Record<string, string> = {},
): number {
  const marked: ServerFieldError[] = [];
  // The marked fields render now, not on React's next pass, so the message is on the page when it is looked for below.
  // Looked for on a later frame, it could still be missing (the frame ran before React rendered), and then nothing
  // brought it into view at all.
  flushSync(() => {
    for (const e of serverFieldErrors(error)) {
      const name = rename[e.field] ?? e.field;
      if (!fields.includes(name)) continue;
      // The first marked field takes the focus, through the ref its form field gives react-hook-form.
      setError(name as Path<T>, { type: "server", message: e.message }, { shouldFocus: marked.length === 0 });
      marked.push({ field: name, message: e.message });
    }
  });
  // The refusal is shown where it was marked, which can be below the fold of a long sheet: bring it into view (A P17).
  const first = marked[0];
  if (first && typeof document !== "undefined") fieldMessage(first.field, first.message)?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "instant" : "smooth" });
  return marked.length;
}

/**
 * The message under the field called `name`, or the field itself. Not the first message in the sheet: that can be an
 * older one on a field above. A field drawn without a `name` (a tax component, a modifier group's options) is found by
 * the message it now shows. Nothing when the field is not on the page (a PIN field hidden while the PIN is kept), so
 * nothing unrelated is scrolled to.
 */
function fieldMessage(name: string, text: string): { scrollIntoView: (options: ScrollIntoViewOptions) => void } | null {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const field = scope.querySelector(`[name="${name.replace(/["\\]/g, "\\$&")}"]`);
  // The nearest box around the field that holds a message is the field's own: anything smaller is inside the field.
  for (let box = field?.parentElement; box && box !== scope; box = box.parentElement) {
    const message = box.querySelector('[slot="errorMessage"]');
    if (message) return message;
  }
  return field ?? [...scope.querySelectorAll('[slot="errorMessage"]')].find((m) => m.textContent === text) ?? null;
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether a refusal is already shown under one of `fields`, so the form's foot need not say it a second time. */
export function onAField(error: { message: string; details?: Record<string, unknown> } | null | undefined, fields: readonly string[], rename: Record<string, string> = {}): boolean {
  return serverFieldErrors(error).some((e) => fields.includes(rename[e.field] ?? e.field));
}
