"""IP address sources: geolocation and network owner, Shodan InternetDB, reverse DNS, Tor exit list."""
from __future__ import annotations

import ipaddress
import time
from dataclasses import dataclass
from typing import Any

from .. import geo_offline
from ..hosts import is_domain, public_ip
from ..net import Fetched, FetchError
from ..registry import Ctx, Result, SourceError, SourceLimited, SourceSkipped, register
from ..types import Entity, GeoPoint, asn_value
from ._util import check_status, finding, read_json, text_of

# ---------------------------------------------------------------- shared


def require_public(entity: Entity) -> str:
    ip = public_ip(entity.value)
    if ip is None:
        try:
            ipaddress.ip_address(entity.value.strip())
        except ValueError:
            raise SourceError("That is not an IP address.") from None
        raise SourceSkipped("Private or reserved address; there is nothing public to look up")
    return str(ip)


# ---------------------------------------------------------------- geolocation
@dataclass
class IpGeo:
    lat: float | None
    lon: float | None
    city: str | None
    region: str | None
    country: str | None
    country_code: str | None
    asn: str | None
    org: str | None
    isp: str | None
    source: str


def _coord(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def parse_ipwhois(data: Any) -> IpGeo | None:
    if not isinstance(data, dict) or data.get("success") is not True:
        return None
    conn = data.get("connection") or {}
    asn = conn.get("asn")
    return IpGeo(
        lat=_coord(data.get("latitude")),
        lon=_coord(data.get("longitude")),
        city=text_of(data.get("city"), 80),
        region=text_of(data.get("region"), 80),
        country=text_of(data.get("country"), 80),
        country_code=text_of(data.get("country_code"), 4),
        asn=f"AS{asn}" if isinstance(asn, int) and not isinstance(asn, bool) else None,
        org=text_of(conn.get("org"), 120),
        isp=text_of(conn.get("isp"), 120),
        source="ipwho.is",
    )


def parse_ipapi(data: Any) -> IpGeo | None:
    if not isinstance(data, dict) or data.get("error"):
        return None
    asn = text_of(data.get("asn"), 12)
    return IpGeo(
        lat=_coord(data.get("latitude")),
        lon=_coord(data.get("longitude")),
        city=text_of(data.get("city"), 80),
        region=text_of(data.get("region"), 80),
        country=text_of(data.get("country_name"), 80),
        country_code=text_of(data.get("country_code"), 4),
        asn=asn if asn and asn.upper().startswith("AS") else None,
        org=text_of(data.get("org"), 120),
        isp=None,
        source="ipapi.co",
    )


def _reserved(data: Any) -> bool:
    message = str(data.get("message") or data.get("reason") or "").lower() if isinstance(data, dict) else ""
    return "reserved" in message or "private" in message or "bogon" in message


class _Unavailable(Exception):
    def __init__(self, message: str, limited: bool = False):
        super().__init__(message)
        self.limited = limited


async def _lookup(ctx: Ctx, url: str, parse, name: str) -> IpGeo | None:
    try:
        res = await ctx.net.get(url, headers={"Accept": "application/json"})
    except FetchError as exc:
        raise _Unavailable(f"{name}: {exc}") from None
    if res.status == 429:
        raise _Unavailable(f"{name} is rate limiting this machine", limited=True)
    if not res.ok:
        raise _Unavailable(f"{name} answered HTTP {res.status}")
    data = read_json(res, name)
    if _reserved(data):
        return None
    geo = parse(data)
    if geo is None:
        message = text_of(data.get("message") or data.get("reason"), 120) if isinstance(data, dict) else None
        limited = bool(message and "limit" in message.lower())
        raise _Unavailable(f"{name}: {message or 'no usable answer'}", limited=limited)
    return geo


# Words in an AS or ISP name that give away a hosting or cloud network.
_HOSTING_HINTS = (
    "amazon", "aws", "google cloud", "microsoft", "azure", "digitalocean", "digital ocean", "linode", "akamai",
    "ovh", "hetzner", "vultr", "choopa", "contabo", "scaleway", "online s.a.s", "oracle", "alibaba", "tencent",
    "cloudflare", "fastly", "leaseweb", "m247", "datacamp", "hostinger", "godaddy", "ionos", "1&1", "hostwinds",
    "colocrossing", "psychz", "quadranet", "servers.com", "zenlayer", "g-core", "gcore", "rackspace",
    "softlayer", "ibm cloud", "kamatera", "upcloud", "netcup", "buyvm", "frantech", "ponynet", "liquid web",
    "dreamhost", "bluehost", "namecheap", "hosting", "datacenter", "data center", "dedicated", "vps",
    "colocation", "server", "cloud",
)


def hosting_hint(*names: str | None) -> str | None:
    """The network name when it reads like a hosting or cloud provider rather than a consumer ISP."""
    for name in names:
        if not name:
            continue
        lowered = name.lower()
        if any(hint in lowered for hint in _HOSTING_HINTS):
            return name
    return None


def geo_result(entity: Entity, geo: IpGeo) -> Result:
    out = Result()
    place = ", ".join(p for p in (geo.city, geo.region, geo.country) if p)
    point = None
    if geo.lat is not None and geo.lon is not None and place:
        precision = "city" if geo.city else "region" if geo.region else "country"
        point = GeoPoint(lat=geo.lat, lon=geo.lon, label=place, precision=precision)
        out.link(
            entity,
            Entity(
                type="location",
                value=place,
                label=place,
                props={"country_code": geo.country_code},
                confidence="likely",
                method=f"IP geolocation database ({geo.source})",
                geo=point,
            ),
            "geolocated",
        )
    owner = geo.org or geo.isp
    if owner:
        out.link(
            entity,
            Entity(
                type="org",
                value=owner,
                label=owner,
                props={"asn": geo.asn, "isp": geo.isp if geo.isp != owner else None},
                confidence="confirmed",
                method=f"network owner ({geo.source})",
            ),
            "network",
        )
    asn = asn_value(geo.asn) if geo.asn else None
    if asn:
        # Only the number: the owner a geolocation service names is whoever holds this address
        # block, not always the network's holder, and the board keeps the first label and
        # props it gets, which would stop RIPEstat's answer from correcting it.
        out.link(
            entity,
            Entity(
                type="asn",
                value=asn,
                label=asn,
                confidence="likely",
                method=f"network that announces the address ({geo.source})",
                url=f"https://stat.ripe.net/{asn}",
            ),
            "announced by",
        )
    findings = []
    hosting = hosting_hint(geo.org, geo.isp)
    if hosting:
        findings.append(
            finding(
                "Hosting or datacenter network",
                f"{hosting} is a hosting or cloud provider, so this is likely a server or VPN rather than a home connection",
                "medium",
                "IP geolocation",
            )
        )
    out.annotate(entity, geo=point, findings=findings, props={"asn": geo.asn, "country": geo.country})
    return out


@register(
    "ip_geo",
    "IP geolocation",
    {"ip"},
    "Approximate location and network owner (ASN) of the address, from the offline IP database first",
)
async def ip_geo(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    # the offline database (DB-IP Lite) answers first, so the address only leaves this
    # machine when the database does not know it
    known = await geo_offline.find(ip)
    if known is not None:
        return geo_offline.offline_result(entity, known, hosting=hosting_hint)
    failures: list[_Unavailable] = []
    for url, parse, name in (
        (f"https://ipwho.is/{ip}", parse_ipwhois, "ipwho.is"),
        (f"https://ipapi.co/{ip}/json/", parse_ipapi, "ipapi.co"),
    ):
        try:
            geo = await _lookup(ctx, url, parse, name)
        except _Unavailable as exc:
            failures.append(exc)
            continue
        return geo_result(entity, geo) if geo else Result()
    message = "; ".join(str(f) for f in failures)
    if failures and all(f.limited for f in failures):
        raise SourceLimited(message)
    raise SourceError(message)


# ---------------------------------------------------------------- shodan internetdb
_TAG_FINDINGS = {
    "tor": ("Tor node", "Shodan tags this address as part of the Tor network", "high"),
    "vpn": ("VPN endpoint", "Shodan tags this address as a VPN server", "medium"),
    "proxy": ("Proxy", "Shodan tags this address as a proxy", "medium"),
    "honeypot": ("Likely honeypot", "Shodan tags this address as a honeypot", "high"),
}
MAX_CVES = 15


def internetdb_result(entity: Entity, ip: str, data: dict[str, Any]) -> Result:
    ports = sorted({p for p in data.get("ports") or [] if isinstance(p, int) and not isinstance(p, bool)})
    vulns = sorted({str(v) for v in data.get("vulns") or [] if isinstance(v, str)})
    tags = [str(t).lower() for t in data.get("tags") or [] if isinstance(t, str)]
    cpes = [str(c) for c in data.get("cpes") or [] if isinstance(c, str)]
    hostnames = [str(h).lower() for h in data.get("hostnames") or [] if isinstance(h, str)]
    out = Result()

    if ports or vulns:
        findings = []
        if ports:
            findings.append(finding("Open ports", ", ".join(map(str, ports[:30])), "medium", "Shodan"))
        for cve in vulns[:MAX_CVES]:
            findings.append(finding("Possible vulnerability (version based)", cve, "high", "Shodan"))
        if len(vulns) > MAX_CVES:
            findings.append(
                finding("More possible vulnerabilities", f"{len(vulns) - MAX_CVES} more CVEs listed by Shodan", "high", "Shodan")
            )
        label = f"{len(ports)} open port{'s' if len(ports) != 1 else ''}" if ports else "Exposed services"
        out.link(
            entity,
            Entity(
                type="service",
                value=f"{ip} services",
                label=label,
                props={
                    "ports": ", ".join(map(str, ports[:30])),
                    "software": ", ".join(cpes[:8]),
                    "tags": ", ".join(t for t in tags if t not in _TAG_FINDINGS),
                    "cves": str(len(vulns)) if vulns else None,
                },
                findings=findings,
                confidence="confirmed",
                method="InternetDB scan data",
                url=f"https://www.shodan.io/host/{ip}",
            ),
            "exposure",
        )

    tag_findings = [
        finding(label, value, severity, "Shodan")
        for label, value, severity in (_TAG_FINDINGS[t] for t in tags if t in _TAG_FINDINGS)
    ]
    if tag_findings:
        out.annotate(entity, findings=tag_findings)

    for host in hostnames[:6]:
        if is_domain(host):
            out.link(
                entity,
                Entity(type="domain", value=host, label=host, confidence="confirmed", method="hostname seen by Shodan"),
                "hostname",
            )
    return out


@register(
    "internetdb",
    "Shodan InternetDB",
    {"ip"},
    "Open ports, software, hostnames and version-based CVEs from Shodan's free scan data",
)
async def internetdb(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    res = await ctx.net.get(f"https://internetdb.shodan.io/{ip}", headers={"Accept": "application/json"})
    if res.status == 404:
        return Result()
    check_status(res, "Shodan InternetDB")
    data = read_json(res, "Shodan InternetDB")
    if not isinstance(data, dict):
        return Result()
    return internetdb_result(entity, ip, data)


# ---------------------------------------------------------------- reverse dns
@register("rdns", "Reverse DNS", {"ip"}, "Host names the address points back to (PTR records)")
async def reverse_dns(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    names = await ctx.dns.ptr(ip)
    out = Result()
    for name in names[:4]:
        host = name.lower().rstrip(".")
        if is_domain(host):
            out.link(
                entity,
                Entity(type="domain", value=host, label=host, confidence="confirmed", method="PTR record"),
                "reverse DNS",
            )
    return out


# ---------------------------------------------------------------- tor exit list
TOR_EXIT_LIST = "https://check.torproject.org/torbulkexitlist"
TOR_TTL = 3600.0


class ExitListCache:
    """The Tor exit list changes slowly; fetch it at most once an hour for all runs."""

    def __init__(self) -> None:
        self.addresses: frozenset[str] = frozenset()
        self.fetched_at: float | None = None

    def fresh(self) -> bool:
        return self.fetched_at is not None and time.monotonic() - self.fetched_at < TOR_TTL

    def store(self, text: str) -> None:
        """Keep the addresses in text. An answer with none in it is not cached, so the next run asks again."""
        addresses = set()
        for line in text.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                addresses.add(str(ipaddress.ip_address(line)))
            except ValueError:
                continue
        if not addresses:
            return
        self.addresses = frozenset(addresses)
        self.fetched_at = time.monotonic()

    def clear(self) -> None:
        self.addresses = frozenset()
        self.fetched_at = None


TOR_CACHE = ExitListCache()


async def _exit_list(ctx: Ctx) -> frozenset[str]:
    if TOR_CACHE.fresh():
        return TOR_CACHE.addresses
    res: Fetched = await ctx.net.get(TOR_EXIT_LIST, headers={"Accept": "text/plain"})
    check_status(res, "Tor Project")
    if res.truncated:
        raise SourceError("The Tor exit list was larger than expected; not trusting a partial copy")
    TOR_CACHE.store(res.text())
    if not TOR_CACHE.fresh():
        raise SourceError("The Tor exit list came back empty")
    return TOR_CACHE.addresses


@register("tor_exit", "Tor exit list", {"ip"}, "Whether the address is a current Tor exit node (Tor Project list)")
async def tor_exit(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    exits = await _exit_list(ctx)
    if ip not in exits:
        return Result()
    out = Result()
    out.annotate(
        entity,
        findings=[finding("Tor exit node", "listed in the Tor Project's current exit list", "high", "Tor Project")],
        props={"tor_exit": "yes"},
    )
    return out
