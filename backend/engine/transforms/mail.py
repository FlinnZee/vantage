"""Mail security: can someone send mail that claims to come from this domain?

SPF and DMARC are read from their fixed names. DKIM keys live under a selector the
domain picks (<selector>._domainkey.<domain>), and DNS cannot list them, so the
selectors mail services commonly use are tried. Finding none there proves nothing.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import re
from dataclasses import dataclass

from ..hosts import is_registrable
from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity, Finding
from ._util import finding, plural, text_of
from .email import is_freemail

SOURCE = "Mail security"
_ALL = re.compile(r"(?:^|\s)([+?~-]?)all(?=\s|$)", re.IGNORECASE)
_TAG = re.compile(r"\s*([a-z]{1,10})\s*=\s*([^;]{0,500})", re.IGNORECASE)
_DKIM_TAG = re.compile(r"\s*([a-z]{1,10})\s*=\s*([^;]{0,4000})", re.IGNORECASE)

# Selectors that mail services and common setups publish their DKIM keys under: Google
# Workspace (google), Microsoft 365 (selector1/2), Mailchimp and Mandrill (k1-k3, mandrill),
# Fastmail (fm1/2), Proton (protonmail), Zoho, iCloud (sig1), HubSpot (hs1/2), Mailjet,
# SendGrid (s1/s2, smtpapi), Campaign Monitor (cm), Amazon SES users (amazonses) and the
# defaults of most mail servers. One TXT lookup each.
DKIM_SELECTORS = (
    "default", "google", "selector1", "selector2", "k1", "k2", "k3", "s1", "s2", "dkim", "mail",
    "smtp", "key1", "sig1", "fm1", "fm2", "protonmail", "zoho", "mandrill", "mxvault", "hs1", "hs2",
    "mailjet", "smtpapi", "cm", "amazonses",
)
DKIM_PARALLEL = 6
# a record answered for this many selectors is a wildcard, not a set of keys
DKIM_WILDCARD = 8


def mail_domain(entity: Entity) -> str:
    value = entity.value.strip().lower()
    return value.split("@", 1)[1] if entity.type == "email" else value


def _applies(entity: Entity) -> bool:
    if entity.type == "email":
        return "@" in entity.value and not is_freemail(mail_domain(entity))
    return is_registrable(entity.value)


def dmarc_tags(record: str) -> dict[str, str]:
    tags: dict[str, str] = {}
    for part in record.split(";")[:20]:
        m = _TAG.fullmatch(part.strip()) if part.strip() else None
        if m:
            tags[m.group(1).lower()] = m.group(2).strip()
    return tags


def spf_findings(domain: str, records: list[str]) -> list[Finding]:
    spf = [r for r in records if r.lower().startswith("v=spf1")]
    if not spf:
        return [finding("No SPF record", f"{domain} does not say which servers may send its mail", "medium", SOURCE)]
    if len(spf) > 1:
        return [finding("Multiple SPF records", f"{domain} publishes {len(spf)} SPF records, which makes SPF invalid", "medium", SOURCE)]
    m = _ALL.search(spf[0])
    qualifier = m.group(1) if m else None
    if qualifier in ("", "+"):
        return [finding("SPF allows any sender", f"{domain} ends its SPF record with +all", "high", SOURCE)]
    if qualifier == "?":
        return [finding("SPF is neutral", f"{domain} ends its SPF record with ?all, so it blocks nothing", "low", SOURCE)]
    return []


def dmarc_findings(domain: str, records: list[str]) -> list[Finding]:
    dmarc = [r for r in records if r.lower().startswith("v=dmarc1")]
    if not dmarc:
        return [finding("No DMARC record", f"mail claiming to be from {domain} can be spoofed", "medium", SOURCE)]
    policy = dmarc_tags(dmarc[0]).get("p", "none").lower()
    if policy == "none":
        return [finding("DMARC policy is none", f"spoofed mail from {domain} is only reported, not blocked", "low", SOURCE)]
    return []


# ---------------------------------------------------------------- DKIM
@dataclass(frozen=True)
class DkimKey:
    selector: str
    algorithm: str  # "rsa 2048", "ed25519", or "revoked" when p= is empty
    bits: int | None = None


def dkim_tags(record: str) -> dict[str, str]:
    tags: dict[str, str] = {}
    for part in record.split(";")[:20]:
        m = _DKIM_TAG.fullmatch(part.strip()) if part.strip() else None
        if m:
            tags[m.group(1).lower()] = re.sub(r"\s+", "", m.group(2))
    return tags


def _der_item(data: bytes, i: int) -> tuple[int, bytes, int]:
    """(tag, contents, next index) of the DER item at data[i]."""
    if i + 2 > len(data):
        raise ValueError("short DER")
    tag, length = data[i], data[i + 1]
    i += 2
    if length & 0x80:
        count = length & 0x7F
        if not 1 <= count <= 4 or i + count > len(data):
            raise ValueError("bad DER length")
        length = int.from_bytes(data[i : i + count], "big")
        i += count
    if i + length > len(data):
        raise ValueError("DER item runs past the end")
    return tag, data[i : i + length], i + length


def rsa_bits(der: bytes) -> int | None:
    """Modulus size of an RSA public key, as SubjectPublicKeyInfo or a bare RSAPublicKey."""
    try:
        tag, body, _ = _der_item(der, 0)
        if tag != 0x30:
            return None
        first, inner, after = _der_item(body, 0)
        if first == 0x30:  # SubjectPublicKeyInfo: algorithm, then the key in a BIT STRING
            tag, bits, _ = _der_item(body, after)
            if tag != 0x03 or not bits:
                return None
            tag, body, _ = _der_item(bits[1:], 0)
            if tag != 0x30:
                return None
            first, inner, _ = _der_item(body, 0)
        if first != 0x02:
            return None
        n = inner.lstrip(b"\x00")
        return n[0].bit_length() + 8 * (len(n) - 1) if n else None
    except ValueError:
        return None


def dkim_key(selector: str, record: str) -> DkimKey | None:
    tags = dkim_tags(record)
    if "p" not in tags or tags.get("v", "DKIM1").upper() != "DKIM1":
        return None
    if not tags["p"]:
        return DkimKey(selector, "revoked")
    kind = tags.get("k", "rsa").lower()
    if kind == "ed25519":
        return DkimKey(selector, "ed25519")
    try:
        der = base64.b64decode(tags["p"], validate=True)
    except (binascii.Error, ValueError):
        return DkimKey(selector, kind)
    bits = rsa_bits(der) if kind == "rsa" else None
    return DkimKey(selector, f"{kind} {bits}" if bits else kind, bits)


async def dkim_keys(ctx: Ctx, domain: str) -> tuple[list[DkimKey], int]:
    """Keys found at the common selectors, and how many lookups failed."""
    gate = asyncio.Semaphore(DKIM_PARALLEL)

    async def one(selector: str) -> list[str]:
        async with gate:
            return await ctx.dns.query(f"{selector}._domainkey.{domain}", "TXT")

    answers = await asyncio.gather(*(one(s) for s in DKIM_SELECTORS), return_exceptions=True)
    failed = sum(1 for a in answers if isinstance(a, BaseException))
    for a in answers:
        if isinstance(a, BaseException) and not isinstance(a, DnsError):
            raise a
    found: dict[str, list[str]] = {}
    for selector, answer in zip(DKIM_SELECTORS, answers, strict=True):
        if isinstance(answer, list):
            record = next((r for r in answer if "p=" in r.replace(" ", "")), None)
            if record:
                found.setdefault(record, []).append(selector)
    keys: list[DkimKey] = []
    for record, selectors in found.items():
        if len(selectors) >= DKIM_WILDCARD:
            continue
        for selector in selectors:
            key = dkim_key(selector, record)
            if key:
                keys.append(key)
    return keys, failed


def dkim_findings(domain: str, keys: list[DkimKey]) -> list[Finding]:
    out: list[Finding] = []
    for key in keys:
        if key.bits is None:
            continue
        if key.bits < 1024:
            out.append(finding("Weak DKIM key", f"{domain} signs mail with a {key.bits}-bit RSA key (selector {key.selector}), short enough to be broken", "high", SOURCE))
        elif key.bits < 2048:
            out.append(finding("Short DKIM key", f"{domain} signs mail with a {key.bits}-bit RSA key (selector {key.selector}); 2048 bits is the current advice", "low", SOURCE))
    return out


def dkim_summary(keys: list[DkimKey]) -> str:
    if not keys:
        return f"No key at the {len(DKIM_SELECTORS)} common selectors checked"
    return ", ".join(f"{k.selector} ({k.algorithm})" for k in keys)


@register(
    "mail_security",
    "Mail security",
    {"domain", "email"},
    "SPF, DMARC and DKIM records: how easily mail from this domain can be spoofed",
    when=_applies,
)
async def mail_security(entity: Entity, ctx: Ctx) -> Result:
    domain = mail_domain(entity)
    if not domain:
        raise SourceError("No domain to check.")
    spf_res, dmarc_res, dkim_res = await asyncio.gather(
        ctx.dns.query(domain, "TXT"),
        ctx.dns.query(f"_dmarc.{domain}", "TXT"),
        asyncio.wait_for(dkim_keys(ctx, domain), timeout=ctx.settings.timeout * 1.5),
        return_exceptions=True,
    )
    if isinstance(spf_res, BaseException) and isinstance(dmarc_res, BaseException):
        if isinstance(spf_res, DnsError):
            raise SourceError(str(spf_res))
        raise spf_res
    findings: list[Finding] = []
    props: dict[str, str | None] = {}
    notes: list[str] = []
    if isinstance(spf_res, list):
        findings += spf_findings(domain, spf_res)
        props["spf"] = text_of(next((r for r in spf_res if r.lower().startswith("v=spf1")), None), 300)
    else:
        notes.append(f"SPF lookup failed: {spf_res}")
    if isinstance(dmarc_res, list):
        findings += dmarc_findings(domain, dmarc_res)
        props["dmarc"] = text_of(next((r for r in dmarc_res if r.lower().startswith("v=dmarc1")), None), 300)
    else:
        notes.append(f"DMARC lookup failed: {dmarc_res}")
    keys: list[DkimKey] = []
    if isinstance(dkim_res, tuple):
        keys, failed = dkim_res
        if failed == len(DKIM_SELECTORS):
            notes.append("DKIM lookups failed")
        else:
            props["dkim"] = dkim_summary(keys)
            if failed:
                notes.append(f"{plural(failed, 'DKIM lookup')} of {len(DKIM_SELECTORS)} failed")
    elif isinstance(dkim_res, asyncio.TimeoutError):
        notes.append("DKIM lookups took too long")
    else:
        notes.append(f"DKIM lookups failed: {dkim_res}")
    findings += dkim_findings(domain, keys)
    if not findings and not notes:
        signed = " and publishes DKIM keys" if any(k.algorithm != "revoked" for k in keys) else ""
        findings.append(finding("Mail authentication", f"{domain} has SPF and an enforcing DMARC policy{signed}", "info", SOURCE))
    out = Result()
    out.annotate(entity, findings=findings, props=props)
    if notes:
        out.note = "; ".join(notes)
    return out
