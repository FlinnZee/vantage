// Time axis maths. Everything is UTC so a date-only value ("2016-03-14") lands on
// the same day for every reader, whatever their time zone.

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
const YEAR = 365.2425 * DAY;
const MONTH = YEAR / 12;

type Unit = "year" | "month" | "day" | "hour";

export interface Level {
  unit: Unit;
  step: number;
}

const LEVELS: Level[] = [
  { unit: "hour", step: 1 },
  { unit: "hour", step: 3 },
  { unit: "hour", step: 6 },
  { unit: "hour", step: 12 },
  { unit: "day", step: 1 },
  { unit: "day", step: 2 },
  { unit: "day", step: 7 },
  { unit: "day", step: 14 },
  { unit: "month", step: 1 },
  { unit: "month", step: 3 },
  { unit: "month", step: 6 },
  { unit: "year", step: 1 },
  { unit: "year", step: 2 },
  { unit: "year", step: 5 },
  { unit: "year", step: 10 },
  { unit: "year", step: 20 },
  { unit: "year", step: 50 },
];

function approx(l: Level): number {
  return l.step * (l.unit === "year" ? YEAR : l.unit === "month" ? MONTH : l.unit === "day" ? DAY : HOUR);
}

/** The finest level whose ticks are at least `minPx` apart at this zoom. */
export function pickLevel(pxPerMs: number, minPx: number): Level {
  return LEVELS.find((l) => approx(l) * pxPerMs >= minPx) ?? LEVELS[LEVELS.length - 1];
}

function floorTo(t: number, l: Level): number {
  const d = new Date(t);
  switch (l.unit) {
    case "year": {
      const y = Math.floor(d.getUTCFullYear() / l.step) * l.step;
      return Date.UTC(y, 0, 1);
    }
    case "month": {
      const m = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / l.step) * l.step;
      return Date.UTC(Math.floor(m / 12), m % 12, 1);
    }
    case "day":
      return Math.floor(t / (DAY * l.step)) * DAY * l.step;
    case "hour":
      return Math.floor(t / (HOUR * l.step)) * HOUR * l.step;
  }
}

function next(t: number, l: Level): number {
  const d = new Date(t);
  switch (l.unit) {
    case "year":
      return Date.UTC(d.getUTCFullYear() + l.step, 0, 1);
    case "month":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + l.step, 1);
    case "day":
      return t + DAY * l.step;
    case "hour":
      return t + HOUR * l.step;
  }
}

/** Tick times between from and to (inclusive of one either side so lines run off the edges). */
export function ticks(from: number, to: number, l: Level, cap = 400): number[] {
  const out: number[] = [];
  for (let t = floorTo(from, l); t <= to && out.length < cap; t = next(t, l)) out.push(t);
  return out;
}

/** A running count of ticks at this level, stable while panning (used to alternate bands). */
export function tickIndex(t: number, l: Level): number {
  const d = new Date(t);
  switch (l.unit) {
    case "year":
      return Math.floor(d.getUTCFullYear() / l.step);
    case "month":
      return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / l.step);
    case "day":
      return Math.floor(t / DAY / l.step);
    case "hour":
      return Math.floor(t / HOUR / l.step);
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Label for a major tick; the start of a larger unit is spelled out so you never lose your place. */
export function tickLabel(t: number, l: Level): { text: string; strong: boolean } {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const h = d.getUTCHours();
  switch (l.unit) {
    case "year":
      return { text: String(y), strong: true };
    case "month":
      return m === 0 ? { text: String(y), strong: true } : { text: MONTHS[m], strong: false };
    case "day":
      return day === 1 && m === 0
        ? { text: String(y), strong: true }
        : day === 1
          ? { text: `${MONTHS[m]} ${y}`, strong: true }
          : { text: `${day} ${MONTHS[m]}`, strong: false };
    case "hour":
      return h === 0 ? { text: `${day} ${MONTHS[m]}`, strong: true } : { text: `${String(h).padStart(2, "0")}:00`, strong: false };
  }
}

/** Parse an engine date. Date-only strings are UTC midnight; anything unparseable is dropped. */
export function parseAt(at: string): number | null {
  const t = Date.parse(at);
  return Number.isNaN(t) ? null : t;
}

/** Human date for a card: "14 Mar 2016", or with a time when the source gave one. */
export function formatAt(at: string, t: number): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(at.trim());
  const d = new Date(t);
  if (dateOnly) return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  // a full timestamp is shown in the reader's own clock
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hh}:${mm}`;
}

export function formatSpan(from: number, to: number): string {
  const a = new Date(from).getUTCFullYear();
  const b = new Date(to).getUTCFullYear();
  return a === b ? String(a) : `${a} to ${b}`;
}
