import { initialIcon } from "@sail/ui/initial-icon";
import { describe, expect, it } from "vitest";
import { brandIcon, iconMetadata, INITIAL_ICON_PATH } from "./icons";

describe("brandIcon", () => {
  it("is a brand's own icon when it names one", () => {
    expect(brandIcon({ name: "Harbour", icon: "/brand.png" })).toBe("/brand.png");
  });
  it("is the brand's initial when it names none, never the sail", () => {
    expect(brandIcon({ name: "Quay" })).toBe(INITIAL_ICON_PATH);
    expect(brandIcon({ name: "Quay", icon: "" })).toBe(INITIAL_ICON_PATH);
    expect(initialIcon("Quay")).toMatch(/>Q<\/text><\/svg>$/);
    expect(initialIcon("Quay")).not.toMatch(/M118 392/);
  });
  it("is none in stock Sail, which keeps the sail", () => {
    expect(brandIcon(undefined)).toBeUndefined();
  });
});

describe("iconMetadata", () => {
  it("names the icon for the tab and the home screen", () => {
    expect(iconMetadata("/brand.png")).toEqual({ icons: { icon: "/brand.png", apple: "/brand.png" } });
    expect(iconMetadata(brandIcon({ name: "Quay" }))).toEqual({ icons: { icon: INITIAL_ICON_PATH, apple: INITIAL_ICON_PATH } });
  });
  it("names none without one, so Sail's own icon file stays", () => {
    expect(iconMetadata(undefined)).toEqual({});
  });
});
