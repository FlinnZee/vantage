"""RDAP: who registered a domain (and through which registrar), or who an IP range is allocated to.

rdap.org redirects each query to the registry that holds the record.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from ..hosts import is_domain, is_registrable, public_ip
from ..registry import Ctx, Result, SourceError, SourceSkipped, register
from ..types import Entity, Finding, TimePoint
from ._util import fetch_json, finding, iso_time, text_of

SOURCE = "RDAP"
_REDACTED = re.compile(
    r"redact|privacy|private|withheld|protected|not disclosed|gdpr|whoisguard|by proxy|domains by proxy|data protected",
    re.IGNORECASE,
)


@dataclass
class Contact:
    roles: list[str]
    name: str | None = None
    org: str | None = None
    kind: str | None = None
    email: str | None = None
    country: str | None = None
    handle: str | None = None
    iana_id: str | None = None

    @property
    def display(self) -> str | None:
        return self.org or self.name

    @property
    def redacted(self) -> bool:
        text = " ".join(t for t in (self.name, self.org) if t)
        return not text or bool(_REDACTED.search(text))


def parse_vcard(vcard: Any) -> dict[str, str]:
    """fn, org, kind, email and country from a jCard array; anything malformed is skipped."""
    out: dict[str, str] = {}
    if not (isinstance(vcard, list) and len(vcard) > 1 and isinstance(vcard[1], list)):
        return out
    for item in vcard[1]:
        if not (isinstance(item, list) and len(item) >= 4 and isinstance(item[0], str)):
            continue
        key, params, value = item[0].lower(), item[1], item[3]
        if key in ("fn", "kind", "email") and isinstance(value, str):
            out.setdefault(key, value.strip())
        elif key == "org":
            text = value if isinstance(value, str) else (value[0] if isinstance(value, list) and value else None)
            if isinstance(text, str):
                out.setdefault("org", text.strip())
        elif key == "adr":
            label = params.get("label") if isinstance(params, dict) else None
            country = value[6] if isinstance(value, list) and len(value) > 6 and isinstance(value[6], str) else None
            if country and country.strip():
                out.setdefault("country", country.strip())
            elif isinstance(label, str) and label.strip():
                out.setdefault("country", label.strip().splitlines()[-1])
    return out


def parse_contact(raw: dict[str, Any]) -> Contact:
    card = parse_vcard(raw.get("vcardArray"))
    iana = None
    for pid in raw.get("publicIds") or []:
        if isinstance(pid, dict) and "iana" in str(pid.get("type", "")).lower():
            iana = text_of(pid.get("identifier"), 20)
    contact = Contact(
        roles=[str(r).lower() for r in raw.get("roles") or [] if isinstance(r, str)],
        name=text_of(card.get("fn"), 120),
        org=text_of(card.get("org"), 120),
        kind=text_of(card.get("kind"), 20),
        email=text_of(card.get("email"), 254),
        country=text_of(card.get("country"), 80),
        handle=text_of(raw.get("handle"), 80),
        iana_id=iana,
    )
    if not contact.email:
        # registries put the abuse mailbox on a contact nested under the registrar or owner
        for nested in raw.get("entities") or []:
            if isinstance(nested, dict) and "abuse" in [str(r).lower() for r in nested.get("roles") or []]:
                contact.email = text_of(parse_vcard(nested.get("vcardArray")).get("email"), 254)
                break
    return contact


def contacts(data: dict[str, Any]) -> list[Contact]:
    return [parse_contact(e) for e in data.get("entities") or [] if isinstance(e, dict)]


def events(data: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for ev in data.get("events") or []:
        if isinstance(ev, dict):
            action, at = str(ev.get("eventAction") or "").lower(), iso_time(ev.get("eventDate"))
            if action and at:
                out.setdefault(action, at)
    return out


def _days_from_now(at: str, now: float) -> float:
    return (datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp() - now) / 86400


def domain_findings(domain: str, ev: dict[str, str], now: float) -> list[Finding]:
    out = []
    registered, expires = ev.get("registration"), ev.get("expiration")
    if registered and len(registered) > 10 and _days_from_now(registered, now) > -30:
        out.append(finding("Newly registered domain", f"{domain} was registered less than 30 days ago", "medium", SOURCE))
    if expires and len(expires) > 10:
        days = _days_from_now(expires, now)
        if days < 0:
            out.append(finding("Registration expired", f"{domain}'s registration has expired", "medium", SOURCE))
        elif days < 30:
            out.append(finding("Domain expires soon", f"{domain} expires in {int(days)} days", "low", SOURCE))
    return out


def domain_result(entity: Entity, domain: str, data: dict[str, Any], now: float | None = None) -> Result:
    now = time.time() if now is None else now
    out = Result()
    ev = events(data)
    people = contacts(data)
    registrar = next((c for c in people if "registrar" in c.roles), None)
    registrant = next((c for c in people if "registrant" in c.roles), None)

    times = []
    for action, label in (("registration", "Domain registered"), ("expiration", "Domain expires"), ("last changed", "Registration updated")):
        if action in ev:
            times.append(TimePoint(label, ev[action]))
    nameservers = [
        str(ns.get("ldhName")).lower()
        for ns in data.get("nameservers") or []
        if isinstance(ns, dict) and isinstance(ns.get("ldhName"), str)
    ]
    findings = domain_findings(domain, ev, now)
    if registrant is None or registrant.redacted:
        findings.append(finding("Registrant hidden", "the owner's details are redacted or behind a privacy service", "info", SOURCE))
    out.annotate(
        entity,
        times=times,
        findings=findings,
        props={
            "registrar": registrar.display if registrar else None,
            "status": ", ".join(str(s) for s in (data.get("status") or [])[:5]),
            "rdap_name_servers": ", ".join(nameservers[:6]),
        },
    )

    if registrar and registrar.display:
        out.link(
            entity,
            Entity(
                type="org",
                value=registrar.display,
                label=registrar.display,
                props={"role": "registrar", "iana_id": registrar.iana_id, "abuse_email": registrar.email},
                confidence="confirmed",
                method="RDAP registrar record",
            ),
            "registrar",
        )
    if registrant and not registrant.redacted and registrant.display:
        is_org = bool(registrant.org) or (registrant.kind or "").lower() == "org"
        out.link(
            entity,
            Entity(
                type="org" if is_org else "person",
                value=registrant.display,
                label=registrant.display,
                props={"role": "registrant", "country": registrant.country, "email": registrant.email},
                confidence="confirmed",
                method="RDAP registrant record",
            ),
            "registrant",
        )
    return out


def ip_result(entity: Entity, data: dict[str, Any]) -> Result:
    out = Result()
    ev = events(data)
    people = contacts(data)
    owner = next((c for c in people if "registrant" in c.roles), None) or next(
        (c for c in people if "administrative" in c.roles), None
    )
    abuse = next((c.email for c in people if "abuse" in c.roles and c.email), None) or (owner.email if owner else None)
    net_name = text_of(data.get("name"), 120)
    start, end = text_of(data.get("startAddress"), 45), text_of(data.get("endAddress"), 45)
    span = f"{start} - {end}" if start and end else None
    times = [TimePoint(label, ev[action]) for action, label in (("registration", "Network allocated"), ("last changed", "Allocation updated")) if action in ev]
    out.annotate(entity, props={"network": net_name, "range": span, "network_country": text_of(data.get("country"), 4)})
    name = (owner.display if owner else None) or net_name
    if name:
        out.link(
            entity,
            Entity(
                type="org",
                value=name,
                label=name,
                props={
                    "network": net_name,
                    "handle": text_of(data.get("handle"), 80),
                    "range": span,
                    "country": text_of(data.get("country"), 4),
                    "abuse_email": abuse,
                },
                confidence="confirmed",
                method="RDAP allocation record",
                times=times,
            ),
            "allocated to",
        )
    return out


def _applies(entity: Entity) -> bool:
    if entity.type == "ip":
        return True
    return is_domain(entity.value.strip()) and is_registrable(entity.value.strip())


@register(
    "rdap",
    "RDAP registry",
    {"domain", "ip"},
    "Registry record: registrar, registrant (when public) and key dates; or who an IP range is allocated to",
    when=_applies,
)
async def rdap(entity: Entity, ctx: Ctx) -> Result:
    if entity.type == "ip":
        ip = public_ip(entity.value)
        if ip is None:
            raise SourceSkipped("Private or reserved address; there is nothing public to look up")
        data = await fetch_json(ctx, f"https://rdap.org/ip/{ip}", SOURCE, headers={"Accept": "application/rdap+json"})
        return ip_result(entity, data) if isinstance(data, dict) else Result()
    domain = entity.value.strip().lower().rstrip(".")
    if not is_domain(domain):
        raise SourceError("That is not a valid domain name.")
    data = await fetch_json(ctx, f"https://rdap.org/domain/{domain}", SOURCE, headers={"Accept": "application/rdap+json"})
    if not isinstance(data, dict):
        return Result()
    return domain_result(entity, domain, data)
