// Per-type presentation: icon, singular/plural names, what the inspector leads with.
// Types are told apart by their icon, never by colour (colour is reserved for state).

import {
  ArrowsLeftRight,
  At,
  Buildings,
  Certificate,
  ChatText,
  ClipboardText,
  ClockCounterClockwise,
  CurrencyBtc,
  DiscordLogo,
  EnvelopeSimple,
  FileText,
  GitBranch,
  Globe,
  HardDrives,
  Hash,
  IdentificationCard,
  Image as ImageIcon,
  Key,
  LinkSimple,
  MapPin,
  Network,
  Phone,
  Plug,
  Question,
  ShieldWarning,
  User,
  UserCircle,
  Wallet,
  type Icon,
} from "@phosphor-icons/react";
import { useCallback } from "react";
import type { Confidence, Entity, EntityType, Severity, SourceInfo } from "../engine/types";
import { SEVERITY_RANK } from "../engine/types";
import { useApp } from "../store/app";
import { hashAlgorithm } from "./detect";

export interface TypeMeta {
  icon: Icon;
  one: string;
  many: string;
  /** shown under the search hub when this kind is picked */
  hint: string;
  /** values of this type are identifiers (addresses, handles, digests), set in Martian Mono when shown as they are */
  ident: boolean;
}

export const TYPE_META: Record<EntityType, TypeMeta> = {
  email: { icon: EnvelopeSimple, one: "Email", many: "Emails", hint: "name@example.com", ident: true },
  username: { icon: At, one: "Username", many: "Usernames", hint: "handle, with or without @", ident: true },
  name: { icon: IdentificationCard, one: "Full name", many: "Names", hint: "first and last name", ident: false },
  person: { icon: User, one: "Person", many: "People", hint: "", ident: false },
  phone: { icon: Phone, one: "Phone", many: "Phones", hint: "+94 77 123 4567", ident: true },
  domain: { icon: Globe, one: "Domain", many: "Domains", hint: "example.com", ident: true },
  url: { icon: LinkSimple, one: "Link", many: "Links", hint: "", ident: true },
  ip: { icon: HardDrives, one: "IP address", many: "IP addresses", hint: "8.8.8.8 or 2001:db8::1", ident: true },
  service: { icon: Plug, one: "Exposed service", many: "Exposed services", hint: "", ident: false },
  org: { icon: Buildings, one: "Organisation", many: "Organisations", hint: "", ident: false },
  location: { icon: MapPin, one: "Place", many: "Places", hint: "", ident: false },
  account: { icon: UserCircle, one: "Account", many: "Accounts", hint: "", ident: false },
  breach: { icon: ShieldWarning, one: "Breach", many: "Breaches", hint: "", ident: false },
  crypto: { icon: CurrencyBtc, one: "Crypto address", many: "Crypto addresses", hint: "BTC, ETH, LTC, DOGE, TRX or SOL address", ident: true },
  wallet: { icon: Wallet, one: "Wallet", many: "Wallets", hint: "", ident: true },
  discord: { icon: DiscordLogo, one: "Discord ID", many: "Discord IDs", hint: "17–20 digit user ID", ident: true },
  image: { icon: ImageIcon, one: "Image", many: "Images", hint: "", ident: false },
  // 2.1
  certificate: { icon: Certificate, one: "Certificate", many: "Certificates", hint: "", ident: true },
  asn: { icon: Network, one: "Autonomous system", many: "Autonomous systems", hint: "AS64500", ident: true },
  hash: { icon: Hash, one: "Hash", many: "Hashes", hint: "MD5, SHA-1 or SHA-256 in hex", ident: true },
  transaction: { icon: ArrowsLeftRight, one: "Transaction", many: "Transactions", hint: "", ident: true },
  post: { icon: ChatText, one: "Post", many: "Posts", hint: "", ident: false },
  paste: { icon: ClipboardText, one: "Paste", many: "Pastes", hint: "", ident: false },
  snapshot: { icon: ClockCounterClockwise, one: "Snapshot", many: "Snapshots", hint: "", ident: false },
  file: { icon: FileText, one: "File", many: "Files", hint: "", ident: false },
  repo: { icon: GitBranch, one: "Repository", many: "Repositories", hint: "", ident: true },
  pgp_key: { icon: Key, one: "Public key", many: "Public keys", hint: "", ident: true },
};

const UNKNOWN_TYPE: TypeMeta = { icon: Question, one: "Result", many: "Results", hint: "", ident: false };

/**
 * TYPE_META for a type that came from outside the app (an engine, an imported case) and may be
 * one this version does not know yet. Never undefined, so a newer engine cannot crash a view.
 */
export function typeMeta(type: string): TypeMeta {
  return (TYPE_META as Record<string, TypeMeta | undefined>)[type] ?? UNKNOWN_TYPE;
}

/** Whether a type's values are identifiers, shown in Martian Mono when the label is the value itself. */
export function isIdentType(type: string): boolean {
  return typeMeta(type).ident;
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

/**
 * 2.1 types that can be pivoted on once the engine has a source that takes them, so a lead is
 * only offered when expanding it can find something.
 */
export const PIVOTABLE_WITH_SOURCE: EntityType[] = ["asn", "hash", "certificate", "transaction", "repo", "pgp_key", "post", "paste", "snapshot", "file"];

/**
 * The file digest a hash entity holds ("md5", "sha1" or "sha256"), or null for any other hash:
 * a favicon's mmh3 or a photo's perceptual hash, which no lookup service takes. Mirrors
 * `digest_of` in backend/engine/types.py: the value's shape decides unless a source said
 * otherwise in props.algorithm.
 */
export function digestOf(e: Pick<Entity, "type" | "value" | "props">): "md5" | "sha1" | "sha256" | null {
  if (e.type !== "hash") return null;
  const shape = hashAlgorithm(e.value);
  const stated = (e.props?.algorithm ?? "").toLowerCase().replace(/-/g, "");
  return shape && stated && stated !== shape ? null : shape;
}

/** The 2.1 types that a source turned on takes, as one sorted string (stable while nothing changes). */
function leadTypesOf(sources: SourceInfo[]): string {
  const types = new Set<string>();
  for (const s of sources) if (s.enabled) for (const t of s.accepts) if ((PIVOTABLE_WITH_SOURCE as string[]).includes(t)) types.add(t);
  return [...types].sort().join(" ");
}

function pivotWith(e: Entity, leadTypes: string): boolean {
  if (PIVOTABLE.includes(e.type)) return true;
  if (!PIVOTABLE_WITH_SOURCE.includes(e.type) || !leadTypes.split(" ").includes(e.type)) return false;
  // a hash is only worth expanding when it is a file digest; sources that take hashes skip the rest
  return e.type !== "hash" || digestOf(e) !== null;
}

/**
 * Can this entity be pivoted on (sent back through the engine) with what the engine has now?
 * Reads the store once, so it suits event handlers and one-off checks. A view that shows leads
 * should use `useCanPivot()` instead, which re-renders it when /sources loads or a source is
 * turned on or off.
 */
export function canPivot(e: Entity): boolean {
  return pivotWith(e, leadTypesOf(useApp.getState().backend.sources));
}

/**
 * The 2.1 types that count as leads right now, as one string. Subscribes the component, so it
 * re-renders when /sources loads or a source is turned on or off; put it in the dependency list
 * of a memo or effect that calls `canPivot`.
 */
export function useLeadTypes(): string {
  return useApp((s) => leadTypesOf(s.backend.sources));
}

/**
 * `canPivot` for a view: the returned function changes whenever the answer for some entity can
 * change (sources loaded, a source turned on or off), so memos that list it as a dependency
 * recompute.
 */
export function useCanPivot(): (e: Entity) => boolean {
  const leadTypes = useLeadTypes();
  return useCallback((e: Entity) => pivotWith(e, leadTypes), [leadTypes]);
}

export function sevVar(s: Severity): string {
  return `var(--sev-${s})`;
}
