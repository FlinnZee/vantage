// The hero run: the demo case replayed in the browser, about 3.6 seconds, once
// per page load. Nothing is looked up. Times are in milliseconds from the start.

export type JointState = "idle" | "running" | "done";

/** The eight sources that produced the demo case's results and findings, in answer order. */
export const RUN_SOURCES: { name: string; answer: string }[] = [
  { name: "Username footprint", answer: "7 accounts" },
  { name: "GitHub profile", answer: "4 results" },
  { name: "GitHub commits", answer: "1 email" },
  { name: "Name permutations", answer: "1 guess, made offline" },
  { name: "XposedOrNot breaches", answer: "1 breach" },
  { name: "Mail security", answer: "1 finding on quill.example" },
  { name: "DNS records", answer: "1 address" },
  { name: "Shodan InternetDB", answer: "1 exposed service, 2 findings" },
];

/** Not a source: a photo dropped on the board, whose EXIF is read on this computer. It has the last joint. */
export const RUN_PHOTO = { name: "A photo dropped on the board", answer: "1 place, 1 finding, read on this computer" };

export const TYPED = "ada-quill";

/** Results in landing order, with the time each leaves its parent. The seed comes first. */
export const LANDINGS: { label: string; at: number; drop?: boolean }[] = [
  { label: "ada-quill", at: 1300 },
  { label: "GitHub", at: 1350 },
  { label: "Mastodon", at: 1395 },
  { label: "Reddit", at: 1440 },
  { label: "Keybase", at: 1485 },
  { label: "Codeberg", at: 1530 },
  { label: "Chess.com", at: 1575 },
  { label: "Strava", at: 1620 },
  { label: "Ada Quill", at: 1800 },
  { label: "quill.example", at: 1860 },
  { label: "Northwind Labs", at: 1950 },
  { label: "Berlin, Germany", at: 1995 },
  { label: "ada.quill@example.com", at: 2050 },
  { label: "adaquill", at: 2270 },
  { label: "ExampleShop", at: 2450 },
  { label: "203.0.113.42", at: 2600 },
  { label: "3 open ports", at: 2800 },
  { label: "Photo GPS: Colombo", at: 2990, drop: true },
];

/** When each strip joint starts running and when it is done: the eight sources, then the photo. */
export const JOINT_TIMES: [start: number, done: number][] = [
  [1250, 1800],
  [1500, 2150],
  [1500, 2050],
  [2150, 2300],
  [2250, 2450],
  [2250, 2550],
  [2250, 2600],
  [2600, 2800],
  [2950, 3100],
];

export const T = {
  /** the hub assembles before anything types: every step of the run waits this long */
  leadIn: 450,
  typeStart: 250,
  charMs: 50,
  jitterMs: 12,
  /** after this many characters the input reads as a username */
  detectAfter: 2,
  enter: 850,
  launch: 950,
  /** quill.example turns medium when Mail security answers */
  quillFinding: 2550,
  end: 3150,
} as const;

/** A small seeded generator, so the typing rhythm is the same on every run. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Keystroke times for TYPED. */
export function keystrokes(): number[] {
  const rnd = seeded(7);
  const out: number[] = [];
  let t = T.typeStart;
  for (let i = 0; i < TYPED.length; i++) {
    out.push(Math.round(t));
    t += T.charMs + (rnd() * 2 - 1) * T.jitterMs;
  }
  return out;
}
