"""Shodan's full host record for an IP address: every open port with its banner, software,
certificate and known vulnerabilities. Needs a Shodan API key (sent as Shodan asks, in the
query string; the engine masks it out of anything a source returns)."""
from __future__ import annotations

from typing import Any

from ...registry import Ctx, Result, SourceError, register
from ...types import Entity, GeoPoint, TimePoint
from .._util import finding, iso_time, text_of
from ..ip import require_public
from ._common import (
    Lookup,
    Service,
    Vuln,
    asn_entity,
    certificate_entity,
    cvss_severity,
    domain_entity,
    is_cve,
    number,
    obj,
    serial_value,
    service_value,
    sha256_hex,
    strings,
    vuln_findings,
    whole,
)


SVC = Service("shodan", "Shodan", per=1, window=1.0, rate="one lookup a second")
SOURCE = "Shodan"
API = "https://api.shodan.io/shodan/host/{ip}"
BUDGET = 4.0
MAX_SERVICES = 30
MAX_HOSTNAMES = 10
MAX_BANNER = 280

# Shodan's host tags worth a finding: (label, value, severity). Other tags go into props.
TAGS = {
    "c2": ("Command and control server", "Shodan tags this address as malware command and control", "critical"),
    "malware": ("Malware host", "Shodan tags this address as serving malware", "high"),
    "compromised": ("Compromised host", "Shodan tags this address as compromised", "high"),
    "honeypot": ("Likely honeypot", "Shodan tags this address as a honeypot", "high"),
    "tor": ("Tor node", "Shodan tags this address as part of the Tor network", "high"),
    "vpn": ("VPN endpoint", "Shodan tags this address as a VPN server", "medium"),
    "proxy": ("Proxy", "Shodan tags this address as a proxy", "medium"),
    "scanner": ("Internet scanner", "Shodan tags this address as scanning the internet", "medium"),
    "ics": ("Industrial control system", "Shodan tags this address as an industrial control system", "high"),
    "eol-os": ("End-of-life operating system", "the operating system no longer gets security updates", "medium"),
    "eol-product": ("End-of-life software", "software on this address no longer gets security updates", "medium"),
    "self-signed": ("Self-signed certificate", "a service presents a certificate no authority vouches for", "low"),
    "database": ("Database exposed", "Shodan found a database answering on this address", "medium"),
}


def shodan_time(value: Any) -> str | None:
    """Shodan writes certificate dates as 20240101000000Z and scan times as ISO without a zone."""
    text = text_of(value, 40)
    if text and text.endswith("Z") and text[:-1].isascii() and text[:-1].isdigit():
        text = text[:-1]
    return iso_time(text)


def banner(value: Any) -> str | None:
    """The first lines of a raw banner, on one line, cut short: enough to recognise the service."""
    if not isinstance(value, str):
        return None
    lines = [line.strip() for line in value.replace("\r", "").split("\n") if line.strip()]
    return text_of(" | ".join(lines[:6]), MAX_BANNER)


def vulns_of(raw: Any) -> list[Vuln]:
    """Vulnerabilities from a service's {"CVE-...": {"cvss": 7.5, "verified": false}} or a plain list."""
    out: list[Vuln] = []
    if isinstance(raw, dict):
        for cve, info in raw.items():
            if isinstance(cve, str) and is_cve(cve):
                info = info if isinstance(info, dict) else {}
                out.append(Vuln(cve.upper(), number(info.get("cvss")), info.get("verified") is True))
    elif isinstance(raw, list):
        out.extend(Vuln(c.upper()) for c in strings(raw, 200, 30) if is_cve(c))
    return out


def certificate_of(service: dict[str, Any]) -> Entity | None:
    cert = obj(service.get("ssl")).get("cert")
    if not isinstance(cert, dict):
        return None
    serial = serial_value(cert.get("serial"))
    if serial is None:
        return None
    subject, issuer, fingerprint = obj(cert.get("subject")), obj(cert.get("issuer")), obj(cert.get("fingerprint"))
    common_name = text_of(subject.get("CN"), 200)
    return certificate_entity(
        serial=serial,
        common_name=common_name,
        issuer=text_of(issuer.get("O") or issuer.get("CN"), 120),
        names=[common_name] if common_name else [],
        valid_from=shodan_time(cert.get("issued")),
        valid_until=shodan_time(cert.get("expires")),
        fingerprint=sha256_hex(fingerprint.get("sha256")),
        log="Shodan",
        method="certificate seen by Shodan's scan",
    )


def service_entity(ip: str, row: dict[str, Any]) -> tuple[Entity, list[Vuln]] | None:
    port = whole(row.get("port"))
    if port is None or not 0 < port < 65536:
        return None
    transport = (text_of(row.get("transport"), 8) or "tcp").lower()
    module = obj(row.get("_shodan")).get("module")
    product = text_of(row.get("product"), 80)
    version = text_of(row.get("version"), 40)
    http = obj(row.get("http"))
    tls_subject = text_of(obj(obj(obj(row.get("ssl")).get("cert")).get("subject")).get("CN"), 200)
    cpes = strings(row.get("cpe23") or row.get("cpe"), 3, 120)
    vulns = vulns_of(row.get("vulns"))
    software = " ".join(p for p in (product, version) if p)
    label = f"{port}/{transport} {software or text_of(module, 40) or ''}".strip()
    seen = shodan_time(row.get("timestamp"))
    entity = Entity(
        type="service",
        value=service_value(ip, port, transport),
        label=label,
        props={
            "port": str(port),
            "transport": transport,
            "protocol": text_of(module, 40),
            "product": product,
            "version": version,
            "software": ", ".join(cpes),
            "banner": banner(row.get("data")),
            "http_title": text_of(http.get("title"), 160),
            "http_server": text_of(http.get("server"), 120),
            "tls_subject": tls_subject,
            "cves": str(len(vulns)) if vulns else None,
        },
        findings=vuln_findings(vulns, SOURCE),
        times=[TimePoint("Seen by Shodan", seen)] if seen else [],
        confidence="confirmed",
        method="Shodan scan",
        url=f"https://www.shodan.io/host/{ip}",
    )
    return entity, vulns


def host_result(entity: Entity, ip: str, data: dict[str, Any]) -> Result:
    out = Result()
    rows = [r for r in data.get("data") or [] if isinstance(r, dict)]
    services: dict[str, tuple[Entity, list[Vuln], dict[str, Any]]] = {}
    for row in rows:
        made = service_entity(ip, row)
        if made and made[0].value not in services:
            services[made[0].value] = (made[0], made[1], row)
    ports = sorted({p for p in (whole(x) for x in data.get("ports") or []) if p is not None})
    ports = ports or sorted(int(e.props["port"]) for e, _, _ in services.values())

    all_vulns: dict[str, Vuln] = {}
    for _, vulns, _ in services.values():
        for v in vulns:
            prev = all_vulns.get(v.id)
            if prev is None or (v.cvss or 0) > (prev.cvss or 0):
                all_vulns[v.id] = v
    for v in vulns_of(data.get("vulns")):
        all_vulns.setdefault(v.id, v)

    findings = []
    if ports:
        findings.append(finding("Open ports", ", ".join(map(str, ports[:30])), "medium", SOURCE))
    if all_vulns:
        worst = max((v.cvss for v in all_vulns.values() if v.cvss is not None), default=None)
        top = f", highest CVSS {worst:g}" if worst is not None else ""
        findings.append(
            finding(
                "Known vulnerabilities",
                f"{len(all_vulns)} CVE{'s' if len(all_vulns) != 1 else ''} listed for this address{top}",
                cvss_severity(worst),
                SOURCE,
            )
        )
    tags = [t.lower() for t in strings(data.get("tags"), 20, 40)]
    findings.extend(finding(*TAGS[t], SOURCE) for t in tags if t in TAGS)

    city, country = text_of(data.get("city"), 80), text_of(data.get("country_name"), 80)
    lat, lon = number(data.get("latitude")), number(data.get("longitude"))
    place = ", ".join(p for p in (city, country) if p)
    geo = None
    if lat is not None and lon is not None and place and -90 <= lat <= 90 and -180 <= lon <= 180:
        geo = GeoPoint(lat=lat, lon=lon, label=place, precision="city" if city else "country")
    updated = shodan_time(data.get("last_update"))
    out.annotate(
        entity,
        findings=findings,
        props={
            "organisation": text_of(data.get("org"), 120),
            "isp": text_of(data.get("isp"), 120),
            "os": text_of(data.get("os"), 80),
            "country": country,
            "city": city,
            "shodan_tags": ", ".join(t for t in tags if t not in TAGS),
        },
        times=[TimePoint("Last scanned by Shodan", updated)] if updated else [],
        geo=geo,
        url=f"https://www.shodan.io/host/{ip}",
    )

    for svc_entity, _, row in list(services.values())[:MAX_SERVICES]:
        out.link(entity, svc_entity, "open port")
        cert = certificate_of(row)
        if cert is not None:
            out.link(svc_entity, cert, "certificate")

    asn = asn_entity(
        data.get("asn"),
        holder=text_of(data.get("isp"), 120) or text_of(data.get("org"), 120),
        method="Shodan host record",
        country=text_of(data.get("country_code"), 4),
    )
    if asn is not None:
        out.link(entity, asn, "announced by")

    names = strings(data.get("hostnames"), MAX_HOSTNAMES * 2, 253)
    linked = 0
    for name in names:
        host = domain_entity(name, method="hostname seen by Shodan", confidence="likely")
        if host is not None and linked < MAX_HOSTNAMES:
            out.link(entity, host, "hostname")
            linked += 1
    if len(services) > MAX_SERVICES:
        out.note = f"Showing {MAX_SERVICES} of {len(services)} services Shodan lists for this address"
    return out


@register(
    "shodan_host",
    "Shodan host",
    {"ip"},
    "Every open port with its banner, software, certificate and known vulnerabilities, from Shodan's full host record",
    budget=BUDGET,
    needs_key="shodan",
)
async def shodan_host(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    lookup = Lookup(ctx, SVC, BUDGET)
    res = await lookup.get(API.format(ip=ip), params={"key": ctx.key})
    if res.status == 403:
        raise SourceError(
            "Shodan refused the lookup. The key may be wrong, or the account may need a membership for host "
            "lookups. Check it in Settings > API keys."
        )
    data = lookup.json(res)
    if not isinstance(data, dict):
        return Result()
    return host_result(entity, ip, data)
