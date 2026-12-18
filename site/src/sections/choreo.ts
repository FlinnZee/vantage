// The sections' one-shot pieces: each plays once, when its part of the page has
// come into view and stayed there a moment. They are a chunk of their own,
// fetched while the page is idle, so the sections themselves arrive sooner.

import { draw, fadeIn, play, pop } from "../motion/play";
import { SPRING } from "../motion/springs";
import { keystrokeTimes } from "../motion/rhythm";
import { travel, type Pt } from "../motion/travel";

type Later = (fn: () => void, ms: number) => void;
type Seg = [Pt, Pt];

const flash = (el: Element | null | undefined, blur: number, ms: number, delay = 0) => {
  if (!el) return;
  const c = getComputedStyle(el).color;
  play(el, [{ filter: `drop-shadow(0 0 0 ${c})` }, { filter: `drop-shadow(0 0 ${blur}px ${c})` }, { filter: `drop-shadow(0 0 0 ${c})` }], { duration: ms, delay });
};

// ---------------------------------------------------------------- how to read the board

// The assembly, in the order the run found things: breadth first from what you
// typed. When each card sets down, in ms from the start.
const LAND_AT: Record<string, number> = {
  "ada-quill": 0,
  Reddit: 460,
  GitHub: 520,
  "Ada Quill": 980,
  "ada.quill@example.com": 1040,
  adaquill: 1500,
  ExampleShop: 1560,
};

export interface ReadParts {
  /** label: the card's .rf-card */
  cards: Map<string, Element>;
  /** each wire's group and the card it leads to */
  wires: { to: string; g?: Element | null }[];
  /** the notes in reading order: the card each annotates, its paragraph and its leader */
  notes: { card: string; p?: Element; g?: Element }[];
}

/**
 * Cards land on the plane one depth at a time, each wire drawn out to its card
 * just before it sets down; then each note's leader draws and the note fades
 * in. Returns when everything has settled, in ms.
 */
export function assembleRead({ cards, wires, notes }: ReadParts): number {
  let end = 0;
  for (const [label, el] of cards) {
    const at = LAND_AT[label] ?? 0;
    const card = el.firstElementChild;
    play(card, [{ translate: "0 10px 48px" }, { translate: "0 0 0" }], { ...SPRING.land, delay: at });
    fadeIn(card, at, 210);
    end = Math.max(end, at + SPRING.land.duration);
  }
  for (const { to, g } of wires) {
    // a card's wire starts drawing 220ms before the card sets down, and its joint pops as it arrives
    const at = (LAND_AT[to] ?? 0) - 220;
    draw(g?.querySelector("line"), at, 340);
    pop(g?.querySelector("rect"), at + 300);
  }
  const onCard = new Map<string, number>();
  for (const n of notes) {
    const k = onCard.get(n.card) ?? 0;
    onCard.set(n.card, k + 1);
    const at = (LAND_AT[n.card] ?? 0) + 180 + k * 60;
    draw(n.g?.querySelector("polyline"), at, 300);
    pop(n.g?.querySelector("line"), at + 300);
    fadeIn(n.p, at + 200, 360);
    end = Math.max(end, at + 300 + SPRING.pop.duration);
  }
  return end;
}

/** A signal follows the case along the wires to the breach, which flashes. Returns when it arrives, in ms. */
export function passRead(svg: SVGSVGElement, wires: Seg[], breach: Element | null | undefined): number {
  wires.forEach((w, k) => travel(svg, w, { duration: 380, delay: k * 380 }));
  const at = wires.length * 380;
  flash(breach, 9, 520, at);
  return at;
}

/**
 * The legend's marks, performed: the seed pops, a wire draws, a lead pulses, a
 * finding flashes, and three sources answer while two keep working.
 */
export function performLegend(ul: Element, later: Later): void {
  const items = [...ul.children];
  const joints = [...ul.querySelectorAll(".spec-joints .joint")];
  // the first three answer in turn; until then they are hollow, as the armed state drew them
  joints.slice(0, 3).forEach((j) => j.removeAttribute("data-state"));
  pop(items[0]?.querySelector(".tt"), 0);
  draw(items[1]?.querySelector("line"), 180, 320);
  pop(items[1]?.querySelector("rect"), 470);
  play(
    items[2]?.querySelector(".lead-sq"),
    [
      { boxShadow: "0 0 0 0 rgba(143, 227, 176, 0.55)", borderColor: "#4e8b5f" },
      { boxShadow: "0 0 0 6px rgba(143, 227, 176, 0)", borderColor: "#4e8b5f" },
    ],
    { duration: 900, delay: 360, iterations: 2, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );
  flash(items[3]?.querySelector(".tt"), 10, 700, 540);
  joints.forEach((j, i) => {
    const at = 720 + Math.min(i, 3) * 160;
    later(() => j.setAttribute("data-state", "running"), at);
    // three answer; the last two keep working a while and go quiet, hollow
    later(() => (i < 3 ? j.setAttribute("data-state", "done") : j.removeAttribute("data-state")), i < 3 ? at + 200 : at + 2000);
  });
}

// ---------------------------------------------------------------- what runs where, flat

/**
 * In the order of the steps: this computer is drawn, the two programs and the
 * offline sources appear, the route is lit, one lookup travels it, then the
 * sources online, and last the update check, which lights GitHub.
 */
const LABEL_AT: Record<string, number> = { boundary: 200, window: 420, engine: 500, offline: 700, route: 900, hops: 1600, online: 1700, update: 2300 };

export function drawFlat(el: SVGSVGElement, path: Pt[]): void {
  const all = (sel: string) => [...el.querySelectorAll(sel)];
  // each label comes in with the part it names
  el.parentElement?.querySelectorAll<HTMLElement>(".af-label").forEach((l) => fadeIn(l, LABEL_AT[l.dataset.id ?? ""] ?? 0, 300));
  const part = (p: string) => all(`[data-part="${p}"]`);
  draw(el.querySelector(".af-mask"), 0, 600);
  part("window").forEach((t) => pop(t, 300, 0.55));
  part("engine").forEach((t) => pop(t, 380, 0.55));
  part("offline").forEach((t, i) => pop(t, 560 + i * 40, 0.55));
  all(".af-wire").forEach((w) => fadeIn(w, 600, 300));
  part("route").forEach((t) => pop(t, 720, 0.55));
  draw(el.querySelector(".af-lit"), 760, 500);
  all(".af-pkt").forEach((k, i) => fadeIn(k, 1000 + i * 60, 240));
  travel(el, path, { duration: 900, delay: 1260 });
  [...part("hop"), ...part("online")].forEach((t, i) => pop(t, 1500 + i * 20, 0.55));
  all(".af-dash, .af-joint").forEach((d) => fadeIn(d, 2160, 300));
  part("update").forEach((t) => {
    pop(t, 2160, 0.55);
    play(t.firstElementChild, [{ stroke: "#c5fdda" }, { stroke: "#c5fdda", offset: 0.4 }, { stroke: "#3a3a3a" }], { duration: 900, delay: 2360, fill: "none" });
  });
}

// ---------------------------------------------------------------- the close

const len = (s: Seg) => Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]);

/** Runs `fn` over each stretch of a line with its share of `ms`, in order. */
function along(side: Seg[], ms: number, delay: number, fn: (s: Seg, k: number, d: number, at: number) => void) {
  const total = side.reduce((a, s) => a + len(s), 0) || 1;
  let at = delay;
  side.forEach((s, k) => {
    const d = (ms * len(s)) / total;
    fn(s, k, d, at);
    at += d;
  });
}

/** A signal along each sightline into the button's top corners, through both stretches of it. */
export function signalAlong(svg: SVGSVGElement | null, sides: Seg[][], ms: number, delay = 0): void {
  for (const side of sides) along(side, ms, delay, (s, _k, d, at) => travel(svg, s, { duration: d, delay: at }));
}

/**
 * The vantage point: the lines draw in mint from the joints to the button, a
 * signal runs down each into its top corners, and the button blooms once.
 * `lines` are drawn too when they were not on screen yet. Returns when the
 * signals arrive, in ms.
 */
export function converge(svg: SVGSVGElement | null, sides: Seg[][], traces: (Element | null)[], lines: (Element | null)[] | null, node: Element | null): number {
  sides.forEach((side, s) =>
    along(side, 640, 0, (_seg, k, d, at) => {
      draw(traces[s * 2 + k], at, d);
      draw(lines?.[s * 2 + k], at, d);
    }),
  );
  signalAlong(svg, sides, 560, 640);
  play(
    node,
    [
      { boxShadow: "0 0 0 0 rgba(197, 253, 218, 0), 0 0 0 0 rgba(78, 139, 95, 0)" },
      { boxShadow: "0 0 0 1px rgba(197, 253, 218, 0.38), 0 0 46px -6px rgba(78, 139, 95, 1)" },
      { boxShadow: "0 0 0 0 rgba(197, 253, 218, 0), 0 0 0 0 rgba(78, 139, 95, 0)" },
    ],
    { duration: 700, delay: 1200, easing: "ease-out", fill: "none" },
  );
  return 1200;
}

// ---------------------------------------------------------------- the demos

/**
 * Types `text` with a hand's rhythm: `type` gets each prefix as it lands, and
 * `pick` the first one and then the last before a pause of 200ms, so whatever
 * reacts to the value changes at most twice. Starts after `wait`. Returns a
 * function that finishes it at once; `end` runs once either way.
 */
export function typeExample(text: string, wait: number, { type, pick, end }: { type: (v: string) => void; pick: (v: string) => void; end: () => void }): () => void {
  const timers: number[] = [];
  let trail = 0;
  let first = true;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    timers.forEach((t) => window.clearTimeout(t));
    window.clearTimeout(trail);
    end();
  };
  const times = keystrokeTimes(text, { start: wait });
  times.forEach((t, k) =>
    timers.push(
      window.setTimeout(() => {
        const v = text.slice(0, k + 1);
        type(v);
        window.clearTimeout(trail);
        if (first) pick(v);
        else trail = window.setTimeout(() => pick(v), 200);
        first = false;
      }, t),
    ),
  );
  timers.push(window.setTimeout(finish, times[times.length - 1] + 260));
  return finish;
}

// Ctrl K, the five views, then a few board keys: [key, ms down, ms before the next]
const TOUR: [string, number, number][] = [
  ["ctrl+k", 240, 200],
  ["1", 120, 80],
  ["2", 120, 80],
  ["3", 120, 80],
  ["4", 120, 80],
  ["5", 120, 200],
  ["e", 120, 80],
  ["f", 120, 80],
  ["/", 120, 80],
];

/** A hand plays the shortcuts on the keycaps, from `start` ms. `press` gets each key, then null as it comes up. */
export function playKeys(start: number, press: (key: string | null) => void, later: Later): void {
  let t = start;
  for (const [key, down, gap] of TOUR) {
    later(() => press(key), t);
    later(() => press(null), t + down);
    t += down + gap;
  }
}
