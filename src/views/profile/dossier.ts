// Everything the Profile view shows is derived here from the open case, so the
// view itself stays about layout. Pure functions only; memoise on the doc.

import type { CaseDoc, Confidence, Entity, EntityType, Finding, Severity } from "../../engine/types";
import { SEVERITY_RANK } from "../../engine/types";
import { CONFIDENCE_META, TYPE_META, canPivot, topSeverity } from "../../lib/entity";
import { isOpenable } from "../../lib/pivot";

export interface FindingRow {
  key: string;
  finding: Finding;
  entity: Entity;
}

export interface Lead {
  entity: Entity;
  reason: string;
  score: number;
}

export interface IdentityGroup {
  key: string;
  title: string;
  types: EntityType[];
  items: Entity[];
}

export interface AccountGroup {
  category: string;
  items: Entity[];
}

export interface SourceShare {
  name: string;
  count: number;
}

export interface Dossier {
  seed: Entity | null;
  name: string;
  /** where the display name came from, so the header can say so */
  nameFrom: "person" | "name" | "seed";
  /** the result the display name was taken from */
  nameEntity: Entity | null;
  avatar: string | null;
  /** every usable picture, best first, so a blocked or broken one can fall through to the next */
  avatars: string[];
  org: Entity | null;
  place: Entity | null;
  email: Entity | null;
  all: Entity[];
  accounts: Entity[];
  accountGroups: AccountGroup[];
  emails: Entity[];
  places: Entity[];
  findings: FindingRow[];
  breaches: Entity[];
  services: Entity[];
  identity: IdentityGroup[];
  confidence: Record<Confidence | "none", number>;
  /** entities ordered for the confidence strip: confirmed, likely, unverified, unknown */
  strip: Entity[];
  leads: Lead[];
  sources: SourceShare[];
  summary: string[];
  earliest: Date | null;
  latest: Date | null;
}

const CONF_RANK: Record<Confidence, number> = { confirmed: 2, likely: 1, unverified: 0 };
const confRank = (e: Entity) => (e.confidence ? CONF_RANK[e.confidence] : -1);

const CATEGORY_NAMES: Record<string, string> = {
  dev: "Developer",
  developer: "Developer",
  social: "Social",
  gaming: "Gaming",
  creative: "Creative",
  identity: "Identity",
  fitness: "Fitness",
  misc: "Other",
  other: "Other",
};

export function categoryOf(e: Entity): string {
  const raw = (e.props?.category ?? "").trim();
  if (!raw) return "Other";
  return CATEGORY_NAMES[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** The handle an account is registered under, as best we can tell. */
export function accountHandle(e: Entity, fallback?: string): string {
  const fromProps = e.props?.username ?? e.props?.handle ?? e.props?.login;
  if (fromProps) return fromProps.replace(/^@/, "");
  const raw = accountUrl(e) ?? "";
  try {
    const u = new URL(raw);
    const fromQuery = u.searchParams.get("id") ?? u.searchParams.get("user");
    if (fromQuery) return fromQuery;
    const last = u.pathname.split("/").filter(Boolean).pop();
    if (last) return decodeURIComponent(last).replace(/^[@~]/, "");
  } catch {
    /* not a URL */
  }
  return fallback ?? e.value;
}

export function platformOf(e: Entity): string {
  return e.props?.platform ?? e.label;
}

/** The profile page for an account, only if it is a web address we would open. */
export function accountUrl(e: Entity): string | null {
  if (e.url && /^https?:\/\//i.test(e.url) && isOpenable(e.url)) return e.url;
  return /^https?:\/\//i.test(e.value) && isOpenable(e.value) ? e.value : null;
}

/** Coordinates that can actually be drawn. Sources occasionally send 0,0 or out-of-range pairs. */
export function hasGeo(e: Entity): e is Entity & { geo: NonNullable<Entity["geo"]> } {
  const g = e.geo;
  return (
    !!g &&
    Number.isFinite(g.lat) &&
    Number.isFinite(g.lon) &&
    Math.abs(g.lat) <= 90 &&
    Math.abs(g.lon) <= 180 &&
    !(g.lat === 0 && g.lon === 0)
  );
}

// Anything before this or far in the future is a placeholder ("0001-01-01" is the
// zero time of several APIs), not a real trace.
const EARLIEST_PLAUSIBLE = Date.UTC(1900, 0, 1);
const FUTURE_SLACK = 10 * 365 * 86_400_000;

export function plausibleTime(t: number): boolean {
  return t >= EARLIEST_PLAUSIBLE && t <= Date.now() + FUTURE_SLACK;
}

export function sortFindings(rows: FindingRow[]): FindingRow[] {
  return rows.sort(
    (a, b) =>
      SEVERITY_RANK[b.finding.severity] - SEVERITY_RANK[a.finding.severity] || confRank(b.entity) - confRank(a.entity) || a.finding.label.localeCompare(b.finding.label)
  );
}

export function parseDate(at: string): Date | null {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) || !plausibleTime(d.getTime()) ? null : d;
}

function safePicture(url: string | undefined): string | null {
  if (!url) return null;
  if (/^data:image\//i.test(url)) return url;
  return /^https?:\/\//i.test(url) && isOpenable(url) ? url : null;
}

/** The year something happened, from its dates, its findings or its props. */
export function yearOf(e: Entity): string | null {
  for (const t of e.times ?? []) {
    const d = parseDate(t.at);
    if (d) return String(d.getFullYear());
  }
  for (const f of e.findings ?? []) {
    const m = f.value.match(/\b(19|20)\d{2}\b/);
    if (m) return m[0];
  }
  const p = e.props?.date ?? e.props?.breach_date ?? e.props?.year;
  const y = p?.match(/\b(19|20)\d{2}\b/)?.[0];
  return y ?? null;
}

/** Rough distance in km, good enough to tell "same city" from "elsewhere". */
function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** Start-of-sentence count: "One email", "12 emails". */
function lead(n: number, one: string, many = `${one}s`): string {
  return `${n < 10 ? WORDS[n] : n} ${n === 1 ? one : many}`;
}
function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
function listOf(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function placeName(e: Entity): string {
  // a hand-edited case file can carry a number or an object here, and callers treat it as text
  const l = e.geo?.label;
  return typeof l === "string" ? l : e.label;
}

const IDENTITY: { key: string; title: string; types: EntityType[] }[] = [
  { key: "names", title: "Names and people", types: ["person", "name"] },
  { key: "emails", title: "Emails", types: ["email"] },
  { key: "usernames", title: "Usernames", types: ["username"] },
  { key: "phones", title: "Phones", types: ["phone"] },
  { key: "discord", title: "Discord IDs", types: ["discord"] },
  { key: "orgs", title: "Organisations", types: ["org"] },
  { key: "crypto", title: "Crypto addresses", types: ["crypto", "wallet"] },
  { key: "keys", title: "Public keys", types: ["pgp_key"] },
  { key: "repos", title: "Repositories", types: ["repo"] },
];

/** How much a lead is worth following, by what it tends to open up. */
const LEAD_WEIGHT: Partial<Record<EntityType, number>> = {
  email: 6,
  phone: 5,
  domain: 5,
  username: 4,
  discord: 4,
  crypto: 4,
  ip: 3,
  name: 3,
  person: 2,
  url: 1,
  account: 1,
  // 2.1 types count only while a source that takes them is on (canPivot checks that)
  pgp_key: 4,
  hash: 3,
  asn: 3,
  transaction: 3,
  certificate: 2,
  repo: 2,
  post: 1,
  paste: 1,
  snapshot: 1,
  file: 1,
};

// what was searched always leads its group; after that, proof, then closeness
const byStrength = (a: Entity, b: Entity) =>
  Number(!!b.seed) - Number(!!a.seed) || confRank(b) - confRank(a) || (a.depth ?? 9) - (b.depth ?? 9) || a.label.localeCompare(b.label);

const named = (e: Entity) => e.label.trim().length > 0;

export function buildDossier(doc: CaseDoc): Dossier {
  const all = Object.values(doc.entities);
  const seed = (doc.seedId ? doc.entities[doc.seedId] : undefined) ?? all.find((e) => e.seed) ?? all.find((e) => e.depth === 0) ?? all[0] ?? null;

  const ofType = (...t: EntityType[]) => all.filter((e) => t.includes(e.type)).sort(byStrength);

  // display name: a person beats a typed name beats the raw seed
  // a person or name result with no text cannot stand in as the headline
  const people = ofType("person").filter(named);
  const names = ofType("name").filter(named);
  let name = seed ? seed.label.trim() || seed.value : "";
  let nameFrom: Dossier["nameFrom"] = "seed";
  let nameEntity: Entity | null = seed;
  if (people[0]) {
    name = people[0].label;
    nameFrom = "person";
    nameEntity = people[0];
  } else if (names[0]) {
    name = names[0].label;
    nameFrom = "name";
    nameEntity = names[0];
  }

  const avatars = [
    ...new Set(
      [...people, ...(seed ? [seed] : []), ...ofType("account")]
        .map((e) => safePicture(e.avatar))
        .filter((u): u is string => !!u)
    ),
  ];
  const accounts = ofType("account");
  const emails = ofType("email");
  const orgs = ofType("org");

  // places: anything with coordinates, plus named locations without them
  const places = all.filter((e) => hasGeo(e) || e.type === "location").sort(byStrength);

  // primary place = the most corroborated one (other places within 60 km back it up)
  let place: Entity | null = null;
  let best = -Infinity;
  for (const p of places.filter((e) => e.type === "location")) {
    const backers = hasGeo(p) ? places.filter((o) => o !== p && hasGeo(o) && km(o.geo, p.geo) < 60).length : 0;
    const score = backers * 2 + confRank(p) - (p.depth ?? 0) * 0.1;
    if (score > best) {
      best = score;
      place = p;
    }
  }

  const findings: FindingRow[] = sortFindings(all.flatMap((e) => (e.findings ?? []).map((f, i) => ({ key: `${e.id}#${i}`, finding: f, entity: e }))));

  // accounts by category, bigger groups first, "Other" last
  const groups = new Map<string, Entity[]>();
  for (const a of accounts) {
    const c = categoryOf(a);
    groups.set(c, [...(groups.get(c) ?? []), a]);
  }
  const accountGroups = [...groups.entries()]
    .map(([category, items]) => ({ category, items }))
    .sort((a, b) => (a.category === "Other" ? 1 : b.category === "Other" ? -1 : b.items.length - a.items.length || a.category.localeCompare(b.category)));

  const identity = IDENTITY.map((g) => ({ ...g, items: ofType(...g.types) })).filter((g) => g.items.length);

  const confidence = { confirmed: 0, likely: 0, unverified: 0, none: 0 };
  for (const e of all) confidence[e.confidence ?? "none"]++;
  const strip = [...all].sort((a, b) => confRank(b) - confRank(a) || a.type.localeCompare(b.type) || a.label.localeCompare(b.label));

  // leads: pivotable, not the seed, and never expanded
  const expanded = new Set<string>();
  for (const ed of Object.values(doc.edges)) expanded.add(ed.source);
  for (const a of doc.activity) if (a.kind === "expand" && a.entityId) expanded.add(a.entityId);
  const leads: Lead[] = all
    .filter((e) => e !== seed && !e.seed && canPivot(e) && !expanded.has(e.id) && e.type !== "account")
    .map((e) => {
      const sev = topSeverity(e);
      const score = (LEAD_WEIGHT[e.type] ?? 1) + confRank(e) * 1.5 + (sev ? SEVERITY_RANK[sev] : 0) - (e.depth ?? 0) * 0.25;
      const conf = e.confidence ? CONFIDENCE_META[e.confidence].label : "Unrated";
      const from = e.source ? ` from ${e.source}` : "";
      const reason = `${conf} ${TYPE_META[e.type].one.toLowerCase()}${from}${e.findings?.length ? `, ${count(e.findings.length, "finding")}` : ""}`;
      return { entity: e, reason, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  // which sources did the work
  const share = new Map<string, number>();
  for (const e of all) {
    for (const s of new Set([...(e.sources ?? []), ...(e.source ? [e.source] : [])])) {
      if (s === "input") continue;
      share.set(s, (share.get(s) ?? 0) + 1);
    }
  }
  const sources = [...share.entries()].map(([n, c]) => ({ name: n, count: c })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  let earliest: Date | null = null;
  let latest: Date | null = null;
  for (const e of all)
    for (const t of e.times ?? []) {
      const d = parseDate(t.at);
      if (!d) continue;
      if (!earliest || d < earliest) earliest = d;
      if (!latest || d > latest) latest = d;
    }

  const breaches = ofType("breach");
  const services = ofType("service");

  return {
    seed,
    name,
    nameFrom,
    nameEntity,
    avatar: avatars[0] ?? null,
    avatars,
    org: orgs[0] ?? null,
    place,
    email: emails[0] ?? null,
    all,
    accounts,
    accountGroups,
    emails,
    places,
    findings,
    breaches,
    services,
    identity,
    confidence,
    strip,
    leads,
    sources,
    summary: summarise(doc, { accounts, emails, breaches, findings, places, earliest }),
    earliest,
    latest,
  };
}

function summarise(
  doc: CaseDoc,
  d: { accounts: Entity[]; emails: Entity[]; breaches: Entity[]; findings: FindingRow[]; places: Entity[]; earliest: Date | null }
): string[] {
  const out: string[] = [];

  const platforms = new Set(d.accounts.map((a) => platformOf(a).toLowerCase()));
  if (platforms.size) {
    const confirmed = d.accounts.filter((a) => a.confidence === "confirmed").length;
    out.push(
      `Found on ${count(platforms.size, "platform")}${confirmed ? `, ${confirmed === d.accounts.length ? "all" : confirmed} confirmed` : ", none confirmed yet"}.`
    );
  }

  if (d.breaches.length) {
    const breachIds = new Set(d.breaches.map((b) => b.id));
    const linkedEmails = new Set(
      Object.values(doc.edges)
        .filter((e) => breachIds.has(e.target) && doc.entities[e.source]?.type === "email")
        .map((e) => e.source)
    );
    const years = d.breaches
      .map(yearOf)
      .filter((y): y is string => !!y)
      .sort();
    const latestYear = years[years.length - 1];
    if (d.breaches.length === 1) {
      const who = linkedEmails.size === 1 ? "One email" : linkedEmails.size > 1 ? lead(linkedEmails.size, "email") : "The target";
      out.push(`${who} ${linkedEmails.size > 1 ? "appear" : "appears"} in ${latestYear ? `a ${latestYear}` : "a"} breach of ${d.breaches[0].label}.`);
    } else {
      const who = linkedEmails.size ? lead(linkedEmails.size, "email") : "The target's details";
      out.push(`${who} ${linkedEmails.size === 1 ? "appears" : "appear"} in ${d.breaches.length} breaches${latestYear ? `, the latest from ${latestYear}` : ""}.`);
    }
  }

  const serious = d.findings.filter((f) => SEVERITY_RANK[f.finding.severity] >= SEVERITY_RANK.high);
  if (serious.length) {
    const on = [...new Set(serious.map((f) => f.entity.label))];
    const where = on.length <= 3 ? listOf(on) : `${listOf(on.slice(0, 2))} and ${count(on.length - 2, "more result")}`;
    out.push(`${lead(serious.length, "finding")} rated high or worse, on ${where}.`);
  } else if (d.findings.length) {
    out.push(`${lead(d.findings.length, "finding")}, none rated high.`);
  }

  const placeNames = [...new Set(d.places.map(placeName).filter((n) => n.trim()))];
  if (placeNames.length === 1) out.push(`Linked to one place: ${placeNames[0]}.`);
  else if (placeNames.length > 1 && placeNames.length <= 3) out.push(`Linked to ${listOf(placeNames)}.`);
  else if (placeNames.length > 3) out.push(`Linked to ${placeNames.length} places, including ${listOf(placeNames.slice(0, 2))}.`);

  if (d.earliest) out.push(`The earliest dated trace is from ${d.earliest.getFullYear()}.`);

  if (!out.length) out.push("Nothing beyond the starting point yet. Expand it, or add what you already know by hand.");
  return out;
}

export function worstSeverity(rows: FindingRow[]): Severity | null {
  return rows[0]?.finding.severity ?? null;
}

/** Entities directly connected to `id`, either direction. */
export function neighbours(doc: CaseDoc, id: string): Entity[] {
  const out: Entity[] = [];
  for (const ed of Object.values(doc.edges)) {
    const other = ed.source === id ? ed.target : ed.target === id ? ed.source : null;
    const e = other ? doc.entities[other] : undefined;
    if (e) out.push(e);
  }
  return out;
}
