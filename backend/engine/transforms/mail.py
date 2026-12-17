"""Mail security: can someone send mail that claims to come from this domain?"""
from __future__ import annotations

import asyncio
import re

from ..hosts import is_registrable
from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity, Finding
from ._util import finding, text_of
from .email import is_freemail

SOURCE = "Mail security"
_ALL = re.compile(r"(?:^|\s)([+?~-]?)all(?=\s|$)", re.IGNORECASE)
_TAG = re.compile(r"\s*([a-z]{1,10})\s*=\s*([^;]{0,500})", re.IGNORECASE)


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


@register(
    "mail_security",
    "Mail security",
    {"domain", "email"},
    "SPF and DMARC records: how easily mail from this domain can be spoofed",
    when=_applies,
)
async def mail_security(entity: Entity, ctx: Ctx) -> Result:
    domain = mail_domain(entity)
    if not domain:
        raise SourceError("No domain to check.")
    spf_res, dmarc_res = await asyncio.gather(
        ctx.dns.query(domain, "TXT"), ctx.dns.query(f"_dmarc.{domain}", "TXT"), return_exceptions=True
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
    if not findings and not notes:
        findings.append(finding("Mail authentication", f"{domain} has SPF and an enforcing DMARC policy", "info", SOURCE))
    out = Result()
    out.annotate(entity, findings=findings, props=props)
    if notes:
        out.note = "; ".join(notes)
    return out
