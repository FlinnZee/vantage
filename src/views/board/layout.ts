// Where new things go on the board.
//
// The seed sits at the origin. Its results go around it in rings, sorted by type so
// like things sit together. Anything found from a result fans out in an arc on the
// far side of that result, away from the seed, so the graph grows outward instead of
// folding back over itself. A short collision pass then nudges new nodes apart while
// everything the person already has on screen stays exactly where it is.
//
// All of the geometry runs in "slot" space: one unit is one card's width across and
// one card's height down, so a circle in slot space is a card-shaped ellipse on screen.

import { forceCollide, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";
import type { Edge, Entity, EntityType } from "../../engine/types";

export interface XY {
  x: number;
  y: number;
}

/** board units per slot, across and down */
export const SLOT_W = 200;
export const SLOT_H = 118;

const RING0 = 1.85; // first ring around a root, in slots
const RING_STEP = 1.2;
const ARC0 = 1.5; // first arc beyond a result
const ARC_STEP = 1.05;
const GAP = 1.15; // spacing between neighbours along a ring or arc
const ARC_SPAN = (200 * Math.PI) / 180;

// the order results of one parent are laid around it, so related kinds sit next to each other
const TYPE_ORDER: EntityType[] = [
  "person",
  "name",
  "email",
  "username",
  "phone",
  "discord",
  "pgp_key",
  "org",
  "location",
  "domain",
  "certificate",
  "url",
  "snapshot",
  "ip",
  "asn",
  "service",
  "crypto",
  "wallet",
  "transaction",
  "breach",
  "account",
  "repo",
  "post",
  "paste",
  "hash",
  "file",
  "image",
];
const TYPE_RANK = Object.fromEntries(TYPE_ORDER.map((t, i) => [t, i])) as Record<EntityType, number>;

export interface LayoutRequest {
  entities: Record<string, Entity>;
  edges: Edge[];
  seedId?: string;
  /** every node that already has a spot (entities, notes, images) */
  placed: Map<string, XY>;
  /** placed entities the layout may tidy again: placed automatically this session and never dragged */
  loose: Set<string>;
  /** the layout parent remembered for loose nodes */
  parentOf: Map<string, string>;
  /** entities that need a spot */
  missing: string[];
  /** run the collision pass (the "relax after each batch" preference) */
  relax?: boolean;
  /** board-only nodes among `placed`, so the collision pass knows their size */
  kinds?: Map<string, "note" | "image">;
}

export interface LayoutResult {
  /** new spots for missing entities, plus tidied spots for loose ones */
  targets: Map<string, XY>;
  /** the node each target grew out of; new nodes spawn from here */
  parents: Map<string, string>;
}

interface SimNode extends SimulationNodeDatum {
  id: string;
  r: number;
  tx: number;
  ty: number;
}

export function collisionRadius(e?: Entity, kind?: "note" | "image"): number {
  if (kind === "note") return 0.8;
  if (kind === "image") return 0.95;
  if (!e) return 0.62;
  if (e.seed) return 0.68;
  if (e.type === "person") return 0.64;
  if (e.type === "account") return 0.53;
  return 0.57;
}

function sortKey(e: Entity): string {
  const rank = String(TYPE_RANK[e.type] ?? 99).padStart(2, "0");
  const sub = e.type === "account" ? (e.props?.category ?? "") : "";
  return `${rank}|${sub}|${e.label.toLowerCase()}`;
}

const toSlot = (p: XY): XY => ({ x: p.x / SLOT_W, y: p.y / SLOT_H });
const fromSlot = (p: XY): XY => ({ x: Math.round(p.x * SLOT_W), y: Math.round(p.y * SLOT_H) });

const CLEAR = 0.95; // how close a new spot may come to something already on the board, in slots

function blockedBy(avoid: XY[]) {
  return (p: XY) => avoid.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < CLEAR);
}

/** Spots on concentric rings around a centre, filled inside out, skipping spots that are taken. */
function ringSlots(c: XY, n: number, avoid: XY[]): XY[] {
  const blocked = blockedBy(avoid);
  const out: XY[] = [];
  for (let ring = 0; out.length < n && ring < 60; ring++) {
    const rho = RING0 + ring * RING_STEP;
    const cap = Math.max(4, Math.floor((2 * Math.PI * rho) / GAP));
    const offset = ring % 2 ? Math.PI / cap : 0;
    const free: XY[] = [];
    for (let k = 0; k < cap; k++) {
      const a = -Math.PI / 2 + offset + (k / cap) * Math.PI * 2;
      const p = { x: c.x + Math.cos(a) * rho, y: c.y + Math.sin(a) * rho };
      if (!blocked(p)) free.push(p);
    }
    const need = n - out.length;
    if (free.length <= need) out.push(...free);
    // fewer left than the ring holds: spread them evenly around it
    else for (let i = 0; i < need; i++) out.push(free[Math.floor((i * free.length) / need)]);
  }
  return out;
}

/**
 * Spots on arcs that open away from `from`, centred on the line from `from` through `c`.
 * Each arc fills from the middle outward so a few results stay close together.
 */
function arcSlots(c: XY, from: XY, n: number, avoid: XY[]): XY[] {
  const blocked = blockedBy(avoid);
  const dir = Math.atan2(c.y - from.y, c.x - from.x);
  const out: XY[] = [];
  for (let arc = 0; out.length < n && arc < 60; arc++) {
    const rho = ARC0 + arc * ARC_STEP;
    const step = GAP / rho;
    const half = Math.floor(ARC_SPAN / step / 2);
    // stagger alternate arcs so nodes do not line up radially behind each other
    const shift = arc % 2 ? step / 2 : 0;
    const picked: { a: number; p: XY }[] = [];
    for (let k = 0; k <= half * 2 && picked.length < n - out.length; k++) {
      const off = k === 0 ? 0 : Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      const a = dir + shift + off * step;
      const p = { x: c.x + Math.cos(a) * rho, y: c.y + Math.sin(a) * rho };
      if (!blocked(p)) picked.push({ a, p });
    }
    picked.sort((x, y) => x.a - y.a);
    out.push(...picked.map((x) => x.p));
  }
  return out;
}

export function layoutMissing(req: LayoutRequest): LayoutResult {
  const { entities, edges, seedId, placed, loose, parentOf } = req;
  const targets = new Map<string, XY>();
  const parents = new Map<string, string>();
  if (!req.missing.length) return { targets, parents };

  const outs = new Map<string, string[]>();
  const ins = new Map<string, string[]>();
  for (const ed of edges) {
    if (!entities[ed.source] || !entities[ed.target]) continue;
    (outs.get(ed.source) ?? outs.set(ed.source, []).get(ed.source)!).push(ed.target);
    (ins.get(ed.target) ?? ins.set(ed.target, []).get(ed.target)!).push(ed.source);
  }

  // slot-space positions of everything that has a spot so far
  const pos = new Map<string, XY>();
  for (const [id, p] of placed) pos.set(id, toSlot(p));
  const fixed = new Set(placed.keys());
  const missing = new Set(req.missing.filter((id) => entities[id] && !pos.has(id)));

  const rank = (id: string) => {
    const e = entities[id];
    return (e?.seed || id === seedId ? -100 : 0) + (e?.depth ?? 50);
  };
  const best = (ids: string[] | undefined) => ids?.filter((x) => pos.has(x)).sort((a, b) => rank(a) - rank(b))[0];
  const parentFor = (id: string) => best(ins.get(id)) ?? best(outs.get(id));
  const grandFor = (p: string) => parents.get(p) ?? parentOf.get(p) ?? best(ins.get(p));

  let guard = 0;
  while (missing.size && guard++ < 1000) {
    const groups = new Map<string, string[]>();
    for (const id of missing) {
      const p = parentFor(id);
      if (p) (groups.get(p) ?? groups.set(p, []).get(p)!).push(id);
    }

    if (!groups.size) {
      // nothing left touches the board: start a new cluster
      const pool = [...missing];
      const root = pool.find((id) => id === seedId) ?? pool.sort((a, b) => rank(a) - rank(b))[0];
      // the first entity on a board takes the middle, even if notes are already lying around
      const anyEntity = [...pos.keys()].some((id) => entities[id]);
      const spot = anyEntity ? freeSpot(pos) : { x: 0, y: 0 };
      pos.set(root, spot);
      targets.set(root, spot);
      missing.delete(root);
      continue;
    }

    for (const [p, kids] of groups) {
      const c = pos.get(p)!;
      // tidy the loose leaves already hanging off this parent together with the newcomers
      const siblings = (outs.get(p) ?? []).filter(
        (s) => loose.has(s) && pos.has(s) && !missing.has(s) && (parentOf.get(s) ?? parents.get(s)) === p && !(outs.get(s) ?? []).some((g) => pos.has(g))
      );
      const group = [...new Set([...siblings, ...kids])].sort((a, b) => (sortKey(entities[a]) < sortKey(entities[b]) ? -1 : 1));
      const g = grandFor(p);
      const gp = g ? pos.get(g) : undefined;
      const far = gp && Math.hypot(c.x - gp.x, c.y - gp.y) > 0.25;
      const inGroup = new Set(group);
      const reach = (far ? ARC0 + ARC_STEP * 4 : RING0 + RING_STEP * 5) + 1;
      const avoid: XY[] = [];
      for (const [id, q] of pos) if (id !== p && !inGroup.has(id) && Math.abs(q.x - c.x) < reach && Math.abs(q.y - c.y) < reach) avoid.push(q);
      const slots = far ? arcSlots(c, gp!, group.length, avoid) : ringSlots(c, group.length, avoid);
      group.forEach((id, i) => {
        // the slot generators give up after 60 rings; anything past that waits beside its parent for the collision pass
        const spot = slots[i] ?? { x: c.x + RING0 + i * 0.01, y: c.y };
        pos.set(id, spot);
        targets.set(id, spot);
        parents.set(id, p);
        fixed.delete(id);
        missing.delete(id);
      });
    }
  }

  if (req.relax !== false) relax(pos, fixed, entities, req.kinds);

  const out = new Map<string, XY>();
  for (const id of targets.keys()) out.set(id, fromSlot(pos.get(id)!));
  return { targets: out, parents };
}

/** A spot to the right of everything, for a new cluster that is not linked to anything yet. */
function freeSpot(pos: Map<string, XY>): XY {
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { x: maxX + RING0 + 1.6, y: (minY + maxY) / 2 };
}

/** Push new nodes off each other and off fixed ones. Fixed nodes never move. */
function relax(pos: Map<string, XY>, fixed: Set<string>, entities: Record<string, Entity>, kinds?: Map<string, "note" | "image">) {
  const nodes: SimNode[] = [];
  for (const [id, p] of pos) {
    const n: SimNode = { id, x: p.x, y: p.y, tx: p.x, ty: p.y, r: collisionRadius(entities[id], kinds?.get(id)) };
    if (fixed.has(id)) {
      n.fx = p.x;
      n.fy = p.y;
    }
    nodes.push(n);
  }
  if (nodes.length < 2 || nodes.length === fixed.size) return;
  const sim = forceSimulation(nodes)
    .stop()
    .velocityDecay(0.45)
    .force(
      "collide",
      forceCollide<SimNode>((n) => n.r)
        .strength(0.9)
        .iterations(2)
    )
    .force("x", forceX<SimNode>((n) => n.tx).strength(0.12))
    .force("y", forceY<SimNode>((n) => n.ty).strength(0.12));
  const ticks = nodes.length > 400 ? 40 : 90;
  for (let i = 0; i < ticks; i++) sim.tick();
  for (const n of nodes) if (!fixed.has(n.id)) pos.set(n.id, { x: n.x ?? n.tx, y: n.y ?? n.ty });
}
