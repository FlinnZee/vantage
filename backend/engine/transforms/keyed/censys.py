"""Censys's host record for an IP address: services, software, certificates and known
vulnerabilities from its scans of the internet.

Takes a Censys Platform personal access token (sent as a Bearer token). A legacy Censys
Search API ID and secret also work, saved as one value: ID:SECRET, where the ID is the UUID
Censys gives. Anything else goes to the Platform API as a token, colon or not.
"""
from __future__ import annotations

import base64
import re
from typing import Any

from ...registry import Ctx, Result, SourceError, register
from ...types import Entity, GeoPoint, TimePoint
from .._util import dig, finding, iso_time, text_of
from ..ip import require_public
from ._common import (
    Lookup,
    Quota,
    Service,
    Vuln,
    asn_entity,
    certificate_entity,
    cvss_severity,
    domain_entity,
    is_cve,
    number,
    serial_value,
    service_value,
    sha256_hex,
    strings,
    vuln_findings,
    whole,
)


SVC = Service("censys", "Censys", per=1, window=2.5, rate="one lookup every few seconds")
SOURCE = "Censys"
PLATFORM = "https://api.platform.censys.io/v3/global/asset/host/{ip}"
PLATFORM_ACCEPT = "application/vnd.censys.api.v3.host.v1+json, application/json"
LEGACY = "https://search.censys.io/api/v2/hosts/{ip}"
BUDGET = 4.0
PER_RUN = 3  # free Censys accounts get a small monthly allowance
MAX_SERVICES = 30
MAX_NAMES = 10
MAX_BANNER = 280


# a legacy Search API ID (a UUID) and its secret, saved as one value
_LEGACY_KEY = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:[A-Za-z0-9_-]{16,128}")


def auth(key: str) -> tuple[str, dict[str, str], str, str]:
    """(api url template, headers, accept, web page template) for a Platform token or a legacy ID:SECRET."""
    if _LEGACY_KEY.fullmatch(key.strip()):
        key = key.strip()
        token = base64.b64encode(key.encode("ascii")).decode("ascii")
        return LEGACY, {"Authorization": f"Basic {token}"}, "application/json", "https://search.censys.io/hosts/{ip}"
    return PLATFORM, {"Authorization": f"Bearer {key}"}, PLATFORM_ACCEPT, "https://platform.censys.io/hosts/{ip}"


def _first(value: Any) -> Any:
    """Censys writes some certificate fields as lists ("common_name": ["example.com"])."""
    if isinstance(value, list):
        return value[0] if value else None
    return value


def cert_entity(raw: Any) -> Entity | None:
    """A certificate from a service's cert block, when its serial is known."""
    if not isinstance(raw, dict):
        return None
    parsed = raw.get("parsed") if isinstance(raw.get("parsed"), dict) else raw
    serial = serial_value(parsed.get("serial_number_hex")) or serial_value(parsed.get("serial_number"), decimal=True)
    if serial is None:
        return None
    names = strings(raw.get("names") or parsed.get("names"), 60, 253)
    common_name = text_of(_first(dig(parsed, "subject.common_name")), 200) or (names[0] if names else None)
    issuer = text_of(_first(dig(parsed, "issuer.organization")) or _first(dig(parsed, "issuer.common_name")), 120)
    return certificate_entity(
        serial=serial,
        common_name=common_name,
        issuer=issuer,
        names=names,
        valid_from=iso_time(dig(parsed, "validity_period.not_before") or dig(parsed, "validity.start")),
        valid_until=iso_time(dig(parsed, "validity_period.not_after") or dig(parsed, "validity.end")),
        fingerprint=sha256_hex(raw.get("fingerprint_sha256")),
        log="Censys",
        method="certificate seen by Censys's scan",
    )


def vulns_of(raw: Any) -> list[Vuln]:
    out = []
    for item in raw if isinstance(raw, list) else []:
        if isinstance(item, dict):
            cve = text_of(item.get("id"), 30)
            score = number(item.get("cvss")) or number(dig(item, "metrics.cvss_v31.score")) or number(dig(item, "metrics.cvss_v30.score"))
            if cve and is_cve(cve):
                out.append(Vuln(cve.upper(), score, False))
        elif isinstance(item, str) and is_cve(item):
            out.append(Vuln(item.upper()))
    return out


def software_of(raw: Any) -> list[str]:
    out = []
    for item in raw if isinstance(raw, list) else []:
        if isinstance(item, dict):
            text = " ".join(p for p in (text_of(item.get("product"), 60), text_of(item.get("version"), 30)) if p)
            if text and text not in out:
                out.append(text)
    return out


def service_entity(ip: str, row: dict[str, Any], page: str) -> tuple[Entity, Entity | None, list[Vuln]] | None:
    port = whole(row.get("port"))
    if port is None or not 0 < port < 65536:
        return None
    transport = (text_of(row.get("transport_protocol"), 8) or "tcp").lower()
    protocol = text_of(row.get("protocol") or row.get("extended_service_name") or row.get("service_name"), 40)
    software = software_of(row.get("software"))
    vulns = vulns_of(row.get("vulns"))
    cert = cert_entity(row.get("cert"))
    legacy_cert = text_of(row.get("certificate"), 64)
    seen = iso_time(row.get("scan_time") or row.get("observed_at"))
    raw_banner = row.get("banner")
    shown_banner = None
    if isinstance(raw_banner, str):
        lines = [line.strip() for line in raw_banner.splitlines()[:20] if line.strip()]
        shown_banner = text_of(" | ".join(lines[:6]), MAX_BANNER)
    label = f"{port}/{transport} {software[0] if software else (protocol or '')}".strip()
    entity = Entity(
        type="service",
        value=service_value(ip, port, transport),
        label=label,
        props={
            "port": str(port),
            "transport": transport,
            "protocol": protocol.lower() if protocol and protocol.isupper() else protocol,
            "software": ", ".join(software[:4]),
            "banner": shown_banner,
            "certificate_sha256": None if cert else (legacy_cert.lower() if legacy_cert and len(legacy_cert) == 64 else None),
            "cves": str(len(vulns)) if vulns else None,
        },
        findings=vuln_findings(vulns, SOURCE),
        times=[TimePoint("Seen by Censys", seen)] if seen else [],
        confidence="confirmed",
        method="Censys scan",
        url=page,
    )
    return entity, cert, vulns


def host_of(data: Any) -> dict[str, Any] | None:
    """The host record from a Platform answer ({"result": {"resource": ...}}) or a legacy one ({"result": ...})."""
    host = dig(data, "result.resource")
    if not isinstance(host, dict):
        host = dig(data, "result")
    return host if isinstance(host, dict) else None


def host_result(entity: Entity, ip: str, host: dict[str, Any], page: str) -> Result:
    out = Result()
    services: dict[str, tuple[Entity, Entity | None, list[Vuln]]] = {}
    for row in host.get("services") or []:
        made = service_entity(ip, row, page) if isinstance(row, dict) else None
        if made and made[0].value not in services:
            services[made[0].value] = made
    ports = sorted(int(e.props["port"]) for e, _, _ in services.values())

    vulns: dict[str, Vuln] = {}
    for _, _, found in services.values():
        for v in found:
            if v.id not in vulns or (v.cvss or 0) > (vulns[v.id].cvss or 0):
                vulns[v.id] = v
    findings = []
    if ports:
        findings.append(finding("Open ports", ", ".join(map(str, ports[:30])), "medium", SOURCE))
    if vulns:
        worst = max((v.cvss for v in vulns.values() if v.cvss is not None), default=None)
        top = f", highest CVSS {worst:g}" if worst is not None else ""
        findings.append(
            finding("Known vulnerabilities", f"{len(vulns)} CVE{'s' if len(vulns) != 1 else ''} listed for this address{top}", cvss_severity(worst), SOURCE)
        )
    labels = []
    for item in host.get("labels") or []:
        text = text_of(item.get("value") if isinstance(item, dict) else item, 40)
        if text and text not in labels:
            labels.append(text)

    loc = host.get("location") if isinstance(host.get("location"), dict) else {}
    city, country = text_of(loc.get("city"), 80), text_of(loc.get("country"), 80)
    lat, lon = number(dig(loc, "coordinates.latitude")), number(dig(loc, "coordinates.longitude"))
    place = ", ".join(p for p in (city, country) if p)
    geo = None
    if lat is not None and lon is not None and place and -90 <= lat <= 90 and -180 <= lon <= 180:
        geo = GeoPoint(lat=lat, lon=lon, label=place, precision="city" if city else "country")
    os_info = host.get("operating_system") if isinstance(host.get("operating_system"), dict) else {}
    os_name = " ".join(p for p in (text_of(os_info.get("vendor"), 40), text_of(os_info.get("product"), 60)) if p)
    asys = host.get("autonomous_system") if isinstance(host.get("autonomous_system"), dict) else {}
    updated = iso_time(host.get("last_updated_at"))
    out.annotate(
        entity,
        findings=findings,
        props={
            "os": os_name or None,
            "country": country,
            "city": city,
            "bgp_prefix": text_of(asys.get("bgp_prefix"), 50),
            "censys_labels": ", ".join(labels[:10]),
        },
        times=[TimePoint("Last scanned by Censys", updated)] if updated else [],
        geo=geo,
        url=page,
    )
    for svc_entity, cert, _ in list(services.values())[:MAX_SERVICES]:
        out.link(entity, svc_entity, "open port")
        if cert is not None:
            out.link(svc_entity, cert, "certificate")

    asn = asn_entity(
        asys.get("asn"),
        holder=text_of(asys.get("description") or asys.get("name"), 120),
        method="Censys host record",
        country=text_of(asys.get("country_code"), 4),
    )
    if asn is not None:
        out.link(entity, asn, "announced by")

    names = strings(dig(host, "dns.reverse_dns.names"), 20, 253)
    names += [n for n in strings(dig(host, "dns.names"), 40, 253) if n not in names]
    linked = 0
    for name in names:
        found = domain_entity(name, method="host name Censys saw for the address", confidence="likely")
        if found is not None and linked < MAX_NAMES:
            out.link(entity, found, "hostname")
            linked += 1
    if len(services) > MAX_SERVICES:
        out.note = f"Showing {MAX_SERVICES} of {len(services)} services Censys lists for this address"
    return out


@register(
    "censys_host",
    "Censys host",
    {"ip"},
    "Services, software, certificates and known vulnerabilities on the address, from Censys's scans",
    budget=BUDGET,
    needs_key="censys",
)
async def censys_host(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    assert ctx.key is not None
    url, headers, accept, web = auth(ctx.key)
    lookup = Lookup(ctx, SVC, BUDGET, quota=Quota("censys_host", PER_RUN, "address", "addresses"))
    res = await lookup.get(url.format(ip=ip), headers=headers, accept=accept)
    if res.status == 402:
        lookup.limited(message="Censys says this account has no lookups left this month", seconds=3600.0)
    if res.status == 403:
        raise SourceError(
            "Censys refused the lookup. The token may be wrong, may lack API access, or the account may be out "
            "of credits. Check it in Settings > API keys."
        )
    if res.status in (400, 422):
        return Result()
    data = lookup.json(res)
    host = host_of(data)
    if host is None:
        return Result()
    return host_result(entity, ip, host, web.format(ip=ip))
