import { mount } from "../../../test/dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { act } from "react";
import { useIdleLock, useStationIdleLock } from "./device";

/**
 * The inactivity lock: not active, it neither warns nor locks, and it starts from zero when active again. A card
 * payment waiting on the terminal pauses the station's own timer, but only up to the register's idle limit.
 */

beforeEach(() => mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 }));
afterEach(() => mock.timers.reset());

let state: { warning: boolean; secondsLeft: number } = { warning: false, secondsLeft: 0 };
let locks = 0;
function Idle({ active, seconds }: { active: boolean; seconds: number }) {
  state = useIdleLock(active, seconds, () => locks++);
  return null;
}
function Station({ waiting, station, register }: { waiting: boolean; station: number | null; register: number }) {
  state = useStationIdleLock(waiting, station, register, () => locks++);
  return null;
}
const wait = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    await act(async () => mock.timers.tick(1000));
  }
};
beforeEach(() => {
  locks = 0;
});

test("not active: no warning and no lock, however long", async () => {
  await mount(<Idle active={false} seconds={30} />);
  await wait(60);
  assert.equal(state.warning, false);
  assert.equal(locks, 0);
});

test("active again: the timer starts from zero", async () => {
  const { rerender } = await mount(<Idle active seconds={30} />);
  await wait(25);
  assert.equal(state.warning, true);
  await rerender(<Idle active={false} seconds={30} />);
  await wait(60);
  await rerender(<Idle active seconds={30} />);
  assert.equal(state.warning, false);
  await wait(19);
  assert.equal(state.warning, false);
  assert.equal(locks, 0);
  await wait(11);
  assert.equal(locks, 1);
});

test("a card payment on the terminal pauses the station's timer", async () => {
  await mount(<Station waiting station={30} register={900} />);
  await wait(60);
  assert.equal(locks, 0);
});

test("a payment left pending still locks at the register's idle limit", async () => {
  await mount(<Station waiting station={30} register={120} />);
  await wait(119);
  assert.equal(locks, 0);
  await wait(1);
  assert.equal(locks, 1);
});
