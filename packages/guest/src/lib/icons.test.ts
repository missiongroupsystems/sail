import { describe, expect, it } from "vitest";
import { iconMetadata } from "./icons";

describe("iconMetadata", () => {
  it("names a brand's icon for the tab and the home screen", () => {
    expect(iconMetadata("/brand.png")).toEqual({ icons: { icon: "/brand.png", apple: "/brand.png" } });
  });
  it("names none without one, so Sail's own icon file stays", () => {
    expect(iconMetadata(undefined)).toEqual({});
    expect(iconMetadata("")).toEqual({});
  });
});
