import { describe, expect, it } from "vitest";
import { rowScore } from "./match";

describe("palette matching", () => {
  const clean = { label: "Save a photo without its metadata", text: "Remove metadata from a photo strip EXIF GPS clean", keywords: ["exif", "privacy", "gps", "strip", "scrub"] };

  it("finds a command by the words on its label", () => {
    for (const q of ["save a photo", "without its metadata", "remove metadata", "strip", "exif"]) expect(rowScore(clean, q), q).toBeGreaterThan(0);
  });

  it("finds a row by its label even when the search text words it differently", () => {
    const row = { label: "Turn sources on or off", text: "Sources enable disable" };
    expect(rowScore(row, "turn sources")).toBeGreaterThan(0);
    expect(rowScore(row, "enable")).toBeGreaterThan(0);
    expect(rowScore(row, "zebra")).toBe(0);
  });

  it("matches only the search text when the label is not plain text", () => {
    expect(rowScore({ label: { type: "span" }, text: "Open demo case" }, "demo")).toBeGreaterThan(0);
    expect(rowScore({ label: { type: "span" }, text: "Open demo case" }, "span")).toBe(0);
  });
});
