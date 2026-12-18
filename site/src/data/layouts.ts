// Hand-placed coordinates for the hero board and the Read figure, keyed by the
// demo case's labels. Re-check them if the demo case changes.

import type { InputType } from "./sources";

export type LabelPlace = "above" | "below" | "none";

export interface Spot {
  x: number;
  y: number;
  label?: LabelPlace;
}

export interface Preset {
  name: "desktop" | "mobile";
  /** design box */
  w: number;
  h: number;
  tile: number;
  seedTile: number;
  /** label size in design pixels */
  labelSize: number;
  hub: { x: number; y: number; core: number; tile: number; tiles: Record<InputType, Spot> };
  tiles: Record<string, Spot>;
  pill: { x: number; y: number; w: number; h: number };
  helperY: number;
  /** where the "Demo case" chip's top-left corner sits, in design pixels (the chip itself is not scaled) */
  chip: { x: number; y: number };
}

export const DESKTOP: Preset = {
  name: "desktop",
  w: 880,
  h: 574,
  // sized so that at 1440 wide (a scale of about 0.93) tiles are 46px and labels 13px
  tile: 50,
  seedTile: 64,
  labelSize: 14,
  hub: {
    x: 440,
    y: 250,
    core: 100,
    tile: 50,
    // the app's SearchHub offsets, at 0.72
    tiles: {
      username: { x: 312, y: 142, label: "above" },
      name: { x: 568, y: 142, label: "above" },
      email: { x: 224, y: 213, label: "below" },
      phone: { x: 656, y: 213, label: "below" },
      discord: { x: 224, y: 293, label: "below" },
      domain: { x: 656, y: 293, label: "below" },
      crypto: { x: 312, y: 358, label: "below" },
      ip: { x: 568, y: 358, label: "below" },
    },
  },
  tiles: {
    "ada-quill": { x: 230, y: 250 },
    Reddit: { x: 92, y: 196 },
    Mastodon: { x: 92, y: 300 },
    Keybase: { x: 150, y: 384 },
    "Chess.com": { x: 268, y: 396 },
    Codeberg: { x: 330, y: 142 },
    Strava: { x: 376, y: 354 },
    GitHub: { x: 392, y: 250 },
    "Photo GPS: Colombo": { x: 196, y: 110 },
    "Ada Quill": { x: 548, y: 192 },
    adaquill: { x: 500, y: 80 },
    "Northwind Labs": { x: 640, y: 66, label: "above" },
    "Berlin, Germany": { x: 706, y: 152 },
    "quill.example": { x: 560, y: 300 },
    "203.0.113.42": { x: 700, y: 300 },
    "3 open ports": { x: 820, y: 258 },
    "ada.quill@example.com": { x: 508, y: 398 },
    ExampleShop: { x: 686, y: 404 },
  },
  pill: { x: 160, y: 484, w: 560, h: 50 },
  helperY: 550,
  // clear of the end of the headline's first line, which reaches toward the board
  chip: { x: 72, y: 6 },
};

export const MOBILE: Preset = {
  name: "mobile",
  w: 340,
  h: 690,
  tile: 34,
  seedTile: 46,
  labelSize: 11,
  // the hub waits at the top of the board, so a phone's first screen shows it,
  // right under the chip; the lens folds into the seed just above it
  hub: {
    x: 170,
    y: 150,
    core: 72,
    tile: 38,
    tiles: {
      username: { x: 90, y: 62, label: "above" },
      name: { x: 250, y: 62, label: "above" },
      email: { x: 35, y: 127, label: "below" },
      phone: { x: 305, y: 127, label: "below" },
      discord: { x: 35, y: 197, label: "below" },
      domain: { x: 305, y: 197, label: "below" },
      crypto: { x: 90, y: 248, label: "below" },
      ip: { x: 250, y: 248, label: "below" },
    },
  },
  tiles: {
    "Photo GPS: Colombo": { x: 170, y: 40, label: "above" },
    "ada-quill": { x: 170, y: 130 },
    Reddit: { x: 66, y: 94, label: "none" },
    Mastodon: { x: 54, y: 150, label: "none" },
    Keybase: { x: 84, y: 204, label: "none" },
    Codeberg: { x: 274, y: 94, label: "none" },
    "Chess.com": { x: 286, y: 150, label: "none" },
    Strava: { x: 256, y: 204, label: "none" },
    GitHub: { x: 170, y: 236 },
    "Ada Quill": { x: 60, y: 318 },
    adaquill: { x: 30, y: 400, label: "none" },
    "Northwind Labs": { x: 80, y: 410, label: "none" },
    "Berlin, Germany": { x: 130, y: 400, label: "none" },
    "quill.example": { x: 280, y: 318 },
    "203.0.113.42": { x: 280, y: 400 },
    "3 open ports": { x: 280, y: 482 },
    "ada.quill@example.com": { x: 170, y: 440 },
    ExampleShop: { x: 170, y: 520 },
  },
  pill: { x: 0, y: 566, w: 340, h: 44 },
  helperY: 624,
  chip: { x: 0, y: -8 },
};

/**
 * The Read figure: cards drawn the way the board draws them up close. Columns
 * sit 320px apart, so every wire runs at least 48px between its cards and its
 * joint is clear of both (Read.tsx checks this in development).
 */
export const READ_FIGURE = {
  w: 1240,
  h: 600,
  cards: {
    "ada-quill": { x: 140, y: 300 },
    Reddit: { x: 140, y: 96 },
    GitHub: { x: 450, y: 300 },
    "Ada Quill": { x: 770, y: 184 },
    adaquill: { x: 1090, y: 84 },
    "ada.quill@example.com": { x: 770, y: 430 },
    ExampleShop: { x: 1090, y: 520 },
  } as Record<string, { x: number; y: number }>,
  links: [
    ["ada-quill", "Reddit"],
    ["ada-quill", "GitHub"],
    ["GitHub", "Ada Quill"],
    ["GitHub", "ada.quill@example.com"],
    ["Ada Quill", "adaquill"],
    ["ada.quill@example.com", "ExampleShop"],
  ] as [string, string][],
};
