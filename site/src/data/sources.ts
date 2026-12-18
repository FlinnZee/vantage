// The sources the engine ships, with what each accepts (sources.json, written by
// npm run site:sources). Every count on the page is computed from this file. The
// page draws the sources that work without an API key and counts the others.

import facts from "./sources.json";

export const INPUT_TYPES = ["username", "email", "domain", "ip", "phone", "crypto", "discord", "name"] as const;
export type InputType = (typeof INPUT_TYPES)[number];
/** What search takes: the kinds with a column, plus AS numbers and file hashes. */
export type SearchType = InputType | "asn" | "hash";
const SEARCH_TYPES: SearchType[] = [...INPUT_TYPES, "asn", "hash"];

export interface Source {
  id: string;
  name: string;
  accepts: string[];
  description: string;
  network: boolean;
  /** the API key it needs, or null for a source that works without one */
  needs_key?: string | null;
}

export const SOURCES: Source[] = facts.sources;

/** Sources that need an API key, and how many services those keys are for. */
export const KEYED = SOURCES.filter((s) => s.needs_key).length;
export const KEY_SERVICES = new Set(SOURCES.flatMap((s) => (s.needs_key ? [s.needs_key] : []))).size;

/**
 * Row order for the matrix: grouped by the first input each source takes, which draws a
 * stepped diagonal. In each group, a source that also takes a later input goes last, the
 * one that takes the next input at the very end, so its wire reaches the next group.
 */
function rowKey(s: Source): [number, number] {
  const kinds = INPUT_TYPES.flatMap((t, i) => (s.accepts.includes(t) ? [i] : []));
  if (!kinds.length) return [INPUT_TYPES.length, 0];
  const [first, later] = kinds;
  return [first, later === undefined ? 0 : 100 - (later - first)];
}

const KEYLESS = SOURCES.filter((s) => !s.needs_key);

/**
 * The keyless sources the matrix draws: those that take something you can type. The rest
 * (Certificate names) run on what another source found, so they have no column to light.
 */
export const MATRIX_ROWS: Source[] = KEYLESS.filter((s) => INPUT_TYPES.some((t) => s.accepts.includes(t)))
  .map((s, i) => ({ s, i, key: rowKey(s) }))
  .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.i - b.i)
  .map(({ s }) => s);

export function sourcesFor(type: SearchType): Source[] {
  return MATRIX_ROWS.filter((s) => s.accepts.includes(type));
}

/** Keyless sources with no column: they follow a lead, never a typed input. */
export const FOLLOW_ONLY: Source[] = KEYLESS.filter((s) => !MATRIX_ROWS.includes(s));

export const COUNT = Object.fromEntries(SEARCH_TYPES.map((t) => [t, sourcesFor(t).length])) as Record<SearchType, number>;

/** The sources that work without a key; the page's "all". */
export const TOTAL = KEYLESS.length;
export const OFFLINE = KEYLESS.filter((s) => !s.network).length;
export const ONLINE = TOTAL - OFFLINE;

/** Every source for this type works offline, from the input alone. */
export function offlineOnly(type: SearchType): boolean {
  const found = sourcesFor(type);
  return found.length > 0 && found.every((s) => !s.network);
}

/** "a username", "an email", "an IP address" */
export const ARTICLE_NAME: Record<SearchType, string> = {
  username: "a username",
  email: "an email",
  domain: "a domain",
  ip: "an IP address",
  phone: "a phone number",
  crypto: "a crypto address",
  discord: "a Discord ID",
  name: "a full name",
  asn: "an AS number",
  hash: "a file hash",
};

/** "3 sources answer for a username." / "1 source answers for a phone number, offline." */
export function countLine(type: SearchType): string {
  const n = COUNT[type];
  if (n === 0) return `No source answers for ${ARTICLE_NAME[type]} without an API key.`;
  const verb = n === 1 ? "source answers" : "sources answer";
  return `${n} ${verb} for ${ARTICLE_NAME[type]}${offlineOnly(type) ? ", offline" : ""}.`;
}
