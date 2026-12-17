// Per-type presentation: icon, singular/plural names, what the inspector leads with.
// Types are told apart by their icon, never by colour (colour is reserved for state).

import {
  At,
  Buildings,
  CurrencyBtc,
  DiscordLogo,
  EnvelopeSimple,
  Globe,
  HardDrives,
  IdentificationCard,
  Image as ImageIcon,
  LinkSimple,
  MapPin,
  Phone,
  Plug,
  ShieldWarning,
  User,
  UserCircle,
  Wallet,
  type Icon,
} from "@phosphor-icons/react";
import type { Confidence, Entity, EntityType, Severity } from "../engine/types";
import { SEVERITY_RANK } from "../engine/types";

export interface TypeMeta {
  icon: Icon;
  one: string;
  many: string;
  /** shown under the search hub when this kind is picked */
  hint: string;
}

export const TYPE_META: Record<EntityType, TypeMeta> = {
  email: { icon: EnvelopeSimple, one: "Email", many: "Emails", hint: "name@example.com" },
  username: { icon: At, one: "Username", many: "Usernames", hint: "handle, with or without @" },
  name: { icon: IdentificationCard, one: "Full name", many: "Names", hint: "first and last name" },
  person: { icon: User, one: "Person", many: "People", hint: "" },
  phone: { icon: Phone, one: "Phone", many: "Phones", hint: "+94 77 123 4567" },
  domain: { icon: Globe, one: "Domain", many: "Domains", hint: "example.com" },
  url: { icon: LinkSimple, one: "Link", many: "Links", hint: "" },
  ip: { icon: HardDrives, one: "IP address", many: "IP addresses", hint: "8.8.8.8 or 2001:db8::1" },
  service: { icon: Plug, one: "Exposed service", many: "Exposed services", hint: "" },
  org: { icon: Buildings, one: "Organisation", many: "Organisations", hint: "" },
  location: { icon: MapPin, one: "Place", many: "Places", hint: "" },
  account: { icon: UserCircle, one: "Account", many: "Accounts", hint: "" },
  breach: { icon: ShieldWarning, one: "Breach", many: "Breaches", hint: "" },
  crypto: { icon: CurrencyBtc, one: "Crypto address", many: "Crypto addresses", hint: "BTC or ETH address" },
  wallet: { icon: Wallet, one: "Wallet", many: "Wallets", hint: "" },
  discord: { icon: DiscordLogo, one: "Discord ID", many: "Discord IDs", hint: "17–20 digit user ID" },
  image: { icon: ImageIcon, one: "Image", many: "Images", hint: "" },
};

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

export function topSeverity(e: Entity): Severity | null {
  if (!e.findings?.length) return null;
  return e.findings.reduce<Severity>(
    (best, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[best] ? f.severity : best),
    "info"
  );
}

/** A finding counts as an alarm (red) from medium upward. */
export function isAlarm(e: Entity): boolean {
  const s = topSeverity(e);
  return s != null && SEVERITY_RANK[s] >= SEVERITY_RANK.medium;
}

/** Can this entity be pivoted on (sent back through the engine)? */
export const PIVOTABLE: EntityType[] = ["email", "username", "name", "phone", "domain", "ip", "crypto", "discord", "account", "person", "url"];

export function canPivot(e: Entity): boolean {
  return PIVOTABLE.includes(e.type);
}

export function sevVar(s: Severity): string {
  return `var(--sev-${s})`;
}
