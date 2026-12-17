// Zoomed out, every label keeps a readable size on screen while the space between
// nodes shrinks with the zoom, so past a point labels start running into each
// other and into neighbouring tiles. This decides, for one zoom level, which labels
// stay under their tile, which move above it and which wait for a hover.
//
// The geometry mirrors board.css: tiles grow by --fs, labels are 12px on screen
// (clamped in board units) and sit 7px under the tile. Keep the two in step.

import type { LabelPlace } from "./boardStore";

export interface LabelItem {
  id: string;
  /** node centre, board units */
  x: number;
  y: number;
  /** tile size before the zoomed-out enlargement, board units */
  tile: number;
  text: string;
  /** higher goes first and wins the space */
  priority: number;
  /** drawn heavier and wider (the seed) */
  strong?: boolean;
  /** something else already sits above this tile (run joints, the action bar) */
  busyAbove?: boolean;
}

/** Labels at or above this priority are always drawn, even on top of something. */
export const ALWAYS = 5000;

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  owner: string;
}

const CELL = 160;
const REF_PX = 100;

let ctx: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

/** Width of `text` at REF_PX in the board's label font. */
function measure(text: string, strong: boolean): number {
  const key = strong ? `b|${text}` : text;
  const hit = widths.get(key);
  if (hit != null) return hit;
  if (ctx === undefined) ctx = document.createElement("canvas").getContext("2d");
  let w = text.length * REF_PX * 0.56; // fallback when there is no canvas
  if (ctx) {
    ctx.font = `${strong ? 620 : 400} ${REF_PX}px "Mona Sans Variable", "Mona Sans", system-ui, sans-serif`;
    w = ctx.measureText(text).width * (strong ? 1.1 : 1);
  }
  // widths measured before the web font arrives are a guess; do not keep them
  if (document.fonts?.status === "loaded") widths.set(key, w);
  return w;
}

class Grid {
  private cells = new Map<string, Rect[]>();

  private keys(r: Rect): string[] {
    const out: string[] = [];
    const cx0 = Math.floor(r.x0 / CELL);
    const cx1 = Math.floor(r.x1 / CELL);
    const cy0 = Math.floor(r.y0 / CELL);
    const cy1 = Math.floor(r.y1 / CELL);
    for (let i = cx0; i <= cx1; i++) for (let j = cy0; j <= cy1; j++) out.push(`${i},${j}`);
    return out;
  }

  add(r: Rect) {
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (list) list.push(r);
      else this.cells.set(k, [r]);
    }
  }

  hits(r: Rect, pad: number): boolean {
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (!list) continue;
      for (const o of list) {
        if (o.owner === r.owner) continue;
        if (r.x0 < o.x1 + pad && r.x1 > o.x0 - pad && r.y0 < o.y1 + pad && r.y1 > o.y0 - pad) return true;
      }
    }
    return false;
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Where each label goes at `zoom`. Only labels that leave their usual spot are
 * returned; everything else stays under its tile.
 */
export function placeLabels(items: LabelItem[], zoom: number): Map<string, LabelPlace> {
  const out = new Map<string, LabelPlace>();
  if (!items.length || zoom <= 0) return out;

  const fs = clamp(0.8 / zoom, 1, 1.9);
  const font = clamp(12 / zoom, 11.5, 30);
  const lineH = font * 1.25;
  const gap = 7 / zoom;
  const maxW = font * 13;
  // a little air between labels, so two of them never read as one line of text
  const pad = 3.5 / zoom;

  const grid = new Grid();
  for (const it of items) {
    const h = (it.tile * fs) / 2;
    grid.add({ x0: it.x - h, y0: it.y - h, x1: it.x + h, y1: it.y + h, owner: it.id });
  }

  const order = [...items].sort((a, b) => b.priority - a.priority);
  for (const it of order) {
    const h = (it.tile * fs) / 2;
    // the plate behind the text adds a little on each side
    const w = Math.min(maxW, (measure(it.text, !!it.strong) * font) / REF_PX) + font * 0.64;
    const below: Rect = { x0: it.x - w / 2, x1: it.x + w / 2, y0: it.y + h + gap, y1: it.y + h + gap + lineH, owner: it.id };
    if (!grid.hits(below, pad)) {
      grid.add(below);
      continue;
    }
    const above: Rect = { ...below, y0: it.y - h - gap - lineH, y1: it.y - h - gap };
    if (!it.busyAbove && !grid.hits(above, pad)) {
      grid.add(above);
      out.set(it.id, "above");
      continue;
    }
    if (it.priority >= ALWAYS) grid.add(below);
    else out.set(it.id, "hidden");
  }
  return out;
}

export function sameLabels(a: Map<string, LabelPlace>, b: Map<string, LabelPlace>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
