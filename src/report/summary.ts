// Plain facts about a case, shared by the HTML report, the Markdown summary and the CSV.

import type { CaseDoc, Entity, EntityType, Finding, Severity } from "../engine/types";
import { SEVERITY_RANK } from "../engine/types";
import { SEVERITY_LABEL, TYPE_META, topSeverity } from "../lib/entity";

export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export interface DatedEvent {
  at: string;
  time: number;
  label: string;
  entity: Entity;
}

export interface CaseFacts {
  doc: CaseDoc;
  entities: Entity[];
  seed?: Entity;
  byType: [EntityType, Entity[]][];
  findings: { f: Finding; e: Entity }[];
  findingsBySeverity: Map<Severity, { f: Finding; e: Entity }[]>;
  sources: string[];
  places: Entity[];
  events: DatedEvent[];
}

const CONF_ORDER = { confirmed: 0, likely: 1, unverified: 2 } as const;

export function caseFacts(doc: CaseDoc): CaseFacts {
  const entities = Object.values(doc.entities);
  const seed = (doc.seedId && doc.entities[doc.seedId]) || entities.find((e) => e.seed);

  const groups = new Map<EntityType, Entity[]>();
  const sources = new Set<string>();
  const findings: { f: Finding; e: Entity }[] = [];
  const events: DatedEvent[] = [];
  for (const e of entities) {
    const g = groups.get(e.type) ?? [];
    g.push(e);
    groups.set(e.type, g);
    for (const s of e.sources ?? (e.source ? [e.source] : [])) if (s !== "input") sources.add(s);
    for (const f of e.findings ?? []) findings.push({ f, e });
    for (const t of e.times ?? []) {
      const time = Date.parse(t.at);
      if (!Number.isNaN(time)) events.push({ at: t.at, time, label: t.label, entity: e });
    }
  }
  // seed first, then anything with a finding (worst first), then by how sure we are
  const weight = (e: Entity) => (e.findings?.length ? SEVERITY_RANK[topSeverity(e) ?? "info"] + 1 : 0);
  for (const g of groups.values()) {
    g.sort(
      (a, b) =>
        Number(!!b.seed) - Number(!!a.seed) ||
        weight(b) - weight(a) ||
        CONF_ORDER[a.confidence ?? "unverified"] - CONF_ORDER[b.confidence ?? "unverified"] ||
        a.label.localeCompare(b.label),
    );
  }
  findings.sort((a, b) => SEVERITY_RANK[b.f.severity] - SEVERITY_RANK[a.f.severity] || a.f.label.localeCompare(b.f.label));
  const findingsBySeverity = new Map<Severity, { f: Finding; e: Entity }[]>();
  for (const x of findings) {
    const list = findingsBySeverity.get(x.f.severity) ?? [];
    list.push(x);
    findingsBySeverity.set(x.f.severity, list);
  }
  events.sort((a, b) => a.time - b.time);

  return {
    doc,
    entities,
    seed,
    byType: [...groups.entries()].sort((a, b) => b[1].length - a[1].length),
    findings,
    findingsBySeverity,
    sources: [...sources].sort((a, b) => a.localeCompare(b)),
    places: entities.filter((e) => e.geo),
    events,
  };
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function clip(v: string, max: number): string {
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A short paragraph in plain words: what was searched, what came back, what matters. */
export function summarySentences(x: CaseFacts): string[] {
  const out: string[] = [];
  const n = x.entities.length;
  if (x.seed) {
    out.push(
      `Starting from the ${TYPE_META[x.seed.type].one.toLowerCase()} ${x.seed.value}, Vantage linked ${count(n - 1, "result")} from ${count(x.sources.length, "source")}.`,
    );
  } else {
    out.push(`This case holds ${count(n, "result")} from ${count(x.sources.length, "source")}.`);
  }

  if (x.findings.length) {
    const serious = x.findings.filter((f) => SEVERITY_RANK[f.f.severity] >= SEVERITY_RANK.high).length;
    const top = x.findings[0];
    out.push(
      `${count(x.findings.length, "finding")} ${x.findings.length === 1 ? "needs" : "need"} a look${serious ? `, ${serious} of them rated high or critical` : ""}. The most serious, rated ${SEVERITY_LABEL[top.f.severity].toLowerCase()}, is “${top.f.label}: ${clip(top.f.value, 60)}” on ${top.e.label}.`,
    );
  } else {
    out.push("No source reported a finding.");
  }

  const accounts = x.entities.filter((e) => e.type === "account");
  if (accounts.length) {
    const confirmed = accounts.filter((a) => a.confidence === "confirmed").length;
    out.push(`It found ${count(accounts.length, "account")}${confirmed ? `, ${confirmed} of them confirmed` : ""}.`);
  }

  if (x.places.length) {
    const names = [...new Set(x.places.map((p) => p.geo?.label ?? p.label))].slice(0, 3);
    out.push(`${count(x.places.length, "place is", "places are")} tied to the case, including ${listWords(names)}.`);
  }

  if (x.events.length > 1) {
    const first = new Date(x.events[0].time).getFullYear();
    const last = new Date(x.events[x.events.length - 1].time).getFullYear();
    out.push(first === last ? `The dated events all fall in ${first}.` : `The dated events run from ${first} to ${last}.`);
  }

  const leads = x.entities.filter((e) => e.confidence && e.confidence !== "confirmed").length;
  if (leads) out.push(`${count(leads, "result is", "results are")} marked likely or unverified. Treat those as leads to check, not as facts.`);
  return out;
}
