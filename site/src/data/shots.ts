// Every screenshot the page shows, with its caption (as written for the gallery),
// its alt text and the crops used at each size. Crops are fractions of the full
// 16:10 frame: x, y, w, h.

export type ShotName =
  | "board-far"
  | "board-cards"
  | "search"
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
  search: {
    name: "search",
    caption: "Type one thing you know and Vantage works out what it is before you press Enter. Here an email address lights up the Email tile.",
    alt: "The search hub with ada.quill@example.com typed in and the Email tile lit.",
    crop: { x: 0.13, y: 0.18, w: 0.5, h: 0.68 },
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
    crop: { x: 0.265, y: 0.1, w: 0.47, h: 0.58 },
  },
  settings: {
    name: "settings",
    caption: "The lookup engine runs on this machine, and every lookup can go through a proxy, such as Tor at socks5h://127.0.0.1:9050.",
    alt: "Settings, Engine: the engine is running version 2.0.0 with 22 sources, and the proxy is set to socks5h://127.0.0.1:9050.",
    crop: { x: 0.57, y: 0.16, w: 0.39, h: 0.27 },
  },
  intro: {
    name: "intro",
    caption: "The first-run intro opens with the idea the app is built on: start with one thing you know.",
    alt: "The first-run intro: Start with one thing you know, next to a cluster of 3D tiles with a lit email tile.",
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
  poster: `${import.meta.env.BASE_URL}shots/burst-poster.webp`,
  label: "A recording of a run in Vantage: ada-quill is typed into the search hub, sources answer, results land on the board, then it zooms out.",
  caption: "Recorded in the app against a scripted stand-in for the sources, so every result in it is made up.",
};
