// What the page calls each kind of result, the icon it draws for it, and how
// sure and how serious results are: the app's own words, icons and rules
// (src/lib/entity.tsx), for the kinds the page shows (what search takes and the
// demo case's results). Kept here rather than imported: the app's table holds
// every kind it knows, with an icon each, and importing any of it would put all
// of them on the first screen.

import {
  At,
  Buildings,
  CurrencyBtc,
  DiscordLogo,
  EnvelopeSimple,
  Globe,
  HardDrives,
  Hash,
  IdentificationCard,
  Image as ImageIcon,
  LinkSimple,
  MapPin,
  Network,
  Phone,
  Plug,
  ShieldWarning,
  User,
  UserCircle,
  Wallet,
  type Icon,
} from "@phosphor-icons/react";
import { SEVERITY_RANK, type Confidence, type Entity, type Severity } from "@app/engine/types";

export interface TypeInfo {
  icon: Icon;
  one: string;
}

const TYPES: Record<string, TypeInfo> = {
  email: { icon: EnvelopeSimple, one: "Email" },
  username: { icon: At, one: "Username" },
  name: { icon: IdentificationCard, one: "Full name" },
  person: { icon: User, one: "Person" },
  phone: { icon: Phone, one: "Phone" },
  domain: { icon: Globe, one: "Domain" },
  url: { icon: LinkSimple, one: "Link" },
  ip: { icon: HardDrives, one: "IP address" },
  service: { icon: Plug, one: "Exposed service" },
  org: { icon: Buildings, one: "Organisation" },
  location: { icon: MapPin, one: "Place" },
  account: { icon: UserCircle, one: "Account" },
  breach: { icon: ShieldWarning, one: "Breach" },
  crypto: { icon: CurrencyBtc, one: "Crypto address" },
  wallet: { icon: Wallet, one: "Wallet" },
  discord: { icon: DiscordLogo, one: "Discord ID" },
  image: { icon: ImageIcon, one: "Image" },
  asn: { icon: Network, one: "AS number" },
  hash: { icon: Hash, one: "File hash" },
};

/** The name and icon for a kind of result or input. */
export function typeInfo(type: string): TypeInfo {
  return TYPES[type] ?? { icon: LinkSimple, one: type };
}

export const CONFIDENCE_META: Record<Confidence, { label: string; explain: string }> = {
  confirmed: { label: "Confirmed", explain: "An API or a page marker proves this result." },
  likely: { label: "Likely", explain: "Strong signal, but check it before relying on it." },
  unverified: { label: "Unverified", explain: "A lead worth checking, not a result." },
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  info: "Info",
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

/** A result's most serious finding, or null with none. */
export function topSeverity(e: Entity): Severity | null {
  if (!e.findings?.length) return null;
  return e.findings.reduce<Severity>((best, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[best] ? f.severity : best), "info");
}

/** A finding counts as an alarm from medium upward. */
export function isAlarm(e: Entity): boolean {
  const s = topSeverity(e);
  return s != null && SEVERITY_RANK[s] >= SEVERITY_RANK.medium;
}
