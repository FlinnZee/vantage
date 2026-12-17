// Pure helpers for folding engine results into a case. No store access here,
// so they are easy to reason about and reuse for stored (closed) cases.

import type { ActivityItem, CaseDoc, CaseMeta, Confidence, Edge, Entity, Finding, GeoPoint, ImageItem, NoteItem, TimePoint } from "../engine/types";
import { ENTITY_TYPES, SEVERITY_RANK } from "../engine/types";

const CONF_RANK: Record<Confidence, number> = { unverified: 0, likely: 1, confirmed: 2 };
const ACTIVITY_CAP = 500;

function mergeFindings(a: Finding[] = [], b: Finding[] = []): Finding[] | undefined {
  const seen = new Set(a.map((f) => `${f.label}|${f.value}`));
  const out = [...a];
  for (const f of b) {
    const k = `${f.label}|${f.value}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(f);
    }
  }
  return out.length ? out : undefined;
}

function mergeTimes(a: TimePoint[] = [], b: TimePoint[] = []): TimePoint[] | undefined {
  const seen = new Set(a.map((t) => `${t.label}|${t.at}`));
  const out = [...a];
  for (const t of b) if (!seen.has(`${t.label}|${t.at}`)) out.push(t);
  return out.length ? out : undefined;
}

function minDepth(a?: number, b?: number): number | undefined {
  if (a == null) return b;
  if (b == null) return a;
  return Math.min(a, b);
}

export function mergeEntity(prev: Entity | undefined, next: Entity): Entity {
  if (!prev) {
    return { ...next, sources: next.sources ?? (next.source ? [next.source] : undefined) };
  }
  const sources = Array.from(new Set([...(prev.sources ?? []), ...(prev.source ? [prev.source] : []), ...(next.sources ?? []), ...(next.source ? [next.source] : [])]));
  const conf =
    prev.confidence && next.confidence
      ? CONF_RANK[next.confidence] > CONF_RANK[prev.confidence]
        ? next.confidence
        : prev.confidence
      : prev.confidence ?? next.confidence;
  return {
    ...prev,
    // a richer label from a better source replaces a bare value
    label: prev.label === prev.value && next.label !== next.value ? next.label : prev.label,
    sources: sources.length ? sources : undefined,
    props: { ...(next.props ?? {}), ...(prev.props ?? {}) },
    findings: mergeFindings(prev.findings, next.findings),
    times: mergeTimes(prev.times, next.times),
    confidence: conf,
    method: conf === next.confidence && next.method ? next.method : prev.method ?? next.method,
    geo: prev.geo ?? next.geo,
    avatar: prev.avatar ?? next.avatar,
    url: prev.url ?? next.url,
    depth: minDepth(prev.depth, next.depth),
    seed: prev.seed || next.seed || undefined,
  };
}

/** Fold a batch of entities and edges into a case. Idempotent: replaying a batch changes nothing. */
export function applyBatch(doc: CaseDoc, entities: Entity[], edges: Edge[]): CaseDoc {
  if (!entities.length && !edges.length) return doc;
  const ents = { ...doc.entities };
  for (const e of entities) ents[e.id] = mergeEntity(ents[e.id], e);
  const eds = { ...doc.edges };
  for (const ed of edges) {
    if (ed.source === ed.target) continue;
    if (!ents[ed.source] || !ents[ed.target]) continue;
    if (!eds[ed.id]) eds[ed.id] = ed;
  }
  return { ...doc, entities: ents, edges: eds, updatedAt: Date.now() };
}

export function pushActivity(doc: CaseDoc, items: ActivityItem[]): CaseDoc {
  if (!items.length) return doc;
  const activity = [...items.reverse(), ...doc.activity].slice(0, ACTIVITY_CAP);
  return { ...doc, activity };
}

export function removeEntities(doc: CaseDoc, ids: string[]): CaseDoc {
  const drop = new Set(ids);
  const ents = { ...doc.entities };
  const pos = { ...doc.positions };
  for (const id of drop) {
    delete ents[id];
    delete pos[id];
  }
  const eds: Record<string, Edge> = {};
  for (const [k, ed] of Object.entries(doc.edges)) if (!drop.has(ed.source) && !drop.has(ed.target)) eds[k] = ed;
  return {
    ...doc,
    entities: ents,
    edges: eds,
    positions: pos,
    pinned: doc.pinned.filter((p) => !drop.has(p)),
    seedId: doc.seedId && drop.has(doc.seedId) ? undefined : doc.seedId,
    updatedAt: Date.now(),
  };
}

export function metaOf(doc: CaseDoc): CaseMeta {
  const ents = Object.values(doc.entities);
  const seed = doc.seedId ? doc.entities[doc.seedId] : ents.find((e) => e.seed);
  return {
    id: doc.id,
    name: doc.name,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    seedType: seed?.type,
    seedValue: seed?.value,
    entityCount: ents.length,
    findingCount: ents.reduce((n, e) => n + (e.findings?.length ?? 0), 0),
    demo: doc.demo,
  };
}

/** Anything on the board: results, notes or photos. A case with none of them has nothing to lose. */
export function hasContent(doc: CaseDoc): boolean {
  return Object.keys(doc.entities).length > 0 || Object.keys(doc.notes).length > 0 || Object.keys(doc.images).length > 0;
}

export function blankCase(id: string, name = "Untitled case"): CaseDoc {
  const now = Date.now();
  return {
    id,
    name,
    createdAt: now,
    updatedAt: now,
    entities: {},
    edges: {},
    positions: {},
    notes: {},
    images: {},
    activity: [],
    pinned: [],
    version: 2,
  };
}

/** Accept a case file from disk. Throws with a readable reason when it is not one. */
export function parseCaseFile(text: string, newId: string): CaseDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  const d = raw as Partial<CaseDoc> & { vantage?: string };
  if (!d || typeof d !== "object" || typeof d.entities !== "object" || typeof d.edges !== "object") {
    throw new Error("The file is not a Vantage case.");
  }
  const base = blankCase(newId, typeof d.name === "string" ? d.name : "Imported case");
  const clean = cleanImport(d);
  return {
    ...base,
    seedId: typeof d.seedId === "string" ? d.seedId : undefined,
    ...clean,
    activity: cleanActivity(d.activity),
    pinned: Array.isArray(d.pinned) ? d.pinned.filter((p): p is string => typeof p === "string" && !!clean.entities[p]) : [],
    createdAt: typeof d.createdAt === "number" ? d.createdAt : base.createdAt,
  };
}

const KNOWN_TYPES = new Set<string>(ENTITY_TYPES);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const strings = (v: unknown): Record<string, string> | undefined =>
  isObj(v) ? Object.fromEntries(Object.entries(v).filter((kv): kv is [string, string] => typeof kv[1] === "string")) : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
// `in` would also accept "toString" and friends from the prototype
const own = (table: object, k: unknown): boolean => typeof k === "string" && Object.prototype.hasOwnProperty.call(table, k);
const ACTIVITY_KINDS = new Set<string>(["run", "source", "expand", "note", "image", "manual", "system"]);
const SOURCE_STATES = new Set<string>(["queued", "running", "done", "empty", "error", "skipped", "limited"]);
const GEO_PRECISIONS = new Set<string>(["exact", "city", "region", "country"]);
// the furthest a Date reaches either side of 1970; past it toISOString throws
const MAX_TIME = 8.64e15;

function cleanGeo(v: unknown): GeoPoint | undefined {
  if (!isObj(v) || !isNum(v.lat) || !isNum(v.lon) || Math.abs(v.lat) > 90 || Math.abs(v.lon) > 180) return undefined;
  return {
    lat: v.lat,
    lon: v.lon,
    // the views trim and join the label as text
    label: str(v.label),
    precision: typeof v.precision === "string" && GEO_PRECISIONS.has(v.precision) ? (v.precision as GeoPoint["precision"]) : undefined,
  };
}

/** The log is rendered as text and sorted by time, so anything without both is dropped. */
function cleanActivity(v: unknown): ActivityItem[] {
  if (!Array.isArray(v)) return [];
  const out: ActivityItem[] = [];
  for (const [i, a] of v.entries()) {
    if (!isObj(a) || typeof a.text !== "string" || !isNum(a.at) || Math.abs(a.at) > MAX_TIME) continue;
    out.push({
      id: typeof a.id === "string" ? a.id : `imported_${i}`,
      at: a.at,
      kind: typeof a.kind === "string" && ACTIVITY_KINDS.has(a.kind) ? (a.kind as ActivityItem["kind"]) : "system",
      text: a.text,
      state: typeof a.state === "string" && SOURCE_STATES.has(a.state) ? (a.state as ActivityItem["state"]) : undefined,
      ms: isNum(a.ms) ? a.ms : undefined,
      count: isNum(a.count) ? a.count : undefined,
      entityId: str(a.entityId),
    });
    if (out.length >= ACTIVITY_CAP) break;
  }
  return out.sort((x, y) => y.at - x.at);
}

/**
 * Keep only what the views can draw. A file edited by hand, or written by a newer
 * version with kinds this one does not know, would otherwise take the views down.
 */
function cleanImport(d: Partial<CaseDoc>): Pick<CaseDoc, "entities" | "edges" | "positions" | "notes" | "images"> {
  const entities: Record<string, Entity> = {};
  for (const [key, raw] of Object.entries(isObj(d.entities) ? d.entities : {})) {
    if (!isObj(raw) || typeof raw.type !== "string" || !KNOWN_TYPES.has(raw.type) || typeof raw.value !== "string") continue;
    const e = raw as unknown as Entity;
    const id = typeof e.id === "string" ? e.id : key;
    entities[id] = {
      ...e,
      id,
      label: typeof e.label === "string" && e.label ? e.label : e.value,
      source: str(e.source),
      sources: Array.isArray(e.sources) ? e.sources.filter((x) => typeof x === "string") : undefined,
      // every view looks these up in a table keyed by the known values, so an unknown one would throw
      confidence: own(CONF_RANK, e.confidence) ? e.confidence : undefined,
      method: str(e.method),
      url: str(e.url),
      avatar: str(e.avatar),
      depth: isNum(e.depth) ? e.depth : undefined,
      findings: Array.isArray(e.findings)
        ? e.findings
            .filter((f) => isObj(f) && typeof f.label === "string")
            .map((f) => ({
              label: f.label,
              value: f.value == null ? "" : String(f.value),
              severity: own(SEVERITY_RANK, f.severity) ? f.severity : "info",
              source: str(f.source) ?? "Imported",
            }))
        : undefined,
      times: Array.isArray(e.times)
        ? e.times.filter((t) => isObj(t) && typeof t.at === "string").map((t) => ({ at: t.at, label: str(t.label) ?? "" }))
        : undefined,
      props: strings(e.props),
      geo: cleanGeo(e.geo),
    };
  }
  const edges: Record<string, Edge> = {};
  for (const raw of Object.values(isObj(d.edges) ? d.edges : {})) {
    if (!isObj(raw) || typeof raw.source !== "string" || typeof raw.target !== "string") continue;
    if (!entities[raw.source] || !entities[raw.target] || raw.source === raw.target) continue;
    const ed = raw as unknown as Edge;
    const id = typeof ed.id === "string" ? ed.id : `${ed.source}>${ed.target}`;
    edges[id] = { ...ed, id, label: str(ed.label) };
  }
  const positions: CaseDoc["positions"] = {};
  for (const [id, p] of Object.entries(isObj(d.positions) ? d.positions : {})) if (isObj(p) && isNum(p.x) && isNum(p.y) && entities[id]) positions[id] = { x: p.x, y: p.y };
  const notes: Record<string, NoteItem> = {};
  for (const [key, raw] of Object.entries(isObj(d.notes) ? d.notes : {})) {
    if (!isObj(raw) || !isNum(raw.x) || !isNum(raw.y)) continue;
    const n = raw as unknown as NoteItem;
    const id = typeof n.id === "string" ? n.id : key;
    notes[id] = { ...n, id, text: typeof n.text === "string" ? n.text : "", createdAt: isNum(n.createdAt) ? n.createdAt : Date.now() };
  }
  const images: Record<string, ImageItem> = {};
  for (const [key, raw] of Object.entries(isObj(d.images) ? d.images : {})) {
    // only the small preview Vantage made itself; never a link out to somewhere else
    if (!isObj(raw) || !isNum(raw.x) || !isNum(raw.y) || typeof raw.thumb !== "string" || !raw.thumb.startsWith("data:image/")) continue;
    const img = raw as unknown as ImageItem;
    const id = typeof img.id === "string" ? img.id : key;
    images[id] = {
      ...img,
      id,
      name: typeof img.name === "string" ? img.name : "Photo",
      exif: strings(img.exif),
      createdAt: isNum(img.createdAt) ? img.createdAt : Date.now(),
    };
  }
  return { entities, edges, positions, notes, images };
}
