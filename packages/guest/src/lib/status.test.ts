import { describe, expect, it } from "vitest";
import { lineStatusLabel, lineStatusTone, nothingToPay, roundRemoved, roundStage, shownStatus, showsPayPrompt } from "./status";

describe("roundStage", () => {
  it("keeps round 2 Preparing while the order is ready from round 1's bump (final2 C-1)", () => {
    const order = { status: "ready" as const };
    expect(roundStage({ status: "fired", kitchen_done: true }, order)).toBe("done");
    expect(roundStage({ status: "fired", kitchen_done: false }, order)).toBe("preparing");
    expect(roundStage({ status: "accepted", kitchen_done: false }, order)).toBe("accepted");
  });

  it("is Ready by the round's own bump, or once the order is completed", () => {
    expect(roundStage({ status: "fired", kitchen_done: true }, { status: "fired" })).toBe("done");
    expect(roundStage({ status: "fired", kitchen_done: false }, { status: "completed" })).toBe("done");
    expect(roundStage({ status: "fired", kitchen_done: false }, { status: "fired" })).toBe("preparing");
  });

  it("shows Sent while waiting and Not accepted when rejected, whatever the order says", () => {
    expect(roundStage({ status: "pending" }, { status: "ready" })).toBe("sent");
    expect(roundStage({ status: "rejected" }, { status: "completed" })).toBe("rejected");
  });
});

describe("line status", () => {
  it("labels round 2's sent line Preparing on a ready order until its own ticket is bumped", () => {
    const order = { status: "ready" as const };
    expect(lineStatusLabel({ status: "fired", kitchen_done: false }, order)).toBe("Preparing");
    expect(lineStatusTone({ status: "fired", kitchen_done: false }, order)).toBe("sent");
    expect(lineStatusLabel({ status: "fired", kitchen_done: true }, order)).toBe("Ready");
    expect(lineStatusTone({ status: "fired", kitchen_done: true }, order)).toBe("paid");
    expect(lineStatusLabel({ status: "fired" }, { status: "completed" })).toBe("Ready");
  });
});

describe("a held line", () => {
  const rounds = [
    { id: "waiting", status: "pending" as const },
    { id: "taken", status: "fired" as const },
    { id: "kept", status: "accepted" as const },
  ];
  const label = (round_id: string | null) => lineStatusLabel({ status: shownStatus({ status: "held", round_id }, rounds) }, { status: "fired" });

  it("waits for staff only while its round does", () => {
    expect(shownStatus({ status: "held", round_id: "waiting" }, rounds)).toBe("held");
    expect(label("waiting")).toBe("Waiting to be confirmed");
  });

  it("reads as accepted and not yet sent once staff took its round and kept it for a later course", () => {
    expect(shownStatus({ status: "held", round_id: "taken" }, rounds)).toBe("pending");
    expect(label("taken")).toBe("Confirmed");
    expect(label("kept")).toBe("Confirmed");
    expect(lineStatusTone({ status: shownStatus({ status: "held", round_id: "taken" }, rounds) }, { status: "fired" })).toBe("seated");
  });

  it("held by staff, in no guest round, is accepted too", () => {
    expect(label(null)).toBe("Confirmed");
  });

  it("leaves every other status as the register gives it", () => {
    for (const status of ["pending", "fired", "voided"] as const) expect(shownStatus({ status, round_id: "waiting" }, rounds)).toBe(status);
  });
});

describe("a round accepted with a later course held", () => {
  it("is not Ready while the register says something of it is still to send", () => {
    // The register's kitchen_done stays false while a line of the round is held; the phone follows it.
    expect(roundStage({ status: "fired", kitchen_done: false }, { status: "ready" })).toBe("preparing");
    expect(roundStage({ status: "accepted", kitchen_done: false }, { status: "open" })).toBe("accepted");
  });
});

describe("roundRemoved", () => {
  const view = { lines: [{ id: "a" }, { id: "b" }] } as Parameters<typeof roundRemoved>[1];
  it("is a round staff took whose every line the register left out as voided (T10 B1)", () => {
    expect(roundRemoved({ status: "accepted", line_ids: ["x"] }, view)).toBe(true);
    expect(roundRemoved({ status: "fired", line_ids: ["x", "y"] }, view)).toBe(true);
  });
  it("is not a round with a line left, a waiting or turned-down round, or a view not read yet", () => {
    expect(roundRemoved({ status: "accepted", line_ids: ["a", "x"] }, view)).toBe(false);
    expect(roundRemoved({ status: "pending", line_ids: ["x"] }, view)).toBe(false);
    expect(roundRemoved({ status: "rejected", line_ids: ["x"] }, view)).toBe(false);
    expect(roundRemoved({ status: "accepted", line_ids: ["x"] }, null)).toBe(false);
  });
});

describe("nothingToPay", () => {
  const order = { id: "o", order_no: "12", status: "open" as const, opened_at: "2026-01-01T00:00:00Z", bill_requested: false };
  const totals = (total: number) => ({ tax_mode: "inclusive", subtotal: total, adjustments: [], taxes: [], total });
  const accepted = { id: "r", status: "accepted", line_ids: ["l"] } as never;
  const view = (over: object) => ({ order, lines: [], rounds: [accepted], totals: totals(0), ...over }) as never;

  it("is true when staff removed every item, the order is open and the register says nothing is due", () => {
    expect(nothingToPay(view({}))).toBe(true);
  });
  it("leaves the pay prompt when the register's total is not zero, or there are no totals", () => {
    expect(nothingToPay(view({ totals: totals(450) }))).toBe(false);
    expect(nothingToPay(view({ totals: null }))).toBe(false);
  });
  it("leaves the pay prompt before anything is ordered, while a round waits, or while a line is on the order", () => {
    expect(nothingToPay(view({ rounds: [] }))).toBe(false);
    expect(nothingToPay(view({ rounds: [{ id: "r", status: "pending", line_ids: [] }] }))).toBe(false);
    expect(nothingToPay(view({ lines: [{ id: "l", status: "fired" }] }))).toBe(false);
  });
  it("says nothing once the order is closed", () => {
    expect(nothingToPay(view({ order: { ...order, status: "completed" } }))).toBe(false);
    expect(nothingToPay(view({ order: null }))).toBe(false);
  });
});

describe("showsPayPrompt", () => {
  const order = { id: "o", order_no: "12", status: "open" as const, opened_at: "2026-01-01T00:00:00Z", bill_requested: false };
  const line = (status: string) => ({ id: "l", status, round_id: "r" });
  const view = (over: object) => ({ order, lines: [line("fired")], rounds: [{ id: "r", status: "accepted", line_ids: ["l"] }], ...over }) as never;

  it("is hidden when nothing has been ordered", () => {
    expect(showsPayPrompt({ order: null, lines: [], rounds: [] } as never)).toBe(false);
    expect(showsPayPrompt(view({ lines: [], rounds: [] }))).toBe(false);
    expect(showsPayPrompt(null)).toBe(false);
  });
  it("is hidden while the only round still waits for staff", () => {
    expect(showsPayPrompt(view({ lines: [line("held")], rounds: [{ id: "r", status: "pending", line_ids: ["l"] }] }))).toBe(false);
  });
  it("shows once something is on the bill", () => {
    expect(showsPayPrompt(view({}))).toBe(true);
  });
  it("is hidden once the bill is requested", () => {
    expect(showsPayPrompt(view({ order: { ...order, bill_requested: true } }))).toBe(false);
  });
  it("is hidden once every item is removed or the order is closed", () => {
    expect(showsPayPrompt(view({ lines: [line("voided")] }))).toBe(false);
    expect(showsPayPrompt(view({ order: { ...order, status: "cancelled" } }))).toBe(false);
    expect(showsPayPrompt(view({ order: { ...order, status: "completed" } }))).toBe(false);
  });
});
