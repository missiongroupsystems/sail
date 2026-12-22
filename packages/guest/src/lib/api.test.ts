import { describe, expect, it } from "vitest";
import { ApiError } from "./api";

describe("ApiError.from without a message from the server", () => {
  it("says something went wrong at the restaurant, for a 5xx and a 4xx alike", () => {
    expect(ApiError.from(503, "").message).toBe("Something went wrong at the restaurant (error 503)");
    expect(ApiError.from(422, null).message).toBe("Something went wrong at the restaurant (error 422)");
    expect(ApiError.from(422, null).remedy).toBe("Try again.");
  });

  it("shows the server's own message when there is one", () => {
    expect(ApiError.from(409, { code: "state_conflict", message: "The table is closed" }).message).toBe("The table is closed");
  });
});
