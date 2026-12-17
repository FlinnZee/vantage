// The 22 sources the engine ships, with what each accepts. Every count on the
// page is computed from this file.

import facts from "./sources.json";

export const INPUT_TYPES = ["username", "email", "domain", "ip", "phone", "crypto", "discord", "name"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export interface Source {
  id: string;
  name: string;
  accepts: string[];
  description: string;
  network: boolean;
}

export const SOURCES: Source[] = facts.sources;

/** Row order for the matrix: grouped by the first input each source takes, which draws a stepped diagonal. */
const ROW_ORDER = [
  "footprint", "github", "github_emails",
  "email", "gravatar", "xposedornot", "disposable", "mail_security",
  "dns", "crtsh", "hackertarget", "web", "wayback", "rdap",
  "ip_geo", "internetdb", "rdns", "tor_exit",
  "phone", "crypto", "discord", "name_permutations",
];

export const MATRIX_ROWS: Source[] = ROW_ORDER.map((id) => {
  const s = SOURCES.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown source ${id}`);
  return s;
});

export function sourcesFor(type: InputType): Source[] {
  return MATRIX_ROWS.filter((s) => s.accepts.includes(type));
}

export const COUNT: Record<InputType, number> = Object.fromEntries(INPUT_TYPES.map((t) => [t, sourcesFor(t).length])) as Record<InputType, number>;

export const TOTAL = SOURCES.length;
export const OFFLINE = SOURCES.filter((s) => !s.network).length;
export const ONLINE = TOTAL - OFFLINE;

/** Every source for this type works offline, from the input alone. */
export function offlineOnly(type: InputType): boolean {
  return sourcesFor(type).every((s) => !s.network);
}

/** "a username", "an email", "an IP address" */
export const ARTICLE_NAME: Record<InputType, string> = {
  username: "a username",
  email: "an email",
  domain: "a domain",
  ip: "an IP address",
  phone: "a phone number",
  crypto: "a crypto address",
  discord: "a Discord ID",
  name: "a full name",
};

/** "3 sources answer for a username." / "1 source answers for a phone number, offline." */
export function countLine(type: InputType): string {
  const n = COUNT[type];
  const verb = n === 1 ? "source answers" : "sources answer";
  return `${n} ${verb} for ${ARTICLE_NAME[type]}${offlineOnly(type) ? ", offline" : ""}.`;
}
