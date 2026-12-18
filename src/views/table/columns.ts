// Column definitions and row helpers for the table view. Kept apart from the
// component so sorting, filtering and CSV share one idea of what a cell says.

import type { Confidence, Entity, EntityType } from "../../engine/types";
import { ENTITY_TYPES, SEVERITY_RANK } from "../../engine/types";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, topSeverity } from "../../lib/entity";

export type ColKey = "type" | "label" | "value" | "confidence" | "sources" | "findings" | "tags" | "depth" | "first";

/** What a person marked on a row by hand (2.1): kept in the case, not on the entity. */
export interface RowMarks {
  tags?: readonly string[];
  target?: boolean;
}
export type MarksOf = (id: string) => RowMarks;
export const NO_MARKS: MarksOf = () => ({});

export interface Col {
  key: ColKey;
  title: string;
  track: string;
  /** the table must be at least this wide before the column is shown */
  showFrom: number;
  align?: "right";
}

export const COLUMNS: Col[] = [
  { key: "type", title: "Type", track: "136px", showFrom: 0 },
  { key: "label", title: "Label", track: "minmax(140px, 1.1fr)", showFrom: 0 },
  { key: "value", title: "Value", track: "minmax(150px, 1.35fr)", showFrom: 0 },
  { key: "confidence", title: "Confidence", track: "112px", showFrom: 0 },
  { key: "sources", title: "Sources", track: "88px", showFrom: 0 },
  { key: "findings", title: "Findings", track: "118px", showFrom: 0 },
  { key: "tags", title: "Tags", track: "minmax(110px, 0.8fr)", showFrom: 1120 },
  { key: "depth", title: "Depth", track: "76px", showFrom: 900, align: "right" },
  { key: "first", title: "First seen by", track: "minmax(120px, 0.8fr)", showFrom: 1040 },
];

const TYPE_ORDER = new Map<EntityType, number>(ENTITY_TYPES.map((t, i) => [t, i]));
const CONF_RANK: Record<Confidence, number> = { confirmed: 2, likely: 1, unverified: 0 };

export function sourcesOf(e: Entity): string[] {
  return Array.from(new Set([...(e.source ? [e.source] : []), ...(e.sources ?? [])])).filter((s) => s !== "input");
}

export function cellText(e: Entity, key: ColKey, marks: MarksOf = NO_MARKS): string {
  switch (key) {
    case "tags":
      return (marks(e.id).tags ?? []).join(", ");
    case "type":
      return TYPE_META[e.type].one;
    case "label":
      return e.label;
    case "value":
      return e.value;
    case "confidence":
      return e.confidence ? CONFIDENCE_META[e.confidence].label : "";
    case "sources":
      return sourcesOf(e).join(", ");
    case "findings":
      return (e.findings ?? []).map((f) => `${SEVERITY_LABEL[f.severity]}: ${f.label} (${f.value})`).join("; ");
    case "depth":
      return e.depth == null ? "" : String(e.depth);
    case "first":
      return e.source === "input" ? "You" : (e.source ?? "");
  }
}

const sevRank = (e: Entity) => {
  const s = topSeverity(e);
  return s == null ? -1 : SEVERITY_RANK[s];
};
const confRank = (e: Entity) => (e.confidence ? CONF_RANK[e.confidence] : -1);

export function compare(key: ColKey, marks: MarksOf = NO_MARKS): (a: Entity, b: Entity) => number {
  switch (key) {
    case "tags":
      return (a, b) => cellText(a, "tags", marks).localeCompare(cellText(b, "tags", marks)) || a.label.localeCompare(b.label);
    case "type":
      return (a, b) => (TYPE_ORDER.get(a.type) ?? 0) - (TYPE_ORDER.get(b.type) ?? 0) || a.label.localeCompare(b.label);
    case "label":
      return (a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true });
    case "value":
      return (a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: "base", numeric: true });
    case "confidence":
      return (a, b) => confRank(a) - confRank(b) || a.label.localeCompare(b.label);
    case "sources":
      return (a, b) => sourcesOf(a).length - sourcesOf(b).length || a.label.localeCompare(b.label);
    case "findings":
      return (a, b) => sevRank(a) - sevRank(b) || (a.findings?.length ?? 0) - (b.findings?.length ?? 0) || a.label.localeCompare(b.label);
    case "depth":
      return (a, b) => (a.depth ?? 99) - (b.depth ?? 99) || a.label.localeCompare(b.label);
    case "first":
      return (a, b) => (a.source ?? "").localeCompare(b.source ?? "") || a.label.localeCompare(b.label);
  }
}

/** The order before anyone clicks a header: what you searched, then targets, then outward by hop, strongest first. */
export function defaultOrder(a: Entity, b: Entity, marks: MarksOf = NO_MARKS): number {
  return (
    Number(!!b.seed) - Number(!!a.seed) ||
    Number(!!marks(b.id).target) - Number(!!marks(a.id).target) ||
    (a.depth ?? 99) - (b.depth ?? 99) ||
    sevRank(b) - sevRank(a) ||
    confRank(b) - confRank(a) ||
    (TYPE_ORDER.get(a.type) ?? 0) - (TYPE_ORDER.get(b.type) ?? 0) ||
    a.label.localeCompare(b.label)
  );
}

/** Everything a text search looks at for one row, lower-cased once. */
export function haystack(e: Entity, marks: MarksOf = NO_MARKS): string {
  const m = marks(e.id);
  return [
    ...(m.tags ?? []),
    m.target ? "target" : "",
    e.label,
    e.value,
    TYPE_META[e.type].one,
    e.method,
    ...sourcesOf(e),
    ...Object.values(e.props ?? {}),
    ...(e.findings ?? []).flatMap((f) => [f.label, f.value]),
    e.geo?.label,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

// ---- CSV ----

// a cell starting with one of these is run as a formula by spreadsheet apps; a
// leading apostrophe keeps it as text (phone numbers starting with + included)
const FORMULA = /^[=+\-@\t\r]/;
// a plain negative number cannot run as a formula, and in CSV the apostrophe is a literal
// character that would turn it into text for every reader
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function csvCell(v: string): string {
  const safe = FORMULA.test(v) && !PLAIN_NUMBER.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Entity[], marks: MarksOf = NO_MARKS): string {
  const head = ["Type", "Label", "Value", "Confidence", "Sources", "Top severity", "Findings", "Depth", "First seen by", "Link", "Target", "Tags"];
  const lines = rows.map((e) => {
    const sev = topSeverity(e);
    const m = marks(e.id);
    return [
      TYPE_META[e.type].one,
      e.label,
      e.value,
      cellText(e, "confidence"),
      sourcesOf(e).join("; "),
      sev ? SEVERITY_LABEL[sev] : "",
      cellText(e, "findings"),
      cellText(e, "depth"),
      cellText(e, "first"),
      e.url ?? "",
      m.target ? "yes" : "",
      (m.tags ?? []).join("; "),
    ]
      .map(csvCell)
      .join(",");
  });
  // the byte order mark tells Excel the file is UTF-8
  return `\ufeff${[head.join(","), ...lines].join("\r\n")}\r\n`;
}
