// Core entity/transform model — the Maltego-style engine contract.

export type EntityType =
  | "seed"
  | "email"
  | "username"
  | "domain"
  | "ip"
  | "phone"
  | "person"
  | "location"
  | "breach"
  | "crypto"
  | "org"
  | "account";

export type Severity = "low" | "medium" | "high" | "critical";

export interface Finding {
  label: string;
  value: string;
  severity: Severity;
  source: string;
}

export interface Entity {
  id: string;
  type: EntityType;
  label: string;
  value: string;
  /** source that produced it (transform / OSINT engine) */
  source?: string;
  /** free-form detail rows for the details panel */
  props?: Record<string, string>;
  findings?: Finding[];
  /** radial layout seed position hint */
  seed?: boolean;
}

export interface Edge {
  id: string;
  source: string; // entity id
  target: string; // entity id
  label?: string;
}

export type RunStatus = "idle" | "running" | "complete" | "error";

export interface Transform {
  id: string;
  /** which engine/source this maps to (holehe, sherlock, exif, ...) */
  source: string;
  /** entity types this transform accepts as input */
  accepts: EntityType[];
  /** run the transform against a seed entity, return produced entities + edges */
  run: (input: Entity) => Promise<{ entities: Entity[]; edges: Edge[] }>;
}

/** What the top bar's type tabs map to. "auto" detects. */
export type InputKind =
  | "auto"
  | "domain"
  | "ip"
  | "email"
  | "username"
  | "phone"
  | "crypto";
