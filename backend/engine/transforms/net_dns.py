"""DNS details: text records (and the services a domain has verified itself with), the zone's
SOA, which certificate authorities may issue for it (CAA), and whether it is signed (DNSSEC)."""
from __future__ import annotations

import asyncio
import re
from datetime import date

from ..hosts import is_domain, registrable_domain
from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity, TimePoint
from ._util import finding, text_of
from .net_common import dns_query

MAX_TXT = 12
TXT_SHOWN = 6

# Verification records services ask a domain owner to publish, by prefix (lowercase).
# They show which services the organisation uses.
VERIFICATIONS: tuple[tuple[str, str], ...] = (
    ("google-site-verification=", "Google"),
    ("ms=", "Microsoft 365"),
    ("facebook-domain-verification=", "Meta (Facebook)"),
    ("apple-domain-verification=", "Apple"),
    ("atlassian-domain-verification=", "Atlassian"),
    ("atlassian-sending-domain-verification=", "Atlassian"),
    ("docusign=", "DocuSign"),
    ("adobe-idp-site-verification=", "Adobe"),
    ("adobe-sign-verification=", "Adobe Acrobat Sign"),
    ("stripe-verification=", "Stripe"),
    ("zoom_verify_", "Zoom"),
    ("zoom-domain-verification", "Zoom"),
    ("slack-domain-verification=", "Slack"),
    ("dropbox-domain-verification=", "Dropbox"),
    ("hubspot-developer-verification=", "HubSpot"),
    ("hubspot-site-verification=", "HubSpot"),
    ("yandex-verification:", "Yandex"),
    ("pinterest-site-verification=", "Pinterest"),
    ("twilio-domain-verification=", "Twilio"),
    ("cisco-ci-domain-verification=", "Cisco Webex"),
    ("webexdomainverification.", "Cisco Webex"),
    ("miro-verification=", "Miro"),
    ("teamviewer-sso-verification=", "TeamViewer"),
    ("onetrust-domain-verification=", "OneTrust"),
    ("brevo-code:", "Brevo"),
    ("sendinblue-code:", "Brevo"),
    ("mandrill_verify.", "Mailchimp Transactional"),
    ("smartsheet-site-validation=", "Smartsheet"),
    ("logmein-verification-code=", "LogMeIn"),
    ("citrix-verification-code=", "Citrix"),
    ("amazonses:", "Amazon SES"),
    ("knowbe4-site-verification=", "KnowBe4"),
    ("have-i-been-pwned-verification=", "Have I Been Pwned"),
    ("status-page-domain-verification=", "Atlassian Statuspage"),
    ("segment-site-verification=", "Segment"),
    ("postman-domain-verification=", "Postman"),
    ("canva-site-verification=", "Canva"),
    ("globalsign-domain-verification=", "GlobalSign"),
    ("_globalsign-domain-verification=", "GlobalSign"),
    ("detectify-verification=", "Detectify"),
    ("wrike-verification=", "Wrike"),
    ("loaderio=", "Loader.io"),
    ("mailru-verification:", "Mail.ru"),
    ("bugcrowd-verification=", "Bugcrowd"),
    ("klaviyo-site-verification=", "Klaviyo"),
    ("ahrefs-site-verification_", "Ahrefs"),
    ("gitlab-pages-verification-code=", "GitLab"),
    ("botify-site-verification=", "Botify"),
    ("shopify-verification-code=", "Shopify"),
    ("tiktok-developers-site-verification=", "TikTok"),
    ("fastly-domain-delegation-", "Fastly"),
    ("protonmail-verification=", "Proton Mail"),
    ("zoho-verification=", "Zoho"),
)
DNSSEC_ALGORITHMS = {
    5: "RSA/SHA-1",
    7: "RSA/SHA-1 (NSEC3)",
    8: "RSA/SHA-256",
    10: "RSA/SHA-512",
    13: "ECDSA P-256",
    14: "ECDSA P-384",
    15: "Ed25519",
    16: "Ed448",
}
_SERIAL_DATE = re.compile(r"((?:19|20)\d{2})(\d{2})(\d{2})\d{2}")


def verified_services(txt: list[str]) -> list[str]:
    out: list[str] = []
    for record in txt:
        lowered = record.strip().lower()
        for prefix, service in VERIFICATIONS:
            if lowered.startswith(prefix) and service not in out:
                out.append(service)
                break
    return out


def soa_facts(records: list[str]) -> dict[str, str | None]:
    """primary name server, contact mailbox and serial from 'mname rname serial refresh ...'."""
    if not records:
        return {}
    parts = records[0].split()
    if len(parts) < 3:
        return {}
    mname = parts[0].rstrip(".").lower()
    rname = parts[1].rstrip(".")
    # the first unescaped dot of rname is the @ (hostmaster.example.com -> hostmaster@example.com)
    m = re.match(r"((?:[^.\\]|\\.)+)\.(.+)", rname)
    contact = f"{m.group(1).replace(chr(92) + '.', '.')}@{m.group(2)}".lower() if m else None
    return {"primary_name_server": mname or None, "zone_contact": contact, "zone_serial": parts[2] if parts[2].isdigit() else None}


def serial_date(serial: str | None) -> str | None:
    """The date in a YYYYMMDDnn zone serial, which many zones use, when it is a real past date."""
    if not serial or len(serial) != 10:
        return None
    m = _SERIAL_DATE.fullmatch(serial)
    if not m:
        return None
    try:
        d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None
    return d.isoformat() if d <= date.today() else None


def caa_summary(records: list[str]) -> tuple[list[str], list[str], list[str]]:
    """(who may issue, who may issue wildcards, where to report) from CAA records."""
    issue: list[str] = []
    wild: list[str] = []
    report: list[str] = []
    for record in records:
        parts = record.split(None, 2)
        if len(parts) != 3:
            continue
        tag = parts[1].lower()
        value = parts[2].strip().strip('"').split(";", 1)[0].strip() or "nobody"
        target = {"issue": issue, "issuewild": wild, "iodef": report}.get(tag)
        if target is not None and value not in target:
            target.append(value)
    return issue, wild, report


def dnssec_state(ds: list[str], keys: list[str]) -> tuple[str, list[str]]:
    algorithms: list[str] = []
    for record in ds:
        parts = record.split()
        if len(parts) >= 2 and parts[1].isdigit():
            name = DNSSEC_ALGORITHMS.get(int(parts[1]), f"algorithm {parts[1]}")
            if name not in algorithms:
                algorithms.append(name)
    if ds:
        return ("DNSSEC" + (f", {', '.join(algorithms)}" if algorithms else "")), algorithms
    if keys:
        return "DNSSEC keys published, but no DS record at the parent zone", algorithms
    return "not signed", algorithms


def _valid_domain(entity: Entity) -> bool:
    return is_domain(entity.value.strip().rstrip("."))


@register(
    "dns_details",
    "DNS details",
    {"domain"},
    "Text records and the services the domain verified itself with, zone contact (SOA), allowed certificate authorities (CAA) and DNSSEC",
    when=_valid_domain,
)
async def dns_details(entity: Entity, ctx: Ctx) -> Result:
    domain = entity.value.strip().lower().rstrip(".")
    if not is_domain(domain):
        raise SourceError("That is not a valid domain name.")
    apex = registrable_domain(domain)
    kinds = [("TXT", domain), ("SOA", domain), ("CAA", domain)]
    answers = await asyncio.gather(*(dns_query(ctx, name, kind) for kind, name in kinds), return_exceptions=True)
    records: dict[str, list[str]] = {}
    errors: list[str] = []
    for (kind, _), answer in zip(kinds, answers, strict=True):
        if isinstance(answer, DnsError):
            errors.append(f"{kind}: {answer}")
        elif isinstance(answer, BaseException):
            raise answer
        else:
            records[kind] = answer
    if not records:
        raise SourceError(errors[0] if errors else "DNS lookups failed")

    soa = soa_facts(records.get("SOA") or [])
    zone_apex = bool(soa)  # a name with its own SOA is the top of a zone, where DNSSEC keys live
    caa = records.get("CAA") or []
    caa_from = domain
    lookups = []
    if not caa and domain != apex and "CAA" in records:
        lookups.append(("CAA", apex))  # CAA applies down the tree: the parent's records cover this name
    if zone_apex:
        lookups += [("DS", domain), ("DNSKEY", domain)]
    more = await asyncio.gather(*(dns_query(ctx, name, kind) for kind, name in lookups), return_exceptions=True)
    extra: dict[str, list[str]] = {}
    for (kind, _), answer in zip(lookups, more, strict=True):
        if isinstance(answer, DnsError):
            errors.append(f"{kind}: {answer}")
        elif isinstance(answer, BaseException):
            raise answer
        else:
            extra[kind] = answer
    if extra.get("CAA"):
        caa, caa_from = extra["CAA"], apex

    txt = [t for t in (records.get("TXT") or []) if t.strip()][:MAX_TXT]
    services = verified_services(txt)
    issue, wild, report = caa_summary(caa)
    props: dict[str, str | None] = {
        "text_records": " | ".join(text_of(t, 160) or "" for t in txt[:TXT_SHOWN]) + (f" | and {len(txt) - TXT_SHOWN} more" if len(txt) > TXT_SHOWN else ""),
        "verified_with": ", ".join(services),
        **soa,
        "certificate_authorities": (", ".join(issue) + (f" (from {caa_from})" if caa_from != domain else "")) if issue else None,
        "wildcard_certificate_authorities": ", ".join(wild) if wild else None,
        "certificate_reports_to": ", ".join(report) if report else None,
    }
    findings = []
    if "DS" in extra or "DNSKEY" in extra:
        state, _ = dnssec_state(extra.get("DS") or [], extra.get("DNSKEY") or [])
        props["zone_signing"] = state
        if state.startswith("DNSSEC keys published"):
            findings.append(finding("DNSSEC chain incomplete", f"{domain} publishes DNSSEC keys but its parent zone has no DS record, so nothing is validated", "low", "DNS"))
        elif "SHA-1" in state:
            findings.append(finding("Weak DNSSEC algorithm", f"{domain} is signed with RSA/SHA-1, which is deprecated", "low", "DNS"))
    times = []
    changed = serial_date(soa.get("zone_serial"))
    if changed:
        times.append(TimePoint("DNS zone updated", changed))
    out = Result()
    if any(v for v in props.values()) or findings or times:
        out.annotate(entity, props=props, findings=findings, times=times)
    out.note = "; ".join(errors) or None
    return out
