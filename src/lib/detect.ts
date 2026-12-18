// Client-side input detection. Mirrors backend/engine/detect.py (`detect_kind`, `validate`,
// with the AS number and hash helpers in backend/engine/types.py) so the search hub can show
// what it thinks you typed before anything is sent.
//
// Hashes: only MD5, SHA-1 and SHA-256 hex digests (32, 40 or 64 hex characters) are
// searchable and detected. They are checked first, before crypto addresses, because a
// 32-character hex string can also pass the legacy Bitcoin address pattern. Other hashes on
// the board (a favicon's mmh3, a photo's perceptual hash) are not searched for.
//
// AS numbers: detected by themselves only with a capital AS or ASN in front ("AS64500",
// "AS 64500", "ASN64500"), so handles such as "as2020" stay usernames. With the AS number
// kind picked by hand, any case and bare digits are taken.
//
// Crypto addresses: Bitcoin, Ethereum, Litecoin, Dogecoin, TRON and Solana, with the same
// rules as backend/engine/transforms/chain_common.py (`chain_of`, `address_problem`). Typed
// with "auto", base58 addresses (Bitcoin's 1... and 3..., Litecoin, Dogecoin, TRON) only count
// when their checksum matches, because their shapes also fit long handles such as
// "3DPrintingEnthusiastFromUK"; Ethereum and lower-case bc1... count by their shape; Solana has
// no checksum and only counts in the form
// nearly every address has. With the crypto kind picked by hand any chain's shape is taken and
// a checksum that does not match is reported as a typo.

import type { EntityType, InputKind } from "../engine/types";

const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^(?=.*:)[0-9a-fA-F:]{2,39}$/;
const PHONE = /^\+\d[\d\s().-]{6,18}$/;
const PHONE_LOOSE = /^\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/;
const ETH = /^0x[a-fA-F0-9]{40}$/;
const BECH32_BTC = /^bc1[a-z0-9]{25,62}$/;
const DISCORD = /^\d{17,20}$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
const NAME = /^[\p{L}][\p{L}'’.-]+(\s+[\p{L}][\p{L}'’.-]+){1,3}$/u;
const USERNAME = /^@?[A-Za-z0-9._-]{2,40}$/;
const ASN = /^(?:AS|ASN) ?(\d{1,10})$/i;
const ASN_WRITTEN = /^(?:AS|ASN) ?\d{1,10}$/;
const HEX = /^[0-9a-fA-F]{32,64}$/;
const ASN_MAX = 4294967295;
const HASH_LENGTHS: Record<number, "md5" | "sha1" | "sha256"> = { 32: "md5", 40: "sha1", 64: "sha256" };

/**
 * "AS64500" for "AS64500", "as64500", "AS 64500" or "ASN64500", or null. Plain digits ("64500")
 * only count with `bare`, when the AS number kind was picked by hand.
 */
export function asnValue(raw: string, bare = false): string | null {
  const v = raw.trim();
  const m = v.match(ASN);
  const digits = m ? m[1] : bare && /^\d{1,10}$/.test(v) ? v : null;
  if (!digits) return null;
  const n = Number(digits);
  return n >= 1 && n <= ASN_MAX ? `AS${n}` : null;
}

export type Chain = "bitcoin" | "ethereum" | "litecoin" | "dogecoin" | "tron" | "solana";

const CHAIN_NAMES: Record<Chain, string> = {
  bitcoin: "Bitcoin",
  ethereum: "Ethereum",
  litecoin: "Litecoin",
  dogecoin: "Dogecoin",
  tron: "TRON",
  solana: "Solana",
};
const NOT_AN_ADDRESS =
  "That is not an address Vantage can look up. It reads Bitcoin, Ethereum, Litecoin, Dogecoin, TRON and Solana addresses.";

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58 = "[1-9A-HJ-NP-Za-km-z]";
const EVM = /^0x[0-9a-fA-F]{40}$/;
const SEGWIT = /^(bc|ltc)1[0-9a-z]{25,87}$/;
// the shapes alone, tried in this order when no checksum matches
const SHAPES: [Chain, RegExp][] = [
  ["bitcoin", new RegExp(`^[13]${B58}{25,34}$`)],
  ["litecoin", new RegExp(`^[LM]${B58}{26,33}$`)],
  ["dogecoin", new RegExp(`^[DA9]${B58}{33}$`)],
  ["tron", new RegExp(`^T${B58}{33}$`)],
];
// base58check version bytes; 0x05 ("3...") is shared by Bitcoin and old Litecoin and read as Bitcoin
const VERSIONS: Record<number, Chain> = {
  0x00: "bitcoin",
  0x05: "bitcoin",
  0x30: "litecoin",
  0x32: "litecoin",
  0x1e: "dogecoin",
  0x16: "dogecoin",
  0x41: "tron",
};

// SHA-256, synchronous: detection runs on every keystroke and WebCrypto only answers async.
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

function sha256(data: Uint8Array): Uint8Array {
  const bits = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
  return out;
}

function b58decode(text: string): Uint8Array | null {
  if (!text || text.length > 128) return null;
  let n = BigInt(0);
  const base = BigInt(58);
  for (const ch of text) {
    const i = B58_ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * base + BigInt(i);
  }
  const body: number[] = [];
  const byte = BigInt(256);
  while (n > BigInt(0)) {
    body.unshift(Number(n % byte));
    n /= byte;
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const out = new Uint8Array(zeros + body.length);
  out.set(body, zeros);
  return out;
}

/** The payload (version byte first) of a base58check string, or null when it is not one. */
function b58checkPayload(text: string): Uint8Array | null {
  const raw = b58decode(text);
  if (!raw || raw.length < 5) return null;
  const sum = sha256(sha256(raw.subarray(0, raw.length - 4)));
  for (let i = 0; i < 4; i++) if (sum[i] !== raw[raw.length - 4 + i]) return null;
  return raw.subarray(0, raw.length - 4);
}

// bech32 / bech32m (BIP 173, BIP 350)
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M = 0x2bc830a3;

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk = (chk ^ gen[i]) >>> 0;
  }
  return chk;
}

function segwitValid(address: string): boolean {
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) return false;
  const a = address.toLowerCase();
  const pos = a.lastIndexOf("1");
  if (pos < 1 || pos + 7 > a.length || a.length > 90) return false;
  const hrp = a.slice(0, pos);
  const data = [...a.slice(pos + 1)].map((c) => BECH32.indexOf(c));
  if (!data.length || data.includes(-1)) return false;
  const version = data[0];
  const expanded = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const check = polymod(expanded.concat(data));
  if (version > 16 || check !== (version === 0 ? 1 : BECH32M)) return false;
  // regroup the 5-bit program into bytes, without padding
  let acc = 0;
  let nbits = 0;
  let length = 0;
  for (const value of data.slice(1, -6)) {
    acc = ((acc << 5) | value) & 0xfff;
    nbits += 5;
    while (nbits >= 8) {
      nbits -= 8;
      length++;
    }
  }
  if (nbits >= 5 || (acc << (8 - nbits)) & 0xff) return false;
  if (length < 2 || length > 40) return false;
  return version !== 0 || length === 20 || length === 32;
}

/**
 * The chain an address is written for, by its shape (a checksum that matches decides between
 * chains that share one), or null. Any EVM address reads as Ethereum.
 */
export function chainOf(value: string): Chain | null {
  const v = value.trim();
  if (EVM.test(v)) return "ethereum";
  const low = v.toLowerCase();
  const m = low.match(SEGWIT);
  if (m && (v === low || v === v.toUpperCase())) return m[1] === "bc" ? "bitcoin" : "litecoin";
  if (v.length < 25 || v.length > 44 || [...v].some((c) => !B58_ALPHABET.includes(c))) return null;
  const payload = b58checkPayload(v);
  if (payload && payload.length === 21) return VERSIONS[payload[0]] ?? null;
  const raw = b58decode(v);
  if (raw && raw.length === 32) return "solana";
  for (const [chain, shape] of SHAPES) if (shape.test(v)) return chain;
  return null;
}

/** Why the address cannot be one of chain's (a typo, usually), or null when it is fine. */
export function addressProblem(chain: Chain, value: string): string | null {
  const v = value.trim();
  const name = CHAIN_NAMES[chain];
  const typo = `This is not a valid ${name} address: its checksum does not match. Check it for a typo.`;
  if (chain === "ethereum") return EVM.test(v) ? null : `This is not a valid ${name} address.`;
  const segwit = v.toLowerCase().match(SEGWIT);
  if (segwit) {
    if ((segwit[1] === "bc" ? "bitcoin" : "litecoin") !== chain) return `This is not a ${name} address.`;
    return segwitValid(v) ? null : typo;
  }
  if (chain === "solana") {
    const raw = b58decode(v);
    return raw && raw.length === 32 ? null : "This is not a valid Solana address.";
  }
  const payload = b58checkPayload(v);
  if (!payload || payload.length !== 21) return typo;
  return VERSIONS[payload[0]] === chain ? null : `This is not a ${name} address.`;
}

function solanaAuto(v: string): boolean {
  if (v.length !== 43 && v.length !== 44) return false;
  if (!/[A-Z]/.test(v) || !/[a-z]/.test(v) || !/[0-9]/.test(v)) return false;
  const raw = b58decode(v);
  return raw !== null && raw.length === 32;
}

/** Read as a crypto address when typed with "auto". */
function isCrypto(v: string): boolean {
  if (ETH.test(v) || BECH32_BTC.test(v)) return true;
  if (v.length < 25 || v.length > 90) return false;
  const chain = chainOf(v);
  if (chain === "solana") return solanaAuto(v);
  return chain !== null && addressProblem(chain, v) === null;
}

/** "md5", "sha1" or "sha256" for a hex digest of that length, else null. */
export function hashAlgorithm(raw: string): "md5" | "sha1" | "sha256" | null {
  const v = raw.trim();
  return HEX.test(v) ? (HASH_LENGTHS[v.length] ?? null) : null;
}

// common TLDs that also appear as the last part of dotted handles, so
// `john.doe` is not mistaken for a domain
const HANDLE_TAILS = new Set(["doe", "dev", "me", "io", "jr", "sr", "x", "js", "py"]);

export function detectKind(raw: string): EntityType {
  const v = raw.trim();
  if (!v) return "username";
  if (hashAlgorithm(v)) return "hash";
  if (ASN_WRITTEN.test(v) && asnValue(v)) return "asn";
  if (EMAIL.test(v)) return "email";
  if (IPV4.test(v) || IPV6.test(v)) return "ip";
  if (isCrypto(v)) return "crypto";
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
    case "crypto": {
      const chain = chainOf(v);
      return chain ? addressProblem(chain, v) : NOT_AN_ADDRESS;
    }
    case "discord":
      return DISCORD.test(v) ? null : "A Discord ID is 17 to 20 digits.";
    case "phone":
      return /\d{7,}/.test(v.replace(/\D/g, "")) ? null : "A phone number needs at least 7 digits.";
    case "username":
      return USERNAME.test(v) ? null : "Usernames can use letters, numbers, dot, dash and underscore.";
    case "name":
      return v.split(/\s+/).length >= 2 ? null : "Type a first and last name.";
    case "asn":
      return asnValue(v, true) ? null : "That is not an AS number. It looks like AS64500.";
    case "hash":
      return hashAlgorithm(v) ? null : "A hash here is an MD5, SHA-1 or SHA-256 digest: 32, 40 or 64 hex characters.";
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
