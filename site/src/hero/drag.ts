// Dragging a tile after the run, as on the app's board: it lifts, follows the
// pointer across the tilted plane with its wires attached, and stays where it
// is dropped until Replay. Mouse and pen only; a finger still scrolls the page.

import { entity } from "../data/demo";
import type { Pt } from "./geometry";
import { sizeOf } from "./Board";
import type { AfterContext } from "./after";

/** Past this many pixels a press is a drag; under it, it is a click. */
const THRESHOLD = 4;
/** The release carries the tile on for this long before the spring takes it. */
const CARRY_S = 0.12;
/** The same spring as --spring-drag: k 170, c 16. */
const K = 170;
const C = 16;

interface Held {
  tile: HTMLElement;
  label: string;
  id: number;
  x0: number;
  y0: number;
  /** where it was before this drag */
  start: Pt;
  pos: Pt;
  /** screen pixels to design pixels at this tile */
  inv: [number, number, number, number];
  live: boolean;
  trail: { t: number; x: number; y: number }[];
}

interface Settling {
  x: number;
  y: number;
  vx: number;
  vy: number;
  to: Pt;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function startDrag({ host, board, p, dragging }: AfterContext): () => void {
  let held: Held | null = null;
  const settling = new Map<string, Settling>();
  let raf = 0;
  let last = 0;
  let swallow = false;

  /** Keeps the tile on the board, clear of the pill. */
  const keep = (label: string, x: number, y: number): Pt => {
    const spot = p.tiles[label];
    const half = sizeOf(p, entity(label)) / 2;
    return { x: clamp(x, half - spot.x, p.w - half - spot.x), y: clamp(y, half - spot.y, p.pill.y - 20 - spot.y) };
  };

  // How far the tile moves on screen for a design pixel, read at the tile itself,
  // so the camera, the perspective, the stage's scale and the lean are all in it.
  // Three layouts, in the pointerdown, before anything paints.
  const calibrate = (tile: HTMLElement, o: Pt): Held["inv"] => {
    const face = tile.querySelector(".hb-face") ?? tile;
    const centre = () => {
      const r = face.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    };
    const [cx, cy] = centre();
    tile.style.translate = `${o.x + 10}px ${o.y}px`;
    const [ax, ay] = centre();
    tile.style.translate = `${o.x}px ${o.y + 10}px`;
    const [bx, by] = centre();
    tile.style.translate = o.x || o.y ? `${o.x}px ${o.y}px` : "";
    const m00 = (ax - cx) / 10;
    const m10 = (ay - cy) / 10;
    const m01 = (bx - cx) / 10;
    const m11 = (by - cy) / 10;
    const det = m00 * m11 - m01 * m10 || 1;
    return [m11 / det, -m01 / det, -m10 / det, m00 / det];
  };

  const step = (now: number) => {
    const dt = Math.min(0.032, (now - last) / 1000);
    last = now;
    for (const [label, s] of settling) {
      s.vx += (K * (s.to.x - s.x) - C * s.vx) * dt;
      s.vy += (K * (s.to.y - s.y) - C * s.vy) * dt;
      const next = keep(label, s.x + s.vx * dt, s.y + s.vy * dt);
      // against the edge of the board it stops on that axis
      if (next.x !== s.x + s.vx * dt) s.vx = 0;
      if (next.y !== s.y + s.vy * dt) s.vy = 0;
      s.x = next.x;
      s.y = next.y;
      if (Math.abs(s.to.x - s.x) + Math.abs(s.to.y - s.y) < 0.1 && Math.abs(s.vx) + Math.abs(s.vy) < 3) {
        board.moveTile(label, s.to.x, s.to.y);
        settling.delete(label);
      } else board.moveTile(label, s.x, s.y);
    }
    if (settling.size) raf = requestAnimationFrame(step);
    else {
      raf = 0;
      if (!held?.live) dragging(false);
    }
  };

  const settle = (label: string, from: Pt, to: Pt, v: Pt) => {
    settling.set(label, { x: from.x, y: from.y, vx: v.x, vy: v.y, to });
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(step);
    }
  };

  const down = (e: PointerEvent) => {
    if (held || e.button !== 0 || (e.pointerType !== "mouse" && e.pointerType !== "pen")) return;
    const tile = (e.target as Element).closest<HTMLElement>(".hb-tile[data-landed]");
    const label = tile?.dataset.label;
    if (!tile || !label || !host.contains(tile)) return;
    // caught while it settles: it stops where it is
    settling.delete(label);
    const start = { ...board.offset(label) };
    board.moveTile(label, start.x, start.y);
    held = { tile, label, id: e.pointerId, x0: e.clientX, y0: e.clientY, start, pos: start, inv: calibrate(tile, start), live: false, trail: [] };
    tile.setPointerCapture(e.pointerId);
  };

  const move = (e: PointerEvent) => {
    if (!held || e.pointerId !== held.id) return;
    const sx = e.clientX - held.x0;
    const sy = e.clientY - held.y0;
    if (!held.live) {
      if (Math.hypot(sx, sy) < THRESHOLD) return;
      held.live = true;
      held.tile.setAttribute("data-drag", "");
      dragging(true);
    }
    const [a, b, c, d] = held.inv;
    held.pos = keep(held.label, held.start.x + a * sx + b * sy, held.start.y + c * sx + d * sy);
    board.moveTile(held.label, held.pos.x, held.pos.y);
    held.trail.push({ t: e.timeStamp, x: held.pos.x, y: held.pos.y });
    while (held.trail.length > 2 && e.timeStamp - held.trail[0].t > 100) held.trail.shift();
  };

  /** Design pixels per second over the last moments of the drag; nothing if the pointer had stopped. */
  const velocity = (h: Held, now: number): Pt => {
    const t = h.trail;
    if (t.length < 2 || now - t[t.length - 1].t > 60) return { x: 0, y: 0 };
    const a = t[0];
    const b = t[t.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0.008 ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 };
  };

  const letGo = (e: PointerEvent, cancelled: boolean) => {
    if (!held || e.pointerId !== held.id) return;
    const h = held;
    held = null;
    if (h.tile.hasPointerCapture(h.id)) h.tile.releasePointerCapture(h.id);
    if (!h.live) return;
    h.tile.removeAttribute("data-drag");
    // the click that follows a drag is not a click on the tile
    swallow = true;
    window.setTimeout(() => (swallow = false), 0);
    const v = cancelled ? { x: 0, y: 0 } : velocity(h, e.timeStamp);
    settle(h.label, h.pos, keep(h.label, h.pos.x + v.x * CARRY_S, h.pos.y + v.y * CARRY_S), v);
  };
  const up = (e: PointerEvent) => letGo(e, false);
  const cancel = (e: PointerEvent) => letGo(e, true);

  const click = (e: MouseEvent) => {
    if (!swallow) return;
    swallow = false;
    e.stopPropagation();
    e.preventDefault();
  };

  // Esc puts the tile back where the drag started
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !held?.live) return;
    const h = held;
    held = null;
    if (h.tile.hasPointerCapture(h.id)) h.tile.releasePointerCapture(h.id);
    h.tile.removeAttribute("data-drag");
    settle(h.label, h.pos, h.start, { x: 0, y: 0 });
  };

  host.addEventListener("pointerdown", down);
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerup", up);
  host.addEventListener("pointercancel", cancel);
  host.addEventListener("lostpointercapture", cancel);
  host.addEventListener("click", click, true);
  window.addEventListener("keydown", key);
  return () => {
    host.removeEventListener("pointerdown", down);
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerup", up);
    host.removeEventListener("pointercancel", cancel);
    host.removeEventListener("lostpointercapture", cancel);
    host.removeEventListener("click", click, true);
    window.removeEventListener("keydown", key);
    cancelAnimationFrame(raf);
    for (const [label, s] of settling) board.moveTile(label, s.to.x, s.to.y);
    settling.clear();
    held?.tile.removeAttribute("data-drag");
    held = null;
  };
}
