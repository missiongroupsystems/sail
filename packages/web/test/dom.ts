/**
 * A real DOM (happy-dom) for the tests that render with react-dom and look at what the page does: where the focus
 * went, what was scrolled. Import it first, before React, so react-dom finds `window`. The test runner gives each
 * file its own process. A test may render by itself, or use `mount`, which renders into a fresh container inside
 * `act`; the helpers press, type and choose as a person does.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { after, afterEach } from "node:test";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
// The window's timers would keep the test process alive after the last test: stop them. The window itself stays, so
// work React scheduled outside act() in the last test (a flushSync refusal's passive effects) still finds it.
after(() => (globalThis as unknown as { happyDOM: { abort: () => Promise<void> } }).happyDOM.abort());
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
type Node = import("react").ReactNode;

const mounted = new Set<() => Promise<void>>();
// A test that fails midway still leaves a clean page for the next.
afterEach(async () => {
  for (const unmount of [...mounted]) await unmount();
});

export async function mount(ui: Node) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(ui));
  const unmount = async () => {
    if (!mounted.delete(unmount)) return;
    await act(async () => root.unmount());
    // Overlays (a sheet, a popover) portal to the body and can outlive the root while they animate out: clear them too.
    container.remove();
    for (const el of [...document.body.children]) el.remove();
    // React Aria's overlays lock the page while open: what they set on the root goes with them.
    document.documentElement.removeAttribute("style");
    document.body.removeAttribute("style");
    await settle(10);
  };
  mounted.add(unmount);
  return { container, rerender: (next: Node) => act(async () => root.render(next)), unmount };
}

/** `wait`, failing after `ms` with a message naming `what` it waited for: a broken page fails its test fast rather than hanging the run. */
export function deadline<T>(what: string, wait: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`Gave up after ${ms / 1000} s waiting for ${what}`)), ms)));
  return Promise.race([wait, late]).finally(() => clearTimeout(timer));
}

/** Let pending effects, timers and promises settle. */
export const settle = (ms = 0) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** A control by its accessible name: its aria-label, or the text of the label that names it. */
const byLabel = (label: string, root: ParentNode = document) => {
  const direct = root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (direct) return direct;
  for (const l of root.querySelectorAll("label")) {
    if (l.textContent?.trim() !== label) continue;
    const target = (l.htmlFor && document.getElementById(l.htmlFor)) || (l.id && root.querySelector<HTMLElement>(`[aria-labelledby~="${l.id}"]`));
    if (target) return target;
  }
  throw new Error(`Nothing labelled ${label}`);
};

export function button(name: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name);
  if (!found) throw new Error(`No button ${name}: ${[...root.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent).join(", ")}`);
  return found;
}
export const buttons = (root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "");

export async function press(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await settle();
}

/** Type into a field as React sees it: through the native value setter, then an input event. */
export async function type(label: string, value: string, root: ParentNode = document) {
  const input = byLabel(label, root) as HTMLInputElement | HTMLTextAreaElement;
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The options of the open list box or menu. */
export const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitemradio"], [role="menuitem"]')];

/** Open a select or menu by its trigger and choose the option with this text. */
export async function choose(trigger: HTMLElement, option: string) {
  await press(trigger);
  const found = options().find((o) => o.textContent?.trim() === option);
  if (!found) throw new Error(`No option ${option}: ${options().map((o) => o.textContent).join(", ")}`);
  await press(found);
}

export type Sent = { method: string; path: string; body: unknown };
/**
 * Answer the app's register calls in the test: `answer` gets the method and path (without /api) and returns the JSON
 * data, or undefined for a 404. Every call is kept in the returned list, in order.
 */
export function stubRegister(answer: (method: string, path: string, body: unknown) => unknown): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const text = request.method === "GET" ? "" : await request.text();
    // A body that is not JSON (an image) is kept as its text.
    const body = text ? (/json/.test(request.headers.get("content-type") ?? "json") ? JSON.parse(text) : text) : undefined;
    const path = url.pathname.replace(/^\/api/, "") + url.search;
    sent.push({ method: request.method, path, body });
    const data = answer(request.method, path, body);
    // An answer that is a Response (a refusal with its status) is sent as it is.
    if (data instanceof Response) return data;
    return data === undefined
      ? new Response(JSON.stringify({ error: { code: "not_found", message: `Not stubbed: ${request.method} ${path}` } }), { status: 404, headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return sent;
}
