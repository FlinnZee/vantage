// Where every tile of the intro scene should be on each step. The scene keeps
// one pool of tiles for the whole intro and springs them between these targets,
// so steps morph into each other instead of cutting.

import type { EntityType } from "../engine/types";

export type TileKind = EntityType | "case";

/** The pool. 0-7 are the kinds you can search; the seed is the email at 0; 22 is the saved case. */
export const TILE_KINDS: TileKind[] = [
  "email",
  "username",
  "name",
  "phone",
  "domain",
  "ip",
  "crypto",
  "discord",
  "account",
  "account",
  "account",
  "person",
  "location",
  "breach",
  "service",
  "org",
  "url",
  "image",
  "account",
  "wallet",
  "location",
  "account",
  "case",
];

export const N = TILE_KINDS.length;
export const CASE_TILE = 22;

export interface Target {
  x: number;
  y: number;
  z: number;
  s: number;
  /** 0..1 lit mint */
  mint: number;
  /** 0..1 finding red */
  red: number;
  /** overall visibility multiplier */
  dim: number;
  dashed: number;
  /** tile it is wired to, -1 for none */
  parent: number;
  wire: number;
  /** show the small square that marks an unexpanded lead */
  lead: number;
  /** seconds after the step starts before this target applies */
  delay: number;
  /** when it appears, start from the parent's position (a result popping out of what found it) */
  spawn: boolean;
}

export type PulseFlow = "in" | "out" | "none";

export interface Layout {
  tiles: Target[];
  pulses: PulseFlow;
  vault: number;
}

export interface LayoutContext {
  /** kind the hub demo currently reads the typed text as */
  typed: EntityType | null;
  /** the demo finished typing the email */
  typedDone: boolean;
  depth: 1 | 2 | 3;
  agreed: boolean;
}

function blank(): Target {
  return { x: 0, y: 0, z: 0, s: 0, mint: 0, red: 0, dim: 1, dashed: 0, parent: -1, wire: 0, lead: 0, delay: 0, spawn: false };
}

// deterministic scatter so the constellation looks the same every time
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CONSTELLATION: { x: number; y: number; z: number; parent: number }[] = (() => {
  const r = rng(7);
  const pts = [{ x: 0, y: 0, z: 0.6, parent: -1 }];
  // best-candidate sampling: of a few random spots, keep the one furthest from
  // everything placed so far, which spreads tiles evenly without a visible grid
  for (let i = 1; i < N - 1; i++) {
    let best = { x: 0, y: 0, z: 0, parent: 0 };
    let bestGap = -1;
    for (let c = 0; c < 24; c++) {
      const a = r() * Math.PI * 2;
      const rad = 1.85 + Math.sqrt(r()) * 2.75;
      const cand = { x: Math.cos(a) * rad * 1.3, y: Math.sin(a) * rad * 0.8, z: -3 + r() * 3.8, parent: 0 };
      let gap = Infinity;
      for (const p of pts) gap = Math.min(gap, Math.hypot(cand.x - p.x, cand.y - p.y, (cand.z - p.z) * 0.35));
      if (gap > bestGap) {
        bestGap = gap;
        best = cand;
      }
    }
    pts.push(best);
  }
  // each tile hangs off the nearest tile that is closer to the middle, so the wiring reads as a tree
  const dist = (p: { x: number; y: number; z: number }) => Math.hypot(p.x, p.y, p.z * 0.6);
  for (let i = 1; i < pts.length; i++) {
    let best = 0;
    let bestD = Math.hypot(pts[i].x, pts[i].y, pts[i].z - 0.6);
    for (let j = 1; j < pts.length; j++) {
      if (j === i || dist(pts[j]) >= dist(pts[i]) - 0.4) continue;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y, pts[i].z - pts[j].z);
      if (d < bestD * 0.85) {
        best = j;
        bestD = d;
      }
    }
    pts[i].parent = best;
  }
  pts.push({ x: 0, y: 0, z: 0, parent: -1 });
  return pts;
})();

/** Results by wave for the "every result is a lead" step: [tile, parent]. */
const WAVES: [number, number][][] = [
  [
    [1, 0],
    [2, 0],
    [4, 0],
    [8, 0],
    [9, 0],
    [11, 0],
    [13, 0],
  ],
  [
    [10, 1],
    [18, 1],
    [5, 4],
    [16, 4],
    [17, 8],
    [15, 11],
    [12, 11],
    [20, 9],
  ],
  [
    [14, 5],
    [19, 16],
    [21, 10],
    [3, 2],
  ],
];

const WAVE_RADIUS = [2.05, 3.55, 4.75];

function wavePositions(): Map<number, { x: number; y: number; z: number; wave: number; parent: number; order: number }> {
  const out = new Map<number, { x: number; y: number; z: number; wave: number; parent: number; order: number }>();
  out.set(0, { x: 0, y: 0, z: 0.6, wave: -1, parent: -1, order: 0 });
  WAVES.forEach((wave, w) => {
    wave.forEach(([tile, parent], k) => {
      let angle: number;
      if (w === 0) angle = (k / wave.length) * Math.PI * 2 + Math.PI / 2;
      else {
        // fan children out around their parent's direction
        const p = out.get(parent)!;
        const base = Math.atan2(p.y / 0.74, p.x);
        const siblings = wave.filter(([, pp]) => pp === parent);
        const idx = siblings.findIndex(([t]) => t === tile);
        angle = base + (idx - (siblings.length - 1) / 2) * (w === 1 ? 0.42 : 0.3);
      }
      const r = WAVE_RADIUS[w];
      out.set(tile, { x: Math.cos(angle) * r * 1.18, y: Math.sin(angle) * r * 0.74, z: -0.4 - w * 0.9 + ((tile * 37) % 10) / 14, wave: w, parent, order: k });
    });
  });
  return out;
}
const WAVE_POS = wavePositions();

const CONFIRMED = new Set([4, 5, 8, 11, 15]);
const ALARM = new Set([13, 14, 12]);
const UNVERIFIED = new Set([2, 10, 18, 21, 3]);

export function layoutFor(step: number, ctx: LayoutContext): Layout {
  const tiles = Array.from({ length: N }, blank);

  if (step === 0) {
    CONSTELLATION.forEach((p, i) => {
      if (i === CASE_TILE) return;
      const t = tiles[i];
      Object.assign(t, { x: p.x, y: p.y, z: p.z, s: i === 0 ? 1.2 : 0.78 + (p.z + 2.8) * 0.06, parent: p.parent, wire: i === 0 ? 0 : 1, delay: i === 0 ? 0 : 0.05 + i * 0.025 });
      if (i === 0) t.mint = 1;
    });
    return { tiles, pulses: "in", vault: 0 };
  }

  if (step === 1) {
    for (let i = 0; i < N; i++) {
      const t = tiles[i];
      if (i <= 7) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 2;
        Object.assign(t, { x: Math.cos(a) * 2.75, y: Math.sin(a) * 2.05, z: 0, s: 0.92, delay: i * 0.035 });
        if (ctx.typedDone) {
          if (i === 0) Object.assign(t, { x: 0, y: 0, z: 1.3, s: 1.35, mint: 1 });
          else Object.assign(t, { dim: 0.5, parent: 0, wire: 0.55 });
        } else if (ctx.typed === TILE_KINDS[i]) {
          // the kind it currently reads as leans forward, faintly lit
          Object.assign(t, { z: 0.7, s: 1.05, mint: 0.32 });
        }
      } else if (i !== CASE_TILE) {
        const p = CONSTELLATION[i];
        Object.assign(t, { x: p.x * 1.5, y: p.y * 1.5, z: p.z - 5, s: 0.6, dim: 0.22 });
      }
    }
    return { tiles, pulses: ctx.typedDone ? "in" : "none", vault: 0 };
  }

  if (step === 2 || step === 3) {
    const depth = step === 3 ? Math.max(2, ctx.depth) : ctx.depth;
    for (const [i, p] of WAVE_POS) {
      const t = tiles[i];
      const visible = p.wave < depth;
      if (!visible) continue;
      const isLeaf = p.wave === depth - 1;
      Object.assign(t, {
        x: p.x,
        y: p.y,
        z: p.z,
        s: i === 0 ? 1.2 : p.wave === 0 ? 0.95 : p.wave === 1 ? 0.82 : 0.72,
        parent: p.parent,
        wire: i === 0 ? 0 : 1,
        lead: step === 2 && isLeaf && i !== 0 ? 1 : 0,
        delay: i === 0 ? 0 : 0.18 + p.wave * 0.5 + p.order * 0.06,
        spawn: true,
      });
      if (i === 0) t.mint = 1;
      if (step === 3) {
        if (CONFIRMED.has(i)) t.mint = 0.85;
        if (ALARM.has(i)) t.red = 1;
        if (UNVERIFIED.has(i)) Object.assign(t, { dashed: 1, dim: 0.55 });
        t.delay = i === 0 ? 0 : 0.1 + ((i * 7) % 11) * 0.045;
      }
    }
    return { tiles, pulses: step === 2 ? "out" : "in", vault: 0 };
  }

  // 4 and 5: everything folds into one saved case inside the vault
  for (let i = 0; i < N; i++) {
    const t = tiles[i];
    if (i === CASE_TILE) {
      Object.assign(t, { s: 1.35, mint: step === 5 ? (ctx.agreed ? 1 : 0) : 0.75, delay: step === 4 ? 0.42 : 0, z: 0.1 });
    } else {
      Object.assign(t, { s: 0, delay: step === 4 ? ((i * 13) % 17) * 0.018 : 0 });
    }
  }
  return { tiles, pulses: "none", vault: 1 };
}
