import { mount } from "../../test/dom";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CustomerScreen } from "./api";

const { act } = await import("react");
const { useCustomerDisplayStore } = await import("./state");
const { default: CustomerApp } = await import("./CustomerApp");

/** The register as the display reaches it: the network alone is made up, everything on this side of it is the app's own. */
const order = { id: "o1", order_no: "T-101", order_type: "takeaway", bill_label: null, item_count: 1, lines: [{ id: "l1", name: "Kaya toast", quantity: 1, share: null, modifiers: [], amount: 4000 }], subtotal: 4000, adjustments: [], tax_mode: "inclusive", taxes: [], total: 4000, due: 4000 };
const OPEN = { state: "order", order, payment: null, paid: null } as unknown as CustomerScreen;
const PAID = { state: "paid", order: { ...order, due: 0 }, payment: null, paid: { payments: [{ tender: "Cash", amount: 4000 }], change: 0 } } as unknown as CustomerScreen;
const WAITING = { state: "waiting", order: null, payment: null, paid: null } as unknown as CustomerScreen;
const SETTINGS = { outlet_name: "Outlet", brand: { name: "Brand", logo_url: null, accent_color: null, background_color: null }, shows_station: true, menu: [], payment_image: null, locale: { currency: "SGD", currency_exponent: 2, locale: "en-SG", timezone: "Asia/Singapore" } };

const register = { up: true, reads: true, now: OPEN, answersIn: 0, drop: () => {} };
/** How far the device's clock has been put back. Its timers run on regardless, as on a real device. */
let clockBack = 0;
const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
const hang = (signal?: AbortSignal | null) => new Promise<never>((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));

/** The app on a made-up clock. It comes off the page before the real clock is back, so none of its timers are left. */
const onScreen = (name: string, now: CustomerScreen, body: (container: HTMLElement) => Promise<void>) =>
  test(name, async () => {
    startRegister(now);
    const { container, unmount } = await mount(<CustomerApp />);
    try {
      await body(container);
    } finally {
      mock.timers.reset();
      await unmount();
    }
  });

function startRegister(now: CustomerScreen) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-30T04:00:00Z") });
  const time = Date.now;
  Date.now = () => time() - clockBack;
  clockBack = 0;
  Object.assign(register, { up: true, reads: true, now, answersIn: 0 });
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    if (!register.up) throw new TypeError("Failed to fetch");
    if (url.endsWith("/stream")) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("event: hello\ndata: {}\n\n"));
          register.drop = () => c.error(new Error("dropped"));
        },
      });
      return new Response(body, { status: 200 });
    }
    if (!register.reads) return hang(init?.signal);
    if (url.endsWith("/settings")) return json(SETTINGS);
    const { answersIn } = register;
    if (answersIn) await new Promise((r) => setTimeout(r, answersIn));
    return json(register.now);
  }) as typeof fetch;
  useCustomerDisplayStore.setState({ token: "t", station: { id: "s", outlet_id: "o", name: "Screen" } });
}

/** Lets time pass, a tenth of a second at a time, and gives what the screen read at each. */
async function pass(container: HTMLElement, ms: number): Promise<string[]> {
  const seen: string[] = [];
  for (let t = 0; t < ms; t += 100) {
    await act(async () => {
      mock.timers.tick(100);
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    });
    seen.push(container.textContent ?? "");
  }
  return seen;
}
const OLD_ORDER = /T-101|Kaya toast|40\.00/;

for (const [what, before] of [["open", OPEN], ["paid", PAID]] as const)
  onScreen(`back after a lost connection, an order ${what} before it is not shown again to the next customer`, before, async (container) => {
    assert.match((await pass(container, 1_000)).at(-1)!, OLD_ORDER);
    register.up = false;
    register.drop();
    assert.match((await pass(container, 6_000)).at(-1)!, /check your order with the cashier/);
    // The cashier has moved on, and the register takes a moment to say so.
    Object.assign(register, { up: true, now: WAITING, answersIn: 2_000 });
    const seen = await pass(container, 12_000);
    assert.deepEqual(seen.filter((s) => OLD_ORDER.test(s)), []);
    assert.match(seen.at(-1)!, /Good to see you/);
  });

onScreen("a short break in the connection leaves the order on screen", OPEN, async (container) => {
  await pass(container, 1_000);
  register.drop();
  for (const s of await pass(container, 5_000)) assert.match(s, OLD_ORDER);
});

onScreen("a connection that dies without saying so takes the amount off the screen within half a minute", OPEN, async (container) => {
  await pass(container, 1_000);
  register.reads = false; // the stream stays open and silent, and nothing else is answered
  const seen = await pass(container, 30_000);
  assert.match(seen.at(-1)!, /check your order with the cashier/);
  assert.doesNotMatch(seen.at(-1)!, OLD_ORDER);
});

onScreen("a device clock put back does not cut the screen off, nor let an old order through", OPEN, async (container) => {
  await pass(container, 1_000);
  clockBack += 3_600_000;
  for (const s of await pass(container, 15_000)) assert.match(s, OLD_ORDER);
  register.up = false;
  register.drop();
  await pass(container, 6_000);
  clockBack += 3_600_000;
  Object.assign(register, { up: true, now: WAITING, answersIn: 2_000 });
  const seen = await pass(container, 12_000);
  assert.deepEqual(seen.filter((s) => OLD_ORDER.test(s)), []);
  assert.match(seen.at(-1)!, /Good to see you/);
});
