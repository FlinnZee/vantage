// Land points for the dot-matrix globe.
//
// We sample a latitude/longitude grid and keep the points that fall on land
// (world-atlas land-110m). The longitude step widens toward the poles by
// 1/cos(lat) so the dots stay evenly spaced on the sphere instead of bunching up
// at the top and bottom.
//
// Testing every grid point with d3's spherical geoContains takes seconds (the
// Eurasia ring alone has 1,300 vertices), so each row is scanned instead: the
// row's crossings with every polygon edge give the land intervals directly.
// That treats edges as straight in lon/lat, which can differ from the true
// great-circle edge by a fraction of a dot, so points right at a coastline are
// settled with geoContains against that one polygon. The work runs in idle
// slices and streams out row by row; the result is cached for the life of the
// page, so opening the globe a second time is instant.

import { geoContains } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import landTopo from "world-atlas/land-110m.json";

/** Grid spacing in degrees. 1.2° gives about 8.3k land points: each dot stays legible at the globe's fitted size. */
export const LAND_STEP_DEG = 1.2;

interface Piece {
  shape: Feature<Polygon>;
  /** flat edge list in unwrapped longitude: x1, y1, x2, y2, ... */
  edges: Float64Array;
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export interface LandSnapshot {
  /** unit vectors, xyz per point; y is north */
  dirs: Float32Array;
  /** 0..1 grey variation per point */
  shade: Float32Array;
  count: number;
  done: boolean;
}

const rows: number[] = [];
for (let lat = -90 + LAND_STEP_DEG / 2; lat < 90; lat += LAND_STEP_DEG) rows.push(lat);

/** Upper bound on points: the whole grid, ocean included. */
const CAPACITY = rows.reduce((n, lat) => n + Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / LAND_STEP_DEG)), 0);

const snapshot: LandSnapshot = {
  dirs: new Float32Array(CAPACITY * 3),
  shade: new Float32Array(CAPACITY),
  count: 0,
  done: false,
};

const listeners = new Set<(s: LandSnapshot) => void>();
let started = false;

/**
 * Unwrap a ring's longitudes so consecutive points never jump by more than
 * 180°. A ring around a pole (Antarctica) then ends 360° from where it began;
 * close it along the pole so it becomes an ordinary planar ring.
 */
function unwrapRing(ring: Position[]): number[][] {
  const out: number[][] = [];
  let offset = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (i > 0) {
      const dx = x + offset - out[i - 1][0];
      if (dx > 180) offset -= 360;
      else if (dx < -180) offset += 360;
    }
    out.push([x + offset, y]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (Math.abs(last[0] - first[0]) > 180) {
    const poleLat = out.reduce((s, p) => s + p[1], 0) < 0 ? -90 : 90;
    out.push([last[0], poleLat], [first[0], poleLat], [first[0], first[1]]);
  }
  return out;
}

function pieces(): Piece[] {
  const topo = landTopo as unknown as Topology;
  const fc = feature(topo, topo.objects.land) as unknown as { features: Feature<Polygon | MultiPolygon>[] };
  const out: Piece[] = [];
  for (const f of fc.features) {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const coordinates of polys) {
      const flat: number[] = [];
      let latMin = 90;
      let latMax = -90;
      let lonMin = Infinity;
      let lonMax = -Infinity;
      for (const ring of coordinates) {
        const u = unwrapRing(ring);
        for (let i = 0; i < u.length - 1; i++) {
          flat.push(u[i][0], u[i][1], u[i + 1][0], u[i + 1][1]);
          latMin = Math.min(latMin, u[i][1]);
          latMax = Math.max(latMax, u[i][1]);
          lonMin = Math.min(lonMin, u[i][0]);
          lonMax = Math.max(lonMax, u[i][0]);
        }
      }
      out.push({
        shape: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates } },
        edges: Float64Array.from(flat),
        latMin,
        latMax,
        lonMin,
        lonMax,
      });
    }
  }
  return out;
}

interface Span {
  a: number;
  b: number;
  piece: Piece;
}

/** Land intervals along one row of latitude, in true longitude [-180, 180]. */
function rowSpans(list: Piece[], lat: number, xs: number[], out: Span[]): void {
  out.length = 0;
  for (const piece of list) {
    if (lat < piece.latMin || lat > piece.latMax) continue;
    xs.length = 0;
    const e = piece.edges;
    for (let i = 0; i < e.length; i += 4) {
      const y1 = e[i + 1];
      const y2 = e[i + 3];
      if (y1 <= lat !== y2 <= lat) xs.push(e[i] + ((lat - y1) / (y2 - y1)) * (e[i + 2] - e[i]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // an unwrapped piece can reach past ±180; fold it back onto the real range
      for (const shift of [-360, 0, 360]) {
        const a = Math.max(-180, xs[k] + shift);
        const b = Math.min(180, xs[k + 1] + shift);
        if (a < b) out.push({ a, b, piece });
      }
    }
  }
}

/** Cheap stable hash so the grey variation is the same on every launch. */
function hash(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function emit() {
  for (const l of listeners) l(snapshot);
}

type IdleHandle = { timeRemaining: () => number };
const idle: (cb: (d: IdleHandle) => void) => void =
  typeof window !== "undefined" && "requestIdleCallback" in window
    ? (cb) => window.requestIdleCallback(cb, { timeout: 60 })
    : (cb) => window.setTimeout(() => cb({ timeRemaining: () => 8 }), 0);

function start() {
  if (started) return;
  started = true;
  let list: Piece[] | null = null;
  let row = 0;
  const D = Math.PI / 180;
  const xs: number[] = [];
  const spans: Span[] = [];

  const work = (deadline: IdleHandle) => {
    // building the polygon list is a few milliseconds itself, so it gets a slice of its own
    if (!list) {
      list = pieces();
      idle(work);
      return;
    }
    const sliceEnd = performance.now() + Math.max(8, Math.min(14, deadline.timeRemaining()));
    while (row < rows.length && performance.now() < sliceEnd) {
      const lat = rows[row];
      const cols = Math.max(1, Math.round((360 * Math.cos(lat * D)) / LAND_STEP_DEG));
      const lonStep = 360 / cols;
      const edgeBand = lonStep * 0.35;
      const cl = Math.cos(lat * D);
      const sl = Math.sin(lat * D);
      rowSpans(list, lat, xs, spans);
      for (let c = 0; c < cols; c++) {
        const lon = -180 + (c + 0.5) * lonStep;
        let land = false;
        for (const s of spans) {
          if (lon < s.a - edgeBand || lon > s.b + edgeBand) continue;
          const nearEdge = lon - s.a < edgeBand || s.b - lon < edgeBand;
          land = nearEdge ? geoContains(s.piece.shape, [lon, lat]) : true;
          if (land) break;
        }
        if (!land) continue;
        const i = snapshot.count++;
        snapshot.dirs[i * 3] = cl * Math.sin(lon * D);
        snapshot.dirs[i * 3 + 1] = sl;
        snapshot.dirs[i * 3 + 2] = cl * Math.cos(lon * D);
        snapshot.shade[i] = hash(lat, lon);
      }
      row++;
    }
    if (row >= rows.length) snapshot.done = true;
    emit();
    if (!snapshot.done) idle(work);
  };
  idle(work);
}

/**
 * Subscribe to the land points as they are found. The callback fires right away
 * with whatever is ready (everything, after the first time) and again after each
 * slice until done.
 */
export function subscribeLand(cb: (s: LandSnapshot) => void): () => void {
  listeners.add(cb);
  start();
  cb(snapshot);
  return () => listeners.delete(cb);
}
