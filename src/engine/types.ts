// The engine contract. backend/engine/types.py mirrors this file field for field,
// so change both together.

export const ENTITY_TYPES = [
  "email",
  "username",
  "name",
  "person",
  "phone",
  "domain",
  "url",
  "ip",
  "service",
  "org",
  "location",
  "account",
  "breach",
  "crypto",
  "wallet",
  "discord",
  "image",
  // 2.1. What each one's value and props hold is written down in CONTRACTS_2_1.md.
  "certificate",
  "asn",
  "hash",
  "transaction",
  "post",
  "paste",
  "snapshot",
  "file",
  "repo",
  "pgp_key",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** Types a person can type into the search hub ("auto" lets Vantage decide). */
export const SEARCHABLE: EntityType[] = ["email", "username", "name", "phone", "domain", "ip", "asn", "crypto", "hash", "discord"];
export type InputKind = "auto" | (typeof SEARCHABLE)[number];

export type Severity = "info" | "low" | "medium" | "high" | "critical";
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/**
 * How sure we are an entity is real and belongs to the target.
 * confirmed  — an API or a page marker proves it
 * likely     — strong signal (HTTP 200 on a profile URL that did not redirect away)
 * unverified — a guess worth checking (derived usernames, name permutations)
 */
export type Confidence = "confirmed" | "likely" | "unverified";

export interface Finding {
  label: string;
  value: string;
  severity: Severity;
  source: string;
}

export interface GeoPoint {
  lat: number;
  lon: number;
  label?: string;
  precision?: "exact" | "city" | "region" | "country";
}

export interface TimePoint {
  /** what happened, e.g. "Account created", "Breach", "Certificate issued" */
  label: string;
  /** ISO 8601 date or datetime */
  at: string;
}

export interface Entity {
  /** deterministic: `${type}:${normalised value}` so the same thing found twice is one node */
  id: string;
  type: EntityType;
  label: string;
  value: string;
  /** first source that produced it */
  source?: string;
  /** every source that has reported it */
  sources?: string[];
  props?: Record<string, string>;
  findings?: Finding[];
  confidence?: Confidence;
  /** how it was established, in plain words: "profile page marker", "GitHub API" */
  method?: string;
  geo?: GeoPoint;
  times?: TimePoint[];
  avatar?: string;
  /** a link a person can open to check the result themselves */
  url?: string;
  /** hops from the seed; 0 is the seed itself */
  depth?: number;
  seed?: boolean;
}

export interface Edge {
  /** deterministic: `${source}>${target}` */
  id: string;
  source: string;
  target: string;
  label?: string;
}

export type SourceState = "queued" | "running" | "done" | "empty" | "error" | "skipped" | "limited";

export interface SourceInfo {
  id: string;
  name: string;
  accepts: EntityType[];
  description: string;
  /** false for sources that run entirely on this machine (phone parsing, name permutations, Discord ID decoding) */
  network: boolean;
  enabled: boolean;
  /** the API key this source needs (a name from GET /keys), or null for keyless sources */
  needs_key: string | null;
  /** touches the target itself beyond ordinary public lookups (e.g. subdomain brute force); off until turned on */
  active: boolean;
  /** spends paid API credits on each lookup; off until turned on (absent from engines before 2.1) */
  paid?: boolean;
  /**
   * takes domains that are ENS names (ending in .eth); other sources refuse them, and email
   * addresses at them when they reach the network (absent from engines before 2.1)
   */
  takes_ens?: boolean;
  /** the chains a crypto source answers for; null or absent when it takes any address */
  chains?: string[] | null;
}

/**
 * Where API keys are kept. When `available` is false, keys cannot be saved and `message` says why.
 * When it is true, `message` is set only if the store could not be read just now (for example, a
 * keyring that is still locked); the keys it could not check then have `set: null`.
 */
export interface KeyStore {
  available: boolean;
  /** e.g. "Windows Credential Manager" */
  name: string | null;
  message: string | null;
}

/** One key-based service from GET /keys. The value itself is never sent back. */
export interface KeyInfo {
  name: string;
  /** who issues the key, e.g. "Shodan" */
  service: string;
  /** what having the key adds, one sentence */
  adds: string;
  /** where to get a key, plain text */
  where: string;
  /** null when the key store could not be asked (for example, it is locked) */
  set: boolean | null;
  /** the sources that use this key */
  sources: { id: string; name: string }[];
}

export interface KeysOverview {
  store: KeyStore;
  keys: KeyInfo[];
}

export interface PlanItem {
  source_id: string;
  name: string;
  entity_id: string;
  depth: number;
}

/**
 * Server-sent events from POST /investigate and POST /expand.
 * Every frame is `data: <json>\n\n`.
 */
export type RunEvent =
  | { event: "start"; run_id: string; seed: Entity; plan: PlanItem[] }
  | {
      event: "source";
      source_id: string;
      name: string;
      entity_id: string;
      depth: number;
      state: SourceState;
      count?: number;
      ms?: number;
      error?: string;
    }
  | { event: "batch"; source_id: string; name: string; parent: string; depth: number; entities: Entity[]; edges: Edge[] }
  | { event: "done"; entities: number; findings: number; sources: number; ms: number; truncated?: boolean }
  | { event: "error"; message: string };

export interface BackendSettings {
  /** http://, https:// or socks5:// proxy for every outbound lookup; null for direct */
  proxy: string | null;
  user_agent: string;
  /** per-request timeout in seconds */
  timeout: number;
  /** max simultaneous outbound requests across all runs */
  concurrency: number;
  disabled_sources: string[];
  /** hard cap on entities a single run may add, protects against runaway depth */
  max_entities: number;
}

export interface Health {
  ok: boolean;
  version: string;
  transforms: number;
}

// ---- things that live only on the board (never come from the backend) ----

export interface NoteItem {
  id: string;
  text: string;
  x: number;
  y: number;
  w?: number;
  createdAt: number;
}

export interface ImageItem {
  id: string;
  name: string;
  /** small JPEG data URL (thumbnail), never the original file */
  thumb: string;
  x: number;
  y: number;
  /** entity id of the location pinned from EXIF GPS, if any */
  locationId?: string;
  exif?: Record<string, string>;
  createdAt: number;
}

export type ActivityKind = "run" | "source" | "expand" | "note" | "image" | "manual" | "system";

export interface ActivityItem {
  id: string;
  at: number;
  kind: ActivityKind;
  text: string;
  state?: SourceState;
  ms?: number;
  count?: number;
  entityId?: string;
}

export interface CaseMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  seedType?: EntityType;
  seedValue?: string;
  entityCount: number;
  findingCount: number;
  demo?: boolean;
}

export interface CaseDoc {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  seedId?: string;
  entities: Record<string, Entity>;
  edges: Record<string, Edge>;
  positions: Record<string, { x: number; y: number }>;
  notes: Record<string, NoteItem>;
  images: Record<string, ImageItem>;
  activity: ActivityItem[];
  pinned: string[];
  /** a sample case that ships with the app; shown with a Demo label everywhere */
  demo?: boolean;
  version: 2;
}
