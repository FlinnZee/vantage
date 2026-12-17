import type { EntityType } from "../engine/types";

export const ENTITY_COLOR: Record<EntityType, string> = {
  seed: "#5bffab",
  email: "#35d07f",
  username: "#35d07f",
  domain: "#2dd4bf",
  ip: "#60a5fa",
  phone: "#38bdf8",
  person: "#f472b6",
  location: "#fb923c",
  breach: "#ff4d5e",
  crypto: "#f5a623",
  org: "#a78bfa",
  account: "#8b9bb4",
};

export const ENTITY_LABEL: Record<EntityType, string> = {
  seed: "Seed",
  email: "Email",
  username: "Username",
  domain: "Domain",
  ip: "IP address",
  phone: "Phone",
  person: "Person",
  location: "Location",
  breach: "Breach",
  crypto: "Crypto address",
  org: "Organisation",
  account: "Account",
};

// shown in the bottom legend, in a deliberate order
export const LEGEND_ORDER: EntityType[] = [
  "email",
  "username",
  "phone",
  "crypto",
  "breach",
  "org",
  "location",
  "person",
  "domain",
  "ip",
];

export function detectKind(input: string): EntityType {
  const v = input.trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return "email";
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v)) return "ip";
  if (/^\+?\d[\d\s().-]{6,}$/.test(v)) return "phone";
  if (/^(0x[a-fA-F0-9]{40}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[a-z0-9]{20,})$/.test(v))
    return "crypto";
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v)) return "domain";
  return "username";
}
