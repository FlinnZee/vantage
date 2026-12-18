// Every screenshot the page shows, with its caption (as written for the gallery),
// its alt text and the crops used at each size. Crops are fractions of the full
// 16:10 frame: x, y, w, h.

export type ShotName =
  | "board-far"
  | "board-cards"
  | "profile"
  | "globe"
  | "timeline"
  | "table"
  | "findings"
  | "palette"
  | "settings"
  | "intro"
  | "report";

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Shot {
  name: ShotName;
  caption: string;
  alt: string;
  crop?: Crop;
  /** 4:5 crop for phones */
  mobile?: Crop;
}

export const FULL: Crop = { x: 0, y: 0, w: 1, h: 1 };

export const SHOTS: Record<ShotName, Shot> = {
  "board-far": {
    name: "board-far",
    caption: "Zoomed out, the demo case reads as a map of tiles: the searched username in mint, and the results with findings in orange and yellow.",
    alt: "The Vantage board zoomed out on the demo case: 18 results as tiles around the searched username, with findings in orange and yellow.",
    mobile: { x: 0.02, y: 0.12, w: 0.42, h: 0.84 },
  },
  "board-cards": {
    name: "board-cards",
    caption: "Up close, each result is a card showing its type, confidence and sources. Ada Quill is selected, and the Details panel shows where she was found.",
    alt: "The Vantage board zoomed in on the demo case: cards with type, confidence and sources, with Ada Quill selected and her details in the side panel.",
    mobile: { x: 0.2, y: 0.1, w: 0.42, h: 0.84 },
  },
  profile: {
    name: "profile",
    caption: "The Profile view turns the results into a dossier: name, organisation, places, how sure each result is, and what to check next.",
    alt: "The Profile view: Ada Quill, Northwind Labs, Berlin, a confidence bar for the 18 results, and counts of accounts, emails, places and findings.",
    mobile: { x: 0.0, y: 0.08, w: 0.42, h: 0.84 },
  },
  globe: {
    name: "globe",
    caption: "The places in the case sit on a dot-matrix globe. The photo's GPS position in Colombo is selected, next to the places list.",
    alt: "The Globe view: a dot-matrix earth with the photo's GPS position in Colombo selected, next to the places list.",
    mobile: { x: 0.32, y: 0.08, w: 0.42, h: 0.84 },
  },
  timeline: {
    name: "timeline",
    caption: "Every dated trace on one line, from the domain registration in 2015 to the photo taken in 2024, with the ExampleShop breach selected.",
    alt: "The Timeline view: dated traces from 2015 to 2024, with the ExampleShop breach of 17 September 2021 selected.",
    mobile: { x: 0.3, y: 0.1, w: 0.42, h: 0.84 },
  },
  table: {
    name: "table",
    caption: "The Table view lists all 18 results with their confidence, findings and the source that found each one, ready to filter or export as CSV.",
    alt: "The Table view: all 18 results with type, label, value, confidence, sources, findings, depth and the source that found each one.",
    mobile: { x: 0.0, y: 0.08, w: 0.42, h: 0.84 },
  },
  findings: {
    name: "findings",
    caption: "The Findings tab sorts what needs a look by severity, from the 2021 breach to the open ports on 203.0.113.42, and links each one to the result it belongs to.",
    alt: "The Findings tab: three high and two medium findings, each linked to its result.",
    crop: { x: 0.76, y: 0.045, w: 0.235, h: 0.795 },
  },
  palette: {
    name: "palette",
    caption: "Ctrl K searches the case and the commands at once. Typing quill finds the domain, the username, the person and the email.",
    alt: "The command palette with quill typed, listing the matching domain, usernames, person and email.",
    // the palette over the dimmed board, so it reads as the app at about its own scale
    crop: { x: 0.155, y: 0.07, w: 0.635, h: 0.65 },
    // phones: the list of matches alone
    mobile: { x: 0.272, y: 0.105, w: 0.29, h: 0.565 },
  },
  settings: {
    name: "settings",
    caption: "The lookup engine runs on this machine, and every lookup can go through a proxy, such as Tor at socks5h://127.0.0.1:9050.",
    alt: "Settings, Engine: the engine is running version 2.0.0 with 22 sources, and the proxy is set to socks5h://127.0.0.1:9050.",
    // the whole Settings sheet down to the end of the Proxy group: shown at about the app's own scale, it reads as a window
    crop: { x: 0.368, y: 0.011, w: 0.627, h: 0.434 },
    // phones: the engine's status and the proxy alone, at a scale a phone can read
    mobile: { x: 0.572, y: 0.155, w: 0.388, h: 0.292 },
  },
  intro: {
    name: "intro",
    caption: "The first run opens on the app's own 3D tiles, every kind of input wired to the email at the centre, before the guided tour and the demo case.",
    alt: "The first-run intro: a cluster of 3D tiles wired together, with the email tile lit at the centre.",
    crop: { x: 0.445, y: 0.17, w: 0.55, h: 0.64 },
  },
  report: {
    name: "report",
    caption: "Export writes the whole case to one self-contained HTML report, with the counts, a plain summary and every finding.",
    alt: "The top of an exported HTML report for Demo: ada-quill, with 18 results, 5 findings, 8 sources, 3 places, 10 dated events and a summary.",
    crop: { x: 0.18, y: 0.03, w: 0.64, h: 0.79 },
  },
};

/** URL of a still in public/shots, at 1440 or 2880 pixels wide. */
export function shotUrl(name: ShotName, width: 1440 | 2880): string {
  return `${import.meta.env.BASE_URL}shots/${name}-${width}.webp`;
}

export const VIDEO = {
  webm: `${import.meta.env.BASE_URL}shots/burst.webm`,
  mp4: `${import.meta.env.BASE_URL}shots/burst.mp4`,
  /** the settled board at the end of the run, zoomed out */
  poster: `${import.meta.env.BASE_URL}shots/burst-poster.webp`,
  /** seconds in: the first play skips the typing and starts as the results land */
  start: 3,
  /**
   * The app window below its toolbar: the toolbar's run strip still counts a
   * result once per batch that re-sends it, so it would read more results than
   * the inspector beside it. The frame shows the recording whole, on the app's ground.
   */
  width: 1440,
  height: 822,
  label: "A recording of a run in Vantage: ada-quill is typed into the search hub, sources answer, results land on the board, then it zooms out.",
  caption: "Recorded in the app against a scripted stand-in for the sources, so every result in it is made up.",
};
