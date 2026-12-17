// Turning dated things into timeline items, and stacking their cards into lanes
// so none overlap.

import type { ActivityItem, CaseDoc, Entity } from "../../engine/types";
import { isAlarm } from "../../lib/entity";
import { plausibleTime } from "../profile/dossier";
import { formatAt, parseAt } from "./axis";

export interface TLItem {
  key: string;
  t: number;
  label: string;
  date: string;
  entity?: Entity;
  activity?: ActivityItem;
  state: "alarm" | "confirmed" | "likely" | "unverified" | "activity";
}

export function collectItems(doc: CaseDoc, withActivity: boolean): TLItem[] {
  const out: TLItem[] = [];
  for (const e of Object.values(doc.entities)) {
    (e.times ?? []).forEach((tp, i) => {
      const t = parseAt(tp.at);
      // placeholder dates (year 1, year 9999) would stretch the axis over millennia
      if (t == null || !plausibleTime(t)) return;
      out.push({
        key: `${e.id}#${i}`,
        t,
        label: tp.label,
        date: formatAt(tp.at, t),
        entity: e,
        state: isAlarm(e) ? "alarm" : (e.confidence ?? "likely"),
      });
    });
  }
  if (withActivity) {
    for (const a of doc.activity) {
      const when = new Date(a.at);
      // a hand-edited case file can carry a time no Date can hold, and toISOString throws on it
      if (Number.isNaN(when.getTime())) continue;
      out.push({
        key: `act:${a.id}`,
        t: a.at,
        label: a.text,
        date: formatAt(when.toISOString(), a.at),
        entity: a.entityId ? doc.entities[a.entityId] : undefined,
        activity: a,
        state: "activity",
      });
    }
  }
  return out.sort((a, b) => a.t - b.t || a.label.localeCompare(b.label));
}

// ---- card sizing ----

const CARD_PAD = 8 + 24 + 8 + 12; // left pad, tile, gap, right pad
export const CARD_MIN = 118;
export const CARD_MAX = 236;
let ctx: CanvasRenderingContext2D | null = null;

function measure(text: string, font: string): number {
  if (!ctx) ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * 6.4;
  ctx.font = font;
  return ctx.measureText(text).width;
}

// Text measuring is the costly part of a re-layout and most cards do not change
// between batches, so widths are kept until the fonts change.
const widthCache = new Map<string, number>();

/** Forget measured widths, e.g. once the real font has loaded. */
export function resetCardWidths() {
  widthCache.clear();
}

export function cardWidth(item: TLItem): number {
  const key = `${item.label}\u0000${item.date}`;
  const hit = widthCache.get(key);
  if (hit != null) return hit;
  const label = measure(item.label, `500 12px "Mona Sans Variable", "Mona Sans", system-ui`);
  const date = measure(item.date, `400 11px "Mona Sans Variable", "Mona Sans", system-ui`);
  const w = Math.round(Math.min(CARD_MAX, Math.max(CARD_MIN, CARD_PAD + 4 + Math.max(label, date))));
  if (widthCache.size > 5000) widthCache.clear();
  widthCache.set(key, w);
  return w;
}

/** Where the stem leaves the card, measured from the card's left edge. */
export const STEM_INSET = 20;
const GAP = 10;

/**
 * Greedy lane packing in pixel space. Lane 0 is nearest the axis above it, lane 1
 * nearest below, then outward, so the busiest moments fan out evenly. Items that
 * do not fit any lane keep their joint on the axis but get no card.
 */
export function packLanes(items: TLItem[], widths: Map<string, number>, pxPerMs: number, lanes: number): Map<string, number> {
  const out = new Map<string, number>();
  const ends: number[] = Array.from({ length: lanes }, () => -Infinity);
  for (const it of items) {
    const x = it.t * pxPerMs - STEM_INSET;
    const w = widths.get(it.key) ?? CARD_MIN;
    let lane = -1;
    for (let i = 0; i < lanes; i++) {
      if (ends[i] + GAP <= x) {
        lane = i;
        break;
      }
    }
    if (lane === -1) continue;
    ends[lane] = x + w;
    out.set(it.key, lane);
  }
  return out;
}
