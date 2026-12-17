// Mock fan-out engine. Mirrors the shape of the real Python/OSINT transforms
// (Sherlock, Maigret, Holehe, breach lookup, PhoneInfoga, EXIF) so the graph,
// status line and details panel behave exactly as they will with a live backend.
// Swap `runInvestigation` / `expandEntity` for FastAPI calls later; the contract holds.

import type { Edge, Entity, EntityType, Finding } from "./types";
import { detectKind } from "../lib/entityStyle";

let seq = 0;
const nid = (p: string) => `${p}_${(seq++).toString(36)}`;

const SITES = [
  "GitHub", "GitLab", "Reddit", "Twitter/X", "Instagram", "Steam", "Twitch",
  "Spotify", "SoundCloud", "Pinterest", "Medium", "Dev.to", "HackerNews",
  "StackOverflow", "Keybase", "Telegram", "Discord", "Patreon", "Ko-fi",
  "Bandcamp", "Last.fm", "Flickr", "500px", "Vimeo", "DailyMotion", "Replit",
  "CodePen", "Dribbble", "Behance", "ProductHunt", "Mastodon", "Bluesky",
  "Wikipedia", "Fandom", "Roblox", "Chess.com", "Lichess", "Goodreads",
  "Letterboxd", "TradingView", "Kaggle", "HuggingFace", "NPM", "PyPI",
  "DockerHub", "Gravatar", "About.me", "AngelList", "Crunchbase", "Xbox",
];

const BREACHES = [
  { name: "Collection #1", year: "2019", fields: "email, password (plain)" },
  { name: "LinkedIn", year: "2021", fields: "email, password (sha1)" },
  { name: "Adobe", year: "2013", fields: "email, password (encrypted), hint" },
  { name: "MyFitnessPal", year: "2018", fields: "email, password (bcrypt)" },
  { name: "Dropbox", year: "2012", fields: "email, password (bcrypt)" },
  { name: "Canva", year: "2019", fields: "email, username, password (bcrypt)" },
];

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pick<T>(arr: T[], n: number, offset = 0): T[] {
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(arr[(i + offset) % arr.length]);
  return out;
}

export interface FanResult {
  entities: Entity[];
  edges: Edge[];
  sources: string[];
}

/** Full investigation: seed -> every applicable source -> linked entities. */
export async function runInvestigation(
  value: string,
  kind: EntityType,
  onProgress?: (sourcesQueried: number, entitiesSoFar: number) => void
): Promise<FanResult> {
  seq = 0;
  const realKind: EntityType = kind === "seed" ? detectKind(value) : kind;
  const seed: Entity = {
    id: "seed",
    type: "seed",
    label: value,
    value,
    source: "input",
    seed: true,
    props: { "detected type": realKind },
  };

  const entities: Entity[] = [seed];
  const edges: Edge[] = [];
  const sources = new Set<string>();

  const link = (e: Entity, from = "seed", label?: string) => {
    entities.push(e);
    edges.push({ id: nid("e"), source: from, target: e.id, label });
  };

  // ---- username -> accounts (Sherlock / Maigret) ----
  if (realKind === "username" || realKind === "person") {
    sources.add("Sherlock");
    sources.add("Maigret");
    const hits = pick(SITES, 42, value.length);
    for (let i = 0; i < hits.length; i++) {
      const site = hits[i];
      await maybeTick(i, sources.size, entities.length, onProgress);
      link(
        {
          id: nid("acc"),
          type: "account",
          label: site,
          value: `${site.toLowerCase().replace(/[^a-z]/g, "")}.com/${value}`,
          source: i % 2 ? "Maigret" : "Sherlock",
          props: { platform: site, handle: value, status: "claimed" },
        },
        "seed",
        "account"
      );
    }
    // a couple resolve to an email
    sources.add("Gravatar");
    link(
      {
        id: nid("email"),
        type: "email",
        label: `${value}@gmail.com`,
        value: `${value}@gmail.com`,
        source: "Gravatar",
        props: { confidence: "medium" },
      },
      "seed",
      "email"
    );
  }

  // ---- email -> accounts (Holehe) + breaches ----
  if (realKind === "email" || entities.some((e) => e.type === "email")) {
    const email = realKind === "email" ? seed : entities.find((e) => e.type === "email")!;
    sources.add("Holehe");
    const holeheHits = pick(SITES, 12, email.value.length);
    for (let i = 0; i < holeheHits.length; i++) {
      const site = holeheHits[i];
      link(
        {
          id: nid("acc"),
          type: "account",
          label: site,
          value: `${email.value} @ ${site}`,
          source: "Holehe",
          props: { platform: site, registered: "true" },
        },
        email.id,
        "registered"
      );
    }
    sources.add("HaveIBeenPwned");
    sources.add("BreachDirectory");
    const breaches = pick(BREACHES, 4, email.value.length);
    for (const b of breaches) {
      const findings: Finding[] = [
        { label: "Exposed fields", value: b.fields, severity: b.fields.includes("plain") ? "critical" : "high", source: b.name },
      ];
      link(
        {
          id: nid("breach"),
          type: "breach",
          label: b.name,
          value: `${b.name} (${b.year})`,
          source: "BreachDirectory",
          props: { year: b.year, fields: b.fields },
          findings,
        },
        email.id,
        "breached in"
      );
    }
  }

  // ---- domain -> dns/subdomains/ip ----
  if (realKind === "domain") {
    sources.add("DNS");
    sources.add("crt.sh");
    const ipE: Entity = {
      id: nid("ip"), type: "ip", label: "93.184.216.34", value: "93.184.216.34",
      source: "DNS", props: { record: "A" },
    };
    link(ipE, "seed", "resolves to");
    for (const sub of ["www", "mail", "api", "dev", "staging", "vpn", "git"]) {
      link(
        { id: nid("dom"), type: "domain", label: `${sub}.${value}`, value: `${sub}.${value}`, source: "crt.sh", props: { via: "certificate transparency" } },
        "seed",
        "subdomain"
      );
    }
    sources.add("ip-api");
    link(
      { id: nid("loc"), type: "location", label: "Los Angeles, US", value: "34.0522,-118.2437", source: "ip-api", props: { asn: "AS15133", org: "Edgecast" } },
      ipE.id,
      "geolocated"
    );
  }

  // ---- ip -> geo/asn (ip-api, Shodan) ----
  if (realKind === "ip") {
    sources.add("ip-api");
    sources.add("Shodan");
    link(
      { id: nid("loc"), type: "location", label: "Mountain View, US", value: "37.386,-122.084", source: "ip-api", props: { asn: "AS15169", isp: "Google LLC" } },
      "seed",
      "geolocated"
    );
    link(
      { id: nid("org"), type: "org", label: "Google LLC", value: "AS15169", source: "Shodan", props: { ports: "80, 443", country: "US" } },
      "seed",
      "owned by"
    );
  }

  // ---- phone -> carrier/location (PhoneInfoga) ----
  if (realKind === "phone") {
    sources.add("PhoneInfoga");
    link(
      { id: nid("loc"), type: "location", label: "California, US", value: "US", source: "PhoneInfoga", props: { carrier: "T-Mobile", line: "mobile" } },
      "seed",
      "registered in"
    );
    link(
      { id: nid("person"), type: "person", label: "Possible owner", value: "redacted", source: "PhoneInfoga", props: { confidence: "low" } },
      "seed",
      "possible owner"
    );
  }

  // ---- crypto -> cluster/org (blockchain) ----
  if (realKind === "crypto") {
    sources.add("Blockchair");
    link(
      { id: nid("org"), type: "org", label: "Binance (hot wallet)", value: "cluster", source: "Blockchair", props: { "first seen": "2021", txns: "1,240" } },
      "seed",
      "interacted with"
    );
  }

  onProgress?.(sources.size, entities.length);
  await delay(120);
  return { entities, edges, sources: [...sources] };
}

async function maybeTick(
  i: number,
  src: number,
  ents: number,
  cb?: (s: number, e: number) => void
) {
  if (i % 7 === 0) {
    cb?.(src, ents);
    await delay(60);
  }
}

/** Right-click transform: expand a single entity with more sources. */
export async function expandEntity(input: Entity): Promise<FanResult> {
  await delay(200);
  const entities: Entity[] = [];
  const edges: Edge[] = [];
  const sources = new Set<string>();

  if (input.type === "account" || input.type === "username") {
    sources.add("profile-scrape");
    for (const f of ["avatar", "bio", "location", "joined"]) {
      const e: Entity = {
        id: nid("p"), type: f === "location" ? "location" : "person",
        label: `${f}: ${input.label}`, value: `${input.value}#${f}`,
        source: "profile-scrape", props: { field: f },
      };
      entities.push(e);
      edges.push({ id: nid("e"), source: input.id, target: e.id, label: f });
    }
  } else if (input.type === "email") {
    sources.add("Holehe");
    for (const s of ["Spotify", "Imgur", "Patreon"]) {
      const e: Entity = {
        id: nid("acc"), type: "account", label: s, value: `${input.value} @ ${s}`,
        source: "Holehe", props: { platform: s, registered: "true" },
      };
      entities.push(e);
      edges.push({ id: nid("e"), source: input.id, target: e.id, label: "registered" });
    }
  } else {
    sources.add("search");
    const e: Entity = {
      id: nid("x"), type: "person", label: `Related to ${input.label}`,
      value: input.value, source: "search", props: {},
    };
    entities.push(e);
    edges.push({ id: nid("e"), source: input.id, target: e.id, label: "related" });
  }

  return { entities, edges, sources: [...sources] };
}

export function countFindings(entities: Entity[]): number {
  return entities.reduce((n, e) => n + (e.findings?.length ?? 0), 0);
}
