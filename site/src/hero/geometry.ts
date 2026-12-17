// Straight wires from tile edge to tile edge, as the board draws them.

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fraction of (dx, dy) at which a ray from a box centre leaves a box of half size (hw, hh). */
function exitAt(hw: number, hh: number, dx: number, dy: number): number {
  const tx = dx ? hw / Math.abs(dx) : Infinity;
  const ty = dy ? hh / Math.abs(dy) : Infinity;
  return Math.min(tx, ty);
}

/** Fraction of (dx, dy) at which a ray from p has left box b, or 0 when it never crosses it. */
function leaves(p: Pt, dx: number, dy: number, b: Box): number {
  let near = -Infinity;
  let far = Infinity;
  const axes: [number, number, number, number][] = [
    [p.x, dx, b.x, b.x + b.w],
    [p.y, dy, b.y, b.y + b.h],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (d === 0) {
      if (o < lo || o > hi) return 0;
      continue;
    }
    const t1 = (lo - o) / d;
    const t2 = (hi - o) / d;
    near = Math.max(near, Math.min(t1, t2));
    far = Math.min(far, Math.max(t1, t2));
  }
  return near <= far && far > 0 ? far : 0;
}

function segment(a: Pt, dx: number, dy: number, t1: number, t2: number) {
  const x1 = a.x + dx * t1;
  const y1 = a.y + dy * t1;
  const x2 = a.x + dx * t2;
  const y2 = a.y + dy * t2;
  return { x1, y1, x2, y2, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
}

/** The visible part of a wire between two square tiles, with a small gap at each end. */
export function wire(a: Pt, sizeA: number, b: Pt, sizeB: number, gap = 5): { x1: number; y1: number; x2: number; y2: number; mx: number; my: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t1 = exitAt(sizeA / 2 + gap, sizeA / 2 + gap, dx, dy);
  const t2 = 1 - exitAt(sizeB / 2 + gap, sizeB / 2 + gap, dx, dy);
  return segment(a, dx, dy, t1, t2);
}

/**
 * A wire that also clears the name under (or over) either tile, so a line never
 * runs through a label: it starts where it leaves one and stops where it meets one.
 */
export function wireClear(a: Pt, sizeA: number, labelA: Box | null, b: Pt, sizeB: number, labelB: Box | null, gap = 5) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const pad = 4 / (Math.hypot(dx, dy) || 1);
  let t1 = exitAt(sizeA / 2 + gap, sizeA / 2 + gap, dx, dy);
  let t2 = 1 - exitAt(sizeB / 2 + gap, sizeB / 2 + gap, dx, dy);
  const outA = labelA ? leaves(a, dx, dy, labelA) : 0;
  if (outA > 0 && outA < 1) t1 = Math.max(t1, outA + pad);
  const outB = labelB ? leaves(b, -dx, -dy, labelB) : 0;
  if (outB > 0 && outB < 1) t2 = Math.min(t2, 1 - outB - pad);
  // too little left to draw: fall back to the plain wire
  if (t2 - t1 < 0.12) return wire(a, sizeA, b, sizeB, gap);
  return segment(a, dx, dy, t1, t2);
}
