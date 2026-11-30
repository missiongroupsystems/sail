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
  // Set inside the flushSync callback; the cast keeps TypeScript from narrowing it to null after it.
  let focused = null as { el: Element; name: string } | null;
  // The marked fields render now, not on React's next pass, so the message is on the page when it is looked for below.
  // Looked for on a later frame, it could still be missing (the frame ran before React rendered), and then nothing
  // brought it into view at all.
  flushSync(() => {
    for (const e of serverFieldErrors(error)) {
      const name = rename[e.field] ?? e.field;
      if (!fields.includes(name)) continue;
      // The first marked field that can take the focus takes it, through the ref its form field gives react-hook-form.
      // Fields with no ref cannot, and the next refused field is offered it: those drawn without a name inside one
      // controller (a tax class's `components.N.bps`, a modifier group's options) and controllers that pass no ref on
      // (tags, attached modifier groups). A field whose form is no longer on the page cannot either.
      const before = typeof document === "undefined" ? null : document.activeElement;
      setError(name as Path<T>, { type: "server", message: e.message }, { shouldFocus: !focused });
      const el = focused ? null : tookFocus(before, name);
      if (el) focused = { el, name };
      marked.push({ field: name, message: e.message });
    }
  });
  // The refusal is shown where it was marked, which can be below the fold of a long sheet: bring it into view (A P17).
  // The field that took the focus is the one brought into view; with none, the first refused message on the page.
  if (marked.length === 0 || typeof document === "undefined") return marked.length;
  const target = focused ? ownMessage(focused.el, focused.name) : marked.map((m) => shownMessage(m.message)).find(Boolean);
  target?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  return marked.length;
}

/**
 * The element `setError` just focused for the field called `name`, or null when the focus did not move: the field has
 * no ref, or its form is gone (a sheet closed before the refusal arrived), so another dialog that happens to have a
 * field of that name is never scrolled. A field that already had the focus (Enter pressed in it) counts as focused.
 */
function tookFocus(before: Element | null, name: string): Element | null {
  const now = document.activeElement;
  if (!now || now === document.body || !now.isConnected) return null;
  return now !== before || now.getAttribute("name") === name ? now : null;
}

/**
 * The message under the field `el` (called `name`), or the field itself when it draws none (a switch, a controller
 * that takes no message). Only the field's own box is searched: the climb stops below the first box that holds another
 * named field (the two-column grid of prices, the sheet), so an older message on a sibling is never the one shown.
 */
function ownMessage(el: Element, name: string): Element {
  let box = el;
  for (let up = el.parentElement; up && !up.matches('form, [role="dialog"], body'); up = up.parentElement) {
    if ([...up.querySelectorAll("[name]")].some((c) => c.getAttribute("name") !== name)) break;
    box = up;
  }
  return box.querySelector('[slot="errorMessage"]') ?? el;
}

/** A message showing `text` (a field drawn without a name is found by the message it now shows), or none. */
function shownMessage(text: string): Element | undefined {
  return [...document.querySelectorAll('[slot="errorMessage"]')].find((m) => m.textContent === text);
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether a refusal is already shown under one of `fields`, so the form's foot need not say it a second time. */
export function onAField(error: { message: string; details?: Record<string, unknown> } | null | undefined, fields: readonly string[], rename: Record<string, string> = {}): boolean {
  return serverFieldErrors(error).some((e) => fields.includes(rename[e.field] ?? e.field));
}
