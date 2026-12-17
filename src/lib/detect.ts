// Client-side input detection. Mirrors backend/engine/registry.py `detect_kind`
// so the search hub can show what it thinks you typed before anything is sent.

import type { EntityType, InputKind } from "../engine/types";

const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^(?=.*:)[0-9a-fA-F:]{2,39}$/;
const PHONE = /^\+\d[\d\s().-]{6,18}$/;
const PHONE_LOOSE = /^\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/;
const ETH = /^0x[a-fA-F0-9]{40}$/;
const BTC = /^([13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[a-z0-9]{25,62})$/;
const DISCORD = /^\d{17,20}$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
const NAME = /^[\p{L}][\p{L}'’.-]+(\s+[\p{L}][\p{L}'’.-]+){1,3}$/u;
const USERNAME = /^@?[A-Za-z0-9._-]{2,40}$/;

// common TLDs that also appear as the last part of dotted handles, so
// `john.doe` is not mistaken for a domain
const HANDLE_TAILS = new Set(["doe", "dev", "me", "io", "jr", "sr", "x", "js", "py"]);

export function detectKind(raw: string): EntityType {
  const v = raw.trim();
  if (!v) return "username";
  if (EMAIL.test(v)) return "email";
  if (IPV4.test(v) || IPV6.test(v)) return "ip";
  if (ETH.test(v) || BTC.test(v)) return "crypto";
  if (DISCORD.test(v)) return "discord";
  if (PHONE.test(v) || PHONE_LOOSE.test(v)) return "phone";
  if (DOMAIN.test(v)) {
    const tail = v.split(".").pop()!.toLowerCase();
    if (!HANDLE_TAILS.has(tail) || v.split(".").length > 2) return "domain";
  }
  if (NAME.test(v)) return "name";
  return "username";
}

export function resolveKind(kind: InputKind, value: string): EntityType {
  return kind === "auto" ? detectKind(value) : kind;
}

/** Is this value acceptable for the given kind? Returns a reason when it is not. */
export function validate(kind: EntityType, raw: string): string | null {
  const v = raw.trim();
  if (!v) return "Type something to search for.";
  if (v.length > 256) return "That is longer than any identifier Vantage can look up.";
  switch (kind) {
    case "email":
      return EMAIL.test(v) ? null : "That does not look like an email address.";
    case "ip":
      return IPV4.test(v) || IPV6.test(v) ? null : "That is not a valid IPv4 or IPv6 address.";
    case "domain":
      return DOMAIN.test(v) ? null : "That is not a valid domain name.";
    case "crypto":
      return ETH.test(v) || BTC.test(v) ? null : "Only Bitcoin and Ethereum addresses are supported.";
    case "discord":
      return DISCORD.test(v) ? null : "A Discord ID is 17 to 20 digits.";
    case "phone":
      return /\d{7,}/.test(v.replace(/\D/g, "")) ? null : "A phone number needs at least 7 digits.";
    case "username":
      return USERNAME.test(v) ? null : "Usernames can use letters, numbers, dot, dash and underscore.";
    case "name":
      return v.split(/\s+/).length >= 2 ? null : "Type a first and last name.";
    default:
      return null;
  }
}

const MAIL_DOMAINS = ["gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com", "gmx.com", "yandex.com", "mail.ru"];

/** `alex@` or `alex@gm` → full address suggestions. */
export function emailCompletions(raw: string): string[] {
  const v = raw.trim();
  const at = v.indexOf("@");
  if (at < 1 || v.indexOf("@", at + 1) !== -1) return [];
  const local = v.slice(0, at);
  const partial = v.slice(at + 1).toLowerCase();
  if (!/^[A-Za-z0-9._%+-]+$/.test(local)) return [];
  return MAIL_DOMAINS.filter((d) => d.startsWith(partial) && d !== partial).map((d) => `${local}@${d}`);
}
