// Pure helpers for folding engine results into a case. No store access here,
// so they are easy to reason about and reuse for stored (closed) cases.

import type { ActivityItem, CaseDoc, CaseMeta, Confidence, Edge, Entity, Finding, GeoPoint, ImageItem, NoteItem, TimePoint } from "../engine/types";
import { ENTITY_TYPES, SEVERITY_RANK } from "../engine/types";

const CONF_RANK: Record<Confidence, number> = { unverified: 0, likely: 1, confirmed: 2 };
const ACTIVITY_CAP = 500;

// ---------------------------------------------------------------- 2.1 additions to a case
//
// Everything below is optional, so a 2.0 case opens as it is, and 2.0 opens a 2.1 case and
// simply does not show these (a hand-drawn link then reads as an ordinary link).

/** A link in the case. One drawn by hand has `manual` set; it lives in `edges` like the rest. */
export interface LinkEdge extends Edge {
  manual?: boolean;
}

/** A photo on the board, with what 2.1 works out from the original file when it is dropped. */
export interface PhotoItem extends ImageItem {
  /** SHA-256 of the original file, lowercase hex */
  sha256?: string;
  /** perceptual hash: 16 lowercase hex characters */
  phash?: string;
  /** size of the original file in bytes */
  bytes?: number;
  mime?: string;
  /** the preview the camera stored inside the file, as a JPEG data URL */
  embedded?: string;
}

/** A case as 2.1 keeps it. Assignable both ways with CaseDoc. */
export interface Case extends Omit<CaseDoc, "edges" | "images"> {
  edges: Record<string, LinkEdge>;
  images: Record<string, PhotoItem>;
  /** entity id to the tags a person gave it, in the order they were added */
  tags?: Record<string, string[]>;
  /** entities marked as a target of the investigation */
  targets?: string[];
  /** entities hidden on the board (the other views still list them) */
  hidden?: string[];
}

/** The 2.1 marks for a set of entities, kept with a removal so undo can put them back. */
export interface Marks {
  tags: Record<string, string[]>;
  targets: string[];
  hidden: string[];
}

export const TAG_MAX = 32;
export const TAGS_PER_ENTITY = 16;
// 2.0 wrote this label on the link from "Add an entity here" when it was given something to link to
const HAND_LABEL = "linked by hand";

/** A tag as it is kept: one line, no control characters, at most TAG_MAX characters. */
export function cleanTag(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TAG_MAX);
}

export function isManual(ed: Edge): boolean {
  return (ed as LinkEdge).manual === true || ed.label === HAND_LABEL;
}

export function manualEdgeId(source: string, target: string): string {
  return `hand:${source}>${target}`;
}

/** Every tag in the case with how many entities carry it, most used first. */
export function tagCounts(doc: Pick<Case, "tags" | "entities">): { tag: string; count: number }[] {
  const m = new Map<string, { tag: string; count: number }>();
  for (const [id, list] of Object.entries(doc.tags ?? {})) {
    if (!doc.entities[id]) continue;
    for (const t of list) {
      const k = t.toLowerCase();
      const cur = m.get(k);
      if (cur) cur.count++;
      else m.set(k, { tag: t, count: 1 });
    }
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Add and remove tags on some entities. Tags compare without case; the first spelling stays. */
export function withTags(doc: Case, ids: string[], add: string[], remove: string[] = []): Case {
  const adding = add.map(cleanTag).filter(Boolean);
  const dropping = new Set(remove.map((t) => cleanTag(t).toLowerCase()));
  const tags = { ...(doc.tags ?? {}) };
  let changed = false;
  for (const id of ids) {
    if (!doc.entities[id]) continue;
    const before = tags[id] ?? [];
    let next = before.filter((t) => !dropping.has(t.toLowerCase()));
    for (const t of adding) if (next.length < TAGS_PER_ENTITY && !next.some((x) => x.toLowerCase() === t.toLowerCase())) next = [...next, t];
    if (next.length === before.length && next.every((t, i) => t === before[i])) continue;
    changed = true;
    if (next.length) tags[id] = next;
    else delete tags[id];
  }
  return changed ? { ...doc, tags, updatedAt: Date.now() } : doc;
}

function withList(doc: Case, key: "targets" | "hidden", ids: string[], on: boolean): Case {
  const cur = doc[key] ?? [];
  const set = new Set(cur);
  for (const id of ids) {
    if (on && doc.entities[id]) set.add(id);
    else if (!on) set.delete(id);
  }
  if (set.size === cur.length && cur.every((id) => set.has(id))) return doc;
  return { ...doc, [key]: [...set], updatedAt: Date.now() };
}

export const withTargets = (doc: Case, ids: string[], on: boolean) => withList(doc, "targets", ids, on);
export const withHidden = (doc: Case, ids: string[], on: boolean) => withList(doc, "hidden", ids, on);

/**
 * Draw a link by hand. Returns the case unchanged when the two are the same, one is missing, or
 * they are already linked either way round (a hand-drawn link is relabelled instead).
 */
export function withLink(doc: Case, source: string, target: string, label: string): Case {
  if (source === target || !doc.entities[source] || !doc.entities[target]) return doc;
  const clean = label.replace(/\s+/g, " ").trim().slice(0, 80) || HAND_LABEL;
  const existing = linkBetween(doc, source, target);
  if (existing) {
    if (!isManual(existing) || (existing.label === clean && existing.manual)) return doc;
    // a 2.0 hand link is known only by its label, so the flag has to go on before the label changes
    return { ...doc, edges: { ...doc.edges, [existing.id]: { ...existing, label: clean, manual: true } }, updatedAt: Date.now() };
  }
  const id = manualEdgeId(source, target);
  return { ...doc, edges: { ...doc.edges, [id]: { id, source, target, label: clean, manual: true } }, updatedAt: Date.now() };
}

export function withoutLink(doc: Case, id: string): Case {
  if (!doc.edges[id]) return doc;
  const edges = { ...doc.edges };
  delete edges[id];
  return { ...doc, edges, updatedAt: Date.now() };
}

/** The link between two entities, in either direction, if there is one. */
export function linkBetween(doc: Pick<Case, "edges">, a: string, b: string): LinkEdge | undefined {
  return Object.values(doc.edges).find((ed) => (ed.source === a && ed.target === b) || (ed.source === b && ed.target === a));
}

export function marksOf(doc: Case, ids: string[]): Marks {
  const want = new Set(ids);
  const tags: Record<string, string[]> = {};
  for (const id of ids) if (doc.tags?.[id]?.length) tags[id] = doc.tags[id];
  return { tags, targets: (doc.targets ?? []).filter((id) => want.has(id)), hidden: (doc.hidden ?? []).filter((id) => want.has(id)) };
}

/** Put marks back after an undo, for entities the case still has. */
export function restoreMarks(doc: Case, m: Partial<Marks> | undefined): Case {
  if (!m) return doc;
  let next = doc;
  for (const [id, list] of Object.entries(m.tags ?? {})) next = withTags(next, [id], list);
  if (m.targets?.length) next = withTargets(next, m.targets, true);
  if (m.hidden?.length) next = withHidden(next, m.hidden, true);
  return next;
}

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
export function applyBatch<D extends CaseDoc | Case>(doc: D, entities: Entity[], edges: Edge[]): D {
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

export function pushActivity<D extends CaseDoc | Case>(doc: D, items: ActivityItem[]): D {
  if (!items.length) return doc;
  const activity = [...items.reverse(), ...doc.activity].slice(0, ACTIVITY_CAP);
  return { ...doc, activity };
}

export function removeEntities(doc: Case, ids: string[]): Case {
  const drop = new Set(ids);
  const ents = { ...doc.entities };
  const pos = { ...doc.positions };
  for (const id of drop) {
    delete ents[id];
    delete pos[id];
  }
  const eds: Record<string, LinkEdge> = {};
  for (const [k, ed] of Object.entries(doc.edges)) if (!drop.has(ed.source) && !drop.has(ed.target)) eds[k] = ed;
  const tags = doc.tags ? { ...doc.tags } : undefined;
  if (tags) for (const id of drop) delete tags[id];
  return {
    ...doc,
    entities: ents,
    edges: eds,
    positions: pos,
    pinned: doc.pinned.filter((p) => !drop.has(p)),
    seedId: doc.seedId && drop.has(doc.seedId) ? undefined : doc.seedId,
    ...(tags ? { tags } : {}),
    ...(doc.targets ? { targets: doc.targets.filter((p) => !drop.has(p)) } : {}),
    ...(doc.hidden ? { hidden: doc.hidden.filter((p) => !drop.has(p)) } : {}),
    updatedAt: Date.now(),
  };
}

export function metaOf(doc: CaseDoc | Case): CaseMeta {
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
export function hasContent(doc: CaseDoc | Case): boolean {
  return Object.keys(doc.entities).length > 0 || Object.keys(doc.notes).length > 0 || Object.keys(doc.images).length > 0;
}

export function blankCase(id: string, name = "Untitled case"): Case {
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
export function parseCaseFile(text: string, newId: string): Case {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  const d = raw as Partial<Case> & { vantage?: string };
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
    ...cleanMarks(d, clean.entities),
    createdAt: typeof d.createdAt === "number" ? d.createdAt : base.createdAt,
  };
}

function idList(v: unknown, entities: Record<string, Entity>): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.filter((p): p is string => typeof p === "string" && !!entities[p]))];
  return out.length ? out : undefined;
}

/** Tags, targets and hidden entities from a file, for entities it actually has. */
function cleanMarks(d: Partial<Case>, entities: Record<string, Entity>): Pick<Case, "tags" | "targets" | "hidden"> {
  const out: Pick<Case, "tags" | "targets" | "hidden"> = {};
  if (isObj(d.tags)) {
    let doc: Case = { ...blankCase("import"), entities };
    for (const [id, list] of Object.entries(d.tags)) if (Array.isArray(list)) doc = withTags(doc, [id], list.filter((t): t is string => typeof t === "string"));
    if (doc.tags && Object.keys(doc.tags).length) out.tags = doc.tags;
  }
  const targets = idList(d.targets, entities);
  if (targets) out.targets = targets;
  const hidden = idList(d.hidden, entities);
  if (hidden) out.hidden = hidden;
  return out;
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
function cleanImport(d: Partial<Case>): Pick<Case, "entities" | "edges" | "positions" | "notes" | "images"> {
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
  const edges: Record<string, LinkEdge> = {};
  for (const raw of Object.values(isObj(d.edges) ? d.edges : {})) {
    if (!isObj(raw) || typeof raw.source !== "string" || typeof raw.target !== "string") continue;
    if (!entities[raw.source] || !entities[raw.target] || raw.source === raw.target) continue;
    const ed = raw as unknown as LinkEdge;
    const id = typeof ed.id === "string" ? ed.id : `${ed.source}>${ed.target}`;
    edges[id] = { ...ed, id, label: str(ed.label), manual: ed.manual === true ? true : undefined };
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
  const images: Record<string, PhotoItem> = {};
  for (const [key, raw] of Object.entries(isObj(d.images) ? d.images : {})) {
    // only the small preview Vantage made itself; never a link out to somewhere else
    if (!isObj(raw) || !isNum(raw.x) || !isNum(raw.y) || typeof raw.thumb !== "string" || !raw.thumb.startsWith("data:image/")) continue;
    const img = raw as unknown as PhotoItem;
    const id = typeof img.id === "string" ? img.id : key;
    images[id] = {
      ...img,
      id,
      name: typeof img.name === "string" ? img.name : "Photo",
      exif: strings(img.exif),
      createdAt: isNum(img.createdAt) ? img.createdAt : Date.now(),
      sha256: typeof img.sha256 === "string" && /^[0-9a-f]{64}$/.test(img.sha256) ? img.sha256 : undefined,
      phash: typeof img.phash === "string" && /^[0-9a-f]{16}$/.test(img.phash) ? img.phash : undefined,
      bytes: isNum(img.bytes) && img.bytes >= 0 ? img.bytes : undefined,
      mime: typeof img.mime === "string" && /^image\/[\w.+-]{1,40}$/.test(img.mime) ? img.mime : undefined,
      // the camera's own preview, as the board made it into a data URL; nothing that points elsewhere
      embedded: typeof img.embedded === "string" && img.embedded.startsWith("data:image/jpeg;base64,") && img.embedded.length < 200_000 ? img.embedded : undefined,
    };
  }
  return { entities, edges, positions, notes, images };
}
