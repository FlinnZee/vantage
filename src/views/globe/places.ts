// Turns the case into what the globe draws: places (entities with a position),
// pins (places that share a spot are one pin), and arcs between pins that the
// case links together.

import type { CaseDoc, Entity, GeoPoint } from "../../engine/types";
import { isAlarm } from "../../lib/entity";

export type PinTone = "mint" | "alarm" | "grey";
export type Precision = NonNullable<GeoPoint["precision"]>;

export interface Pin {
  key: string;
  lat: number;
  lon: number;
  /** every entity at this spot, most important first */
  members: Entity[];
  precision: Precision;
  /** strongest state among members, ignoring selection (that is applied live) */
  tone: Exclude<PinTone, "mint"> | "seed";
}

export interface Arc {
  key: string;
  from: Pin;
  to: Pin;
}

const PRECISION_RANK: Record<Precision, number> = { exact: 0, city: 1, region: 2, country: 3 };

export const PRECISION_LABEL: Record<Precision, string> = {
  exact: "Exact point",
  city: "City",
  region: "Region",
  country: "Country",
};

/** A position we can draw: real numbers on the actual globe. Anything else is bad data and stays off it. */
export function hasGeo(e: Entity): e is Entity & { geo: GeoPoint } {
  const g = e.geo;
  return !!g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180;
}

export function precisionOf(e: Entity): Precision {
  const p = e.geo?.precision;
  // a hand-edited case file can carry any string here
  return p && Object.prototype.hasOwnProperty.call(PRECISION_RANK, p) ? p : "city";
}

/** The place name a source gave, if it is usable text. */
export function placeName(e: Entity): string | null {
  const l = e.geo?.label;
  return typeof l === "string" && l.trim() ? l : null;
}

/** Entities that are the seed or hang directly off it. */
export function seedCircle(doc: CaseDoc): Set<string> {
  const seeds = new Set(Object.values(doc.entities).filter((e) => e.seed || e.id === doc.seedId).map((e) => e.id));
  const out = new Set(seeds);
  for (const ed of Object.values(doc.edges)) {
    if (seeds.has(ed.source)) out.add(ed.target);
    if (seeds.has(ed.target)) out.add(ed.source);
  }
  return out;
}

function rank(e: Entity, seedish: Set<string>): number {
  if (isAlarm(e)) return 0;
  if (seedish.has(e.id)) return 1;
  if (e.confidence === "confirmed") return 2;
  return 3;
}

export function placesOf(doc: CaseDoc): Entity[] {
  return Object.values(doc.entities)
    .filter(hasGeo)
    .sort((a, b) => Number(isAlarm(b)) - Number(isAlarm(a)) || (a.depth ?? 0) - (b.depth ?? 0) || String(a.label).localeCompare(String(b.label)));
}

export function buildPins(places: Entity[], seedish: Set<string>): { pins: Pin[]; pinOf: Map<string, Pin> } {
  const byKey = new Map<string, Pin>();
  const pinOf = new Map<string, Pin>();
  for (const e of places) {
    const g = e.geo!;
    // about 1 km at the equator: two results for the same address share a pin
    const key = `${g.lat.toFixed(2)},${g.lon.toFixed(2)}`;
    let pin = byKey.get(key);
    if (!pin) {
      pin = { key, lat: g.lat, lon: g.lon, members: [], precision: precisionOf(e), tone: "grey" };
      byKey.set(key, pin);
    }
    pin.members.push(e);
    if (PRECISION_RANK[precisionOf(e)] < PRECISION_RANK[pin.precision]) pin.precision = precisionOf(e);
    pinOf.set(e.id, pin);
  }
  for (const pin of byKey.values()) {
    pin.members.sort((a, b) => rank(a, seedish) - rank(b, seedish));
    pin.tone = pin.members.some(isAlarm) ? "alarm" : pin.members.some((m) => seedish.has(m.id)) ? "seed" : "grey";
  }
  return { pins: [...byKey.values()], pinOf };
}

/**
 * Arcs join places that the case connects. From each place we walk the case's
 * links outward, through results that have no position, and stop at the first
 * ring of hops that reaches another place: those nearest geo-bearing relatives
 * get an arc, nothing further away does. An IP in Berlin found from a domain
 * that also resolves to Singapore gets one arc to Singapore, not one to every
 * place anywhere in the case.
 */
export function buildArcs(doc: CaseDoc, pinOf: Map<string, Pin>, maxHops = 4, perPlace = 3, cap = 60): Arc[] {
  const adj = new Map<string, string[]>();
  for (const ed of Object.values(doc.edges)) {
    if (!doc.entities[ed.source] || !doc.entities[ed.target]) continue;
    (adj.get(ed.source) ?? adj.set(ed.source, []).get(ed.source)!).push(ed.target);
    (adj.get(ed.target) ?? adj.set(ed.target, []).get(ed.target)!).push(ed.source);
  }
  const arcs = new Map<string, Arc>();
  for (const [startId, startPin] of pinOf) {
    const seen = new Set([startId]);
    let frontier = [startId];
    for (let hop = 0; hop < maxHops && frontier.length; hop++) {
      const next: string[] = [];
      const found: Pin[] = [];
      for (const id of frontier) {
        for (const n of adj.get(id) ?? []) {
          if (seen.has(n)) continue;
          seen.add(n);
          const pin = pinOf.get(n);
          if (!pin) next.push(n);
          else if (pin !== startPin && !found.includes(pin)) found.push(pin);
        }
      }
      if (found.length) {
        for (const pin of found.slice(0, perPlace)) {
          const [a, b] = startPin.key < pin.key ? [startPin, pin] : [pin, startPin];
          const key = `${a.key}|${b.key}`;
          if (!arcs.has(key)) arcs.set(key, { key, from: a, to: b });
        }
        break;
      }
      frontier = next;
    }
    if (arcs.size >= cap) break;
  }
  return [...arcs.values()].slice(0, cap);
}

export function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}°${ns} ${Math.abs(lon).toFixed(4)}°${ew}`;
}
