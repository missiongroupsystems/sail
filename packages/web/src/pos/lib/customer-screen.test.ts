import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { AFTER_PAY_MS, createCustomerScreen, hasCustomerDisplay, NOTHING_OPEN, shownFor, type Shown } from "./customer-screen";

const order = (id: string): Shown => ({ ...NOTHING_OPEN, order_id: id });
const paying = (id: string, tender: string | null = null): Shown => ({ order_id: id, check_id: `bill-${id}`, tender_type_id: tender });
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("the customer sees the order on the order, bill and pay screens, and nothing elsewhere", () => {
  assert.deepEqual(shownFor({ kind: "order", orderId: "a", from: "orders" }, null), order("a"));
  assert.deepEqual(shownFor({ kind: "bill", orderId: "a", from: "orders" }, null), order("a"));
  assert.deepEqual(shownFor({ kind: "pay", orderId: "a", checkId: "bill-a", from: "orders", returnTo: "order" }, "card"), paying("a", "card"));
  for (const kind of ["floor", "orders", "shift"] as const) assert.deepEqual(shownFor({ kind }, "card"), NOTHING_OPEN);
});

test("only a live customer display of this station counts", () => {
  const s = (over: object) => ({ kind: "customer" as const, archived: false, shows_station_id: "pos1", ...over });
  assert.equal(hasCustomerDisplay([s({})], "pos1"), true);
  for (const other of [s({ archived: true }), s({ shows_station_id: "pos2" }), s({ shows_station_id: null }), s({ kind: "pos" })]) assert.equal(hasCustomerDisplay([other], "pos1"), false);
  assert.equal(hasCustomerDisplay(undefined, "pos1"), false);
});

test("quick moves are sent one at a time, and only the latest of those that waited", async () => {
  const sent: (string | null)[] = [];
  let answer: () => void = () => {};
  const screen = createCustomerScreen((s) => (sent.push(s.order_id), new Promise<void>((r) => (answer = r))), () => false);
  screen.show(order("a"));
  screen.show(order("b"));
  screen.show(order("c"));
  assert.deepEqual(sent, ["a"]);
  answer();
  await settle();
  assert.deepEqual(sent, ["a", "c"]);
  answer();
  await settle();
  screen.show(order("c")); // said already
  assert.deepEqual(sent, ["a", "c"]);
});

test("the paid bill stays up a moment when the cashier leaves Pay or the station locks; the next order replaces it at once", async () => {
  const sent: Shown[] = [];
  const screen = createCustomerScreen(async (s) => void sent.push(s), () => false);
  screen.show(paying("a", "card"));
  await settle();
  screen.show(NOTHING_OPEN);
  screen.show(NOTHING_OPEN); // the floor, then the lock
  await settle();
  assert.equal(sent.length, 1);
  mock.timers.tick(AFTER_PAY_MS);
  await settle();
  assert.deepEqual(sent.at(-1), NOTHING_OPEN);

  screen.show(paying("b"));
  await settle();
  screen.show(NOTHING_OPEN);
  screen.show(order("c"));
  await settle();
  assert.deepEqual(sent.at(-1), order("c"));
  mock.timers.tick(AFTER_PAY_MS);
  await settle();
  assert.deepEqual(sent.at(-1), order("c"));
});

test("a call with no answer is made again with what is open by then; a refused one is not", async () => {
  const sent: (string | null)[] = [];
  let down = true;
  const screen = createCustomerScreen(async (s) => {
    sent.push(s.order_id);
    if (down) throw new Error("down");
  }, () => true);
  screen.show(order("a"));
  await settle();
  down = false;
  mock.timers.tick(1_000);
  await settle();
  assert.deepEqual(sent, ["a", "a"]);

  const refused: (string | null)[] = [];
  const other = createCustomerScreen(async (s) => {
    refused.push(s.order_id);
    throw new Error("403");
  }, () => false);
  other.show(order("a"));
  await settle();
  mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(refused, ["a"]);
});

test("a station that has shown the customer nothing has nothing to clear", async () => {
  const sent: Shown[] = [];
  const screen = createCustomerScreen(async (s) => void sent.push(s), () => false);
  screen.clear(); // the page opens on the lock screen: no display, or another tab's order on it
  await settle();
  assert.deepEqual(sent, []);
  screen.show(order("a"));
  await settle();
  screen.clear();
  await settle();
  assert.deepEqual(sent, [order("a"), NOTHING_OPEN]);
  screen.clear();
  await settle();
  assert.equal(sent.length, 2);
});

test("while an order stays open the register hears so every 30 seconds, and no longer once it is left", async () => {
  const sent: [string | null, boolean][] = [];
  const screen = createCustomerScreen(async (s, still) => void sent.push([s.order_id, still]), () => false);
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    await settle();
  };
  screen.show(order("a"));
  await settle();
  await pass(30_000);
  await pass(30_000);
  assert.deepEqual(sent, [["a", false], ["a", true], ["a", true]]);
  screen.show(order("b"));
  await settle();
  await pass(29_000);
  assert.deepEqual(sent.slice(3), [["b", false]]);
  screen.show(NOTHING_OPEN);
  await settle();
  await pass(120_000);
  assert.deepEqual(sent.slice(4), [[null, false]]);
  screen.show(order("c"));
  await settle();
  screen.forget(); // paired to another station
  await pass(120_000);
  assert.deepEqual(sent.slice(5), [["c", false]]);
});

test("an open order the register could not hear about again is still said again after", async () => {
  const sent: [string | null, boolean][] = [];
  let down = false;
  const screen = createCustomerScreen(async (s, still) => {
    sent.push([s.order_id, still]);
    if (down) throw new Error("down");
  }, () => true);
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    await settle();
  };
  screen.show(order("a"));
  await settle();
  down = true;
  await pass(30_000);
  down = false;
  await pass(1_000);
  await pass(30_000);
  assert.deepEqual(sent, [["a", false], ["a", true], ["a", true], ["a", true]]);
});

test("an answer about the station paired before says nothing of the one paired since", async () => {
  const sent: (string | null)[] = [];
  let answer: () => void = () => {};
  const screen = createCustomerScreen((s) => (sent.push(s.order_id), new Promise<void>((r) => (answer = r))), () => false);
  screen.show(order("a"));
  screen.forget();
  screen.show(order("a"));
  answer();
  await settle();
  assert.deepEqual(sent, ["a", "a"]);
});

/** A register that answers, or takes the call and loses the answer. */
function lossy() {
  const sent: [string | null, string | null, boolean][] = [];
  const line = { down: false, displays: 1 };
  const screen = createCustomerScreen(async (s, still) => {
    sent.push([s.order_id, s.check_id, still]);
    if (line.down) throw new Error("no answer");
    return line.displays;
  }, () => true);
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    await settle();
  };
  return { sent, line, screen, pass };
}

test("an order whose answer was lost may be on the display: leaving it is said, though nothing was open before", async () => {
  const { sent, line, screen, pass } = lossy();
  screen.show(NOTHING_OPEN);
  await settle();
  line.down = true;
  screen.show(order("a"));
  await settle();
  line.down = false;
  screen.show(NOTHING_OPEN);
  await pass(0);
  assert.deepEqual(sent.at(-1), [null, null, false]);
});

test("back on an order after Pay went unanswered, it is said again and goes on being said", async () => {
  const { sent, line, screen, pass } = lossy();
  screen.show(order("a"));
  await settle();
  line.down = true;
  screen.show(paying("a"));
  await settle();
  line.down = false;
  screen.show(order("a"));
  await settle();
  await pass(30_000);
  assert.deepEqual(sent.slice(2), [["a", null, false], ["a", null, true]]);
});

test("a bill left and opened again at once goes on being said", async () => {
  const { sent, screen, pass } = lossy();
  screen.show(paying("a"));
  await settle();
  await pass(29_000);
  screen.show(NOTHING_OPEN);
  await pass(2_000); // the repeat falls due while the paid bill is kept up
  screen.show(paying("a"));
  await settle();
  await pass(30_000);
  assert.deepEqual(sent, [["a", "bill-a", false], ["a", "bill-a", true]]);
});

test("an order the register keeps nothing of, as no display showed it, is said in full the next time", async () => {
  const { sent, line, screen, pass } = lossy();
  screen.show(order("a"));
  await settle();
  line.displays = 0;
  await pass(30_000);
  line.displays = 1;
  await pass(30_000);
  await pass(30_000);
  assert.deepEqual(sent.map(([, , still]) => still), [false, true, false, true]);
});
