"""Domain sources: DNS records, certificate transparency, HackerTarget host search, the website
itself (headers and TLS certificate) and the Wayback Machine."""
from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import socket
import ssl
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import certifi

from .. import blocking
from ..hosts import (
    host_of,
    is_domain,
    is_registrable,
    public_ip,
    registrable_domain,
    within,
)
from ..net import Fetched, FetchError, iter_json_array_prefix
from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity, Finding, TimePoint
from ._util import check_status, finding, html_title, iso_time, text_of
from .email import mail_host_entity
from .net_common import (
    certificate_entity,
    check_not_limited,
    crtsh_serial_url,
    homepage,
    issuer_from_dn,
    limited,
    pacer,
    san_name,
    serial_value,
)

MAX_SUBDOMAINS = 40
HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"
# certificates reported per domain by the certificate log sources, newest first
MAX_CERTIFICATES = 6
# names on a certificate that point outside the domain, linked as pivots per certificate
MAX_SAN_PIVOTS = 5
# names linked from the certificate the site itself serves
MAX_LIVE_SANS = 20
# A certificate naming more sites than this outside the domain is shared (a CDN's or a host's
# certificate for its customers): those sites are probably unrelated to each other, so they
# are only recorded, not linked as likely domains for the run to expand.
SHARED_CERTIFICATE = 10


def require_domain(entity: Entity) -> str:
    domain = entity.value.strip().lower().rstrip(".")
    if not is_domain(domain):
        raise SourceError("That is not a valid domain name.")
    return domain


def _valid_domain(entity: Entity) -> bool:
    return is_domain(entity.value.strip().rstrip("."))


def _apex(entity: Entity) -> bool:
    return _valid_domain(entity) and is_registrable(entity.value.strip())


def subdomain_name(raw: str, domain: str) -> str | None:
    """A host name strictly under domain (dot boundary), or None."""
    name = raw.strip().lower().rstrip(".")
    if name.startswith("*."):
        name = name[2:]
    if name == domain or not within(name, domain) or not is_domain(name):
        return None
    return name


# ---------------------------------------------------------------- dns
@register(
    "dns",
    "DNS records",
    {"domain"},
    "Addresses (A and AAAA), mail servers (MX) and name servers (NS)",
    when=_valid_domain,
)
async def domain_dns(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    kinds = ("A", "AAAA", "MX", "NS")
    answers = await asyncio.gather(*(ctx.dns.query(domain, k) for k in kinds), return_exceptions=True)
    records: dict[str, list[str]] = {}
    errors: list[str] = []
    for kind, answer in zip(kinds, answers, strict=True):
        if isinstance(answer, DnsError):
            errors.append(f"{kind}: {answer}")
        elif isinstance(answer, BaseException):
            raise answer
        else:
            records[kind] = answer
    if not records:
        raise SourceError(errors[0] if errors else "DNS lookups failed")

    out = Result()
    for kind, cap in (("A", 6), ("AAAA", 4)):
        for raw in records.get(kind, [])[:cap]:
            try:
                ip = str(ipaddress.ip_address(raw))
            except ValueError:
                continue
            out.link(entity, Entity(type="ip", value=ip, label=ip, confidence="confirmed", method=f"{kind} record"), "resolves to")
    mx = records.get("MX") or []
    if mx:
        out.link(entity, mail_host_entity(mx), "mail host")
    ns = records.get("NS") or []
    if ns:
        out.annotate(entity, props={"name_servers": ", ".join(sorted(ns)[:6])})
    apex = registrable_domain(domain)
    if apex != domain and is_domain(apex):
        out.link(entity, Entity(type="domain", value=apex, label=apex, confidence="confirmed", method="parent of the host name"), "parent domain")
    if errors:
        out.note = "; ".join(errors)
    return out


# ---------------------------------------------------------------- certificate transparency
def parse_ct_rows(res: Fetched) -> list[dict[str, Any]]:
    text = res.text()
    if res.truncated:
        rows = iter_json_array_prefix(text)
    else:
        try:
            rows = json.loads(text) if text.strip() else []
        except ValueError:
            raise SourceError("crt.sh sent an answer Vantage could not read") from None
    if not isinstance(rows, list):
        raise SourceError("crt.sh sent an answer Vantage could not read")
    return [r for r in rows if isinstance(r, dict)]


@dataclass
class CtSummary:
    names: dict[str, str | None] = field(default_factory=dict)  # name -> first not_before
    first: str | None = None
    latest: str | None = None


def summarise_ct(rows: list[dict[str, Any]], domain: str) -> CtSummary:
    out = CtSummary()
    for row in rows:
        issued = iso_time(row.get("not_before"))
        if issued:
            out.first = min(out.first, issued) if out.first else issued
            out.latest = max(out.latest, issued) if out.latest else issued
        for raw in str(row.get("name_value") or "").split("\n")[:200]:
            name = subdomain_name(raw, domain)
            if not name:
                continue
            seen = out.names.get(name)
            if name not in out.names or (issued and (seen is None or issued < seen)):
                out.names[name] = issued
    return out


@dataclass
class CtCertificate:
    entity: Entity
    outside: list[str]  # names on it that are not under the domain: pivots to related sites
    names: list[str] = field(default_factory=list)  # every name on it


def crtsh_certificates(rows: list[dict[str, Any]], domain: str, limit: int = MAX_CERTIFICATES) -> list[CtCertificate]:
    """The newest certificates in crt.sh's rows, one per serial (a precertificate and its
    certificate share one), as certificate entities."""
    first: dict[str, dict[str, Any]] = {}
    for row in rows:
        serial = serial_value(row.get("serial_number"))
        if serial and serial not in first:
            first[serial] = row
    newest = sorted(first.items(), key=lambda kv: iso_time(kv[1].get("not_before")) or "", reverse=True)[:limit]
    out = []
    for serial, row in newest:
        names: list[str] = []
        for raw in [row.get("common_name"), *str(row.get("name_value") or "").split("\n")[:200]]:
            name = san_name(raw) if isinstance(raw, str) else None
            if name and name not in names:
                names.append(name)
        crt_id = row.get("id")
        cert = certificate_entity(
            serial=serial,
            common_name=text_of(row.get("common_name"), 200),
            issuer=issuer_from_dn(row.get("issuer_name")),
            names=names,
            valid_from=iso_time(row.get("not_before")),
            valid_until=iso_time(row.get("not_after")),
            fingerprint=None,
            log="crt.sh",
            method="certificate transparency log (crt.sh)",
            url=f"https://crt.sh/?id={crt_id}" if isinstance(crt_id, int) and not isinstance(crt_id, bool) else crtsh_serial_url(serial),
        )
        out.append(CtCertificate(cert, [n for n in names if not within(n, domain)], names))
    return out


def link_certificates(out: Result, entity: Entity, certs: list[CtCertificate], method: str) -> list[str]:
    """domain -> certificate, and certificate -> the other sites it names (SAN pivots). Returns
    notes for the shared certificates, whose other sites are recorded but not linked."""
    shared: list[CtCertificate] = []
    for cert in certs:
        node = out.link(entity, cert.entity, "certificate")
        if len(cert.outside) > SHARED_CERTIFICATE:
            shared.append(cert)
            continue
        for name in cert.outside[:MAX_SAN_PIVOTS]:
            out.link(node, Entity(type="domain", value=name, label=name, confidence="likely", method=method), "names")
    if not shared:
        return []
    return [shared_certificate_note([c.entity.label for c in shared], [n for c in shared for n in c.outside])]


def shared_certificate_note(labels: list[str], outside: list[str]) -> str:
    """One sentence for every shared certificate together: a CDN's rotating certificates are
    usually all shared and name the same sites."""
    names = list(dict.fromkeys(outside))
    shown = ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")
    if len(labels) == 1:
        return f"The certificate {labels[0]} also names {len(names)} other sites, so it is likely shared and they are not linked: {shown}"
    return f"{len(labels)} certificates also name {len(names)} other sites, so they are likely shared and those sites are not linked: {shown}"


def ct_result(
    entity: Entity, domain: str, summary: CtSummary, truncated: bool, certificates: list[CtCertificate] | None = None
) -> Result:
    out = Result()
    total = len(summary.names)
    for name in sorted(summary.names)[:MAX_SUBDOMAINS]:
        issued = summary.names[name]
        out.link(
            entity,
            Entity(
                type="domain",
                value=name,
                label=name,
                confidence="confirmed",
                method="certificate transparency log",
                times=[TimePoint("First certificate issued", issued)] if issued else [],
            ),
            "subdomain",
        )
    times = []
    if summary.first:
        times.append(TimePoint("First certificate issued", summary.first))
    if summary.latest and summary.latest != summary.first:
        times.append(TimePoint("Latest certificate issued", summary.latest))
    if times or total:
        out.annotate(entity, times=times, props={"names_in_ct_logs": str(total) if total else None})
    notes = link_certificates(out, entity, certificates or [], "named on the same certificate (crt.sh)")
    if total > MAX_SUBDOMAINS:
        notes.append(f"Showing {MAX_SUBDOMAINS} of {total} host names from certificate logs")
    if truncated:
        notes.append("crt.sh's answer was cut at 512 KB, so older certificates may be missing")
    out.note = "; ".join(notes) or None
    return out


@register(
    "crtsh",
    "Certificate transparency",
    {"domain"},
    "Host names under the domain found in public TLS certificate logs (crt.sh)",
    when=_apex,
    budget=6.0,
)
async def crtsh(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    res = await ctx.net.get(
        "https://crt.sh/", params={"q": f"%.{domain}", "output": "json"}, headers={"Accept": "application/json"}
    )
    if res.status == 404:
        return Result()
    check_status(res, "crt.sh")
    rows = parse_ct_rows(res)
    return ct_result(entity, domain, summarise_ct(rows, domain), res.truncated, crtsh_certificates(rows, domain))


# ---------------------------------------------------------------- hackertarget
def parse_hostsearch(text: str, domain: str) -> list[tuple[str, str | None]]:
    found: dict[str, str | None] = {}
    for line in text.splitlines()[:5000]:
        host, _, ip = line.partition(",")
        host = host.strip().lower()
        address = None
        try:
            address = str(ipaddress.ip_address(ip.strip())) if ip.strip() else None
        except ValueError:
            pass
        if host == domain:
            found.setdefault(host, address)
            continue
        name = subdomain_name(host, domain)
        if name and name not in found:
            found[name] = address
    return list(found.items())


HACKERTARGET_PACE = 1.0  # seconds between requests from this machine, shared by every HackerTarget source


async def hackertarget_text(ctx: Ctx, tool: str, query: str) -> str | None:
    """The plain-text answer of one free HackerTarget API tool, or None when it found nothing.
    Once HackerTarget says the free lookups are used up, the rest of the run does not ask it."""
    check_not_limited(ctx, "HackerTarget")
    await pacer("hackertarget", HACKERTARGET_PACE).wait()
    check_not_limited(ctx, "HackerTarget")  # another lookup may have been told while this one waited
    res = await ctx.net.get(f"https://api.hackertarget.com/{tool}/", params={"q": query}, headers={"Accept": "text/plain"})
    if res.status == 429:
        raise limited(ctx, "HackerTarget", "HackerTarget is rate limiting this machine; try again later")
    check_status(res, "HackerTarget")
    text = res.text().strip()
    lowered = text.lower()
    if "api count exceeded" in lowered or "increase quota" in lowered:
        raise limited(ctx, "HackerTarget", "HackerTarget's free daily lookups are used up; try again tomorrow")
    if not text or "no records found" in lowered or lowered.startswith("no dns a records found"):
        return None
    if lowered.startswith("error"):
        raise SourceError(f"HackerTarget: {text_of(text, 160)}")
    return text


@register(
    "hackertarget",
    "HackerTarget host search",
    {"domain"},
    "Subdomains and their addresses from HackerTarget's free DNS data",
    when=_apex,
)
async def hackertarget(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    text = await hackertarget_text(ctx, "hostsearch", domain)
    if text is None:
        return Result()
    hosts = parse_hostsearch(text, domain)
    out = Result()

    def address(parent: Entity, ip: str | None) -> None:
        if ip and public_ip(ip):
            out.link(parent, Entity(type="ip", value=ip, label=ip, confidence="likely", method="HackerTarget DNS data"), "resolves to")

    subs = [(h, ip) for h, ip in hosts if h != domain]
    for host, ip in hosts:
        if host == domain:
            address(entity, ip)
    for host, ip in subs[:MAX_SUBDOMAINS]:
        sub = out.link(
            entity,
            Entity(type="domain", value=host, label=host, confidence="likely", method="HackerTarget DNS data"),
            "subdomain",
        )
        address(sub, ip)
    if len(subs) > MAX_SUBDOMAINS:
        out.note = f"Showing {MAX_SUBDOMAINS} of {len(subs)} subdomains"
    return out


# ---------------------------------------------------------------- website and TLS
@dataclass
class TlsInfo:
    issuer: str | None = None
    not_before: str | None = None
    not_after: str | None = None
    names: list[str] = field(default_factory=list)
    error: str | None = None
    expired: bool = False
    serial: str | None = None
    subject: str | None = None
    fingerprint: str | None = None  # SHA-256 of the certificate


class TlsUnavailable(Exception):
    pass


def _cert_time(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return iso_time(ssl.cert_time_to_seconds(value))
    except ValueError:
        return None


def _rdns(seq: Any) -> dict[str, str]:
    out: dict[str, str] = {}
    for rdn in seq or ():
        for key, value in rdn:
            out.setdefault(key, value)
    return out


def parse_peer_cert(cert: dict[str, Any]) -> TlsInfo:
    issuer = _rdns(cert.get("issuer"))
    names = [value for kind, value in cert.get("subjectAltName") or () if kind == "DNS"]
    return TlsInfo(
        issuer=issuer.get("organizationName") or issuer.get("commonName"),
        not_before=_cert_time(cert.get("notBefore")),
        not_after=_cert_time(cert.get("notAfter")),
        names=names[:100],
        serial=text_of(cert.get("serialNumber"), 80),
        subject=text_of(_rdns(cert.get("subject")).get("commonName"), 200),
    )


def fetch_tls(domain: str, timeout: float) -> TlsInfo:
    """Blocking: handshake with the site and read its certificate. Only to public addresses."""
    try:
        infos = socket.getaddrinfo(domain, 443, 0, socket.SOCK_STREAM)
    except OSError as exc:
        raise TlsUnavailable(f"could not resolve {domain}") from exc
    addresses = [str(info[4][0]).split("%", 1)[0] for info in infos]
    public = [a for a in addresses if public_ip(a)]
    if not public:
        raise TlsUnavailable("the domain resolves to a private or local address")
    context = ssl.create_default_context(cafile=certifi.where())
    try:
        with socket.create_connection((public[0], 443), timeout=timeout) as sock:
            try:
                with context.wrap_socket(sock, server_hostname=domain) as tls:
                    info = parse_peer_cert(tls.getpeercert() or {})
                    der = tls.getpeercert(binary_form=True)
                    info.fingerprint = hashlib.sha256(der).hexdigest() if der else None
                    return info
            except ssl.SSLCertVerificationError as exc:
                message = exc.verify_message or str(exc)
                return TlsInfo(error=message, expired="expired" in message.lower())
    except (OSError, ssl.SSLError) as exc:
        raise TlsUnavailable(f"TLS handshake failed ({exc.__class__.__name__})") from exc


def tls_findings(domain: str, info: TlsInfo, now: float | None = None) -> list[Finding]:
    if info.expired:
        return [finding("TLS certificate expired", f"{domain} serves an expired certificate", "high", "Website")]
    if info.error:
        return [finding("TLS certificate not trusted", info.error, "high", "Website")]
    if info.not_after:
        expires = datetime.fromisoformat(info.not_after.replace("Z", "+00:00")).timestamp()
        days = (expires - (now if now is not None else time.time())) / 86400
        if days < 0:
            return [finding("TLS certificate expired", f"{domain} serves an expired certificate", "high", "Website")]
        if days < 14:
            return [finding("TLS certificate expires soon", f"in {int(days)} days", "medium", "Website")]
    return []


def header_findings(res: Fetched) -> list[Finding]:
    out = []
    if "strict-transport-security" not in res.headers:
        out.append(finding("No HSTS header", "browsers are not told to insist on HTTPS for this site", "low", "Website"))
    if "content-security-policy" not in res.headers:
        out.append(finding("No Content-Security-Policy", "the site sets no CSP, so injected scripts are not restricted", "medium", "Website"))
    return out


def web_result(entity: Entity, domain: str, res: Fetched | None, tls: TlsInfo | None) -> Result:
    out = Result()
    props: dict[str, Any] = {}
    findings: list[Finding] = []
    times: list[TimePoint] = []
    url = None
    if res is not None:
        final_host = host_of(res.url) or domain
        same_site = within(final_host, registrable_domain(domain))
        url = res.url
        props.update(
            {
                "http_status": str(res.status),
                "final_url": res.url if res.url.rstrip("/") != f"https://{domain}" else None,
                "server": text_of(res.headers.get("server"), 120),
                "powered_by": text_of(res.headers.get("x-powered-by"), 120),
                "title": html_title(res.text()) if res.is_html else None,
            }
        )
        if res.blocked_redirect == "not https":
            findings.append(finding("Redirects to plain HTTP", f"https://{domain}/ sends visitors to an unencrypted page", "medium", "Website"))
        if res.ok and same_site and res.is_html:
            findings += header_findings(res)
        if not same_site and is_domain(final_host):
            out.link(
                entity,
                Entity(type="domain", value=final_host, label=final_host, confidence="confirmed", method="HTTP redirect"),
                "redirects to",
            )
    if tls is not None:
        findings += tls_findings(domain, tls)
        props["tls_issuer"] = tls.issuer
        props["tls_names"] = ", ".join(tls.names[:8]) if tls.names else None
        if tls.not_before:
            times.append(TimePoint("TLS certificate issued", tls.not_before))
        if tls.not_after:
            times.append(TimePoint("TLS certificate expires", tls.not_after))
    out.annotate(entity, props=props, findings=findings, times=times, url=url)
    if tls is not None:
        out.note = link_served_certificate(out, entity, domain, tls)
    return out


def link_served_certificate(out: Result, entity: Entity, domain: str, tls: TlsInfo) -> str | None:
    """The certificate the site serves, and the names on it as pivots (CONTRACTS_2_1.md).
    Returns a note when the certificate is shared and its other sites are not linked."""
    serial = serial_value(tls.serial)
    if not serial or tls.error:
        return None
    names: list[str] = []
    for raw in tls.names:
        name = san_name(raw)
        if name and name not in names:
            names.append(name)
    cert = out.link(
        entity,
        certificate_entity(
            serial=serial,
            common_name=tls.subject,
            issuer=tls.issuer,
            names=names,
            valid_from=tls.not_before,
            valid_until=tls.not_after,
            fingerprint=tls.fingerprint,
            log="Served by the site",
            method="TLS certificate the site served",
        ),
        "certificate",
    )
    apex = registrable_domain(domain)
    outside = [n for n in names if not within(n, apex)]
    shared = len(outside) > SHARED_CERTIFICATE
    for name in [n for n in names if n != domain and not (shared and n in outside)][:MAX_LIVE_SANS]:
        out.link(
            cert,
            Entity(
                type="domain",
                value=name,
                label=name,
                confidence="confirmed" if within(name, apex) else "likely",
                method="name on the site's TLS certificate",
            ),
            "names",
        )
    return shared_certificate_note([cert.label], outside) if shared else None


@register(
    "web",
    "Website",
    {"domain"},
    "Visits the site over HTTPS: title, server, redirects, security headers and TLS certificate",
    when=_valid_domain,
    budget=3.0,
)
async def website(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)

    async def page() -> Fetched:
        return await homepage(ctx, domain)  # shared with the technology and favicon sources

    async def certificate() -> TlsInfo | None:
        if ctx.net.proxied:
            return None  # a raw socket would go around the proxy
        return await blocking.run_blocking(fetch_tls, domain, ctx.settings.timeout, timeout=ctx.settings.timeout + 2)

    page_res, tls_res = await asyncio.gather(page(), certificate(), return_exceptions=True)
    notes: list[str] = []
    res = page_res if isinstance(page_res, Fetched) else None
    tls = tls_res if isinstance(tls_res, TlsInfo) else None
    if isinstance(page_res, FetchError):
        notes.append(str(page_res))
    elif isinstance(page_res, BaseException):
        raise page_res
    if isinstance(tls_res, (TlsUnavailable, asyncio.TimeoutError)):
        notes.append(f"TLS check: {tls_res}" if str(tls_res) else "TLS check timed out")
    elif isinstance(tls_res, BaseException):
        raise tls_res
    elif tls_res is None and ctx.net.proxied:
        notes.append("TLS details skipped while a proxy is set")
    if res is None and tls is None:
        raise SourceError(notes[0] if notes else f"Could not reach https://{domain}/")
    out = web_result(entity, domain, res, tls)
    out.note = "; ".join([*notes, *([out.note] if out.note else [])]) or None
    return out


# ---------------------------------------------------------------- wayback machine
CDX = "https://web.archive.org/cdx/search/cdx"


def parse_cdx(res: Fetched) -> list[str]:
    """Timestamps from a CDX JSON answer (first row is the header)."""
    text = res.text()
    rows = iter_json_array_prefix(text) if res.truncated else (json.loads(text) if text.strip() else [])
    if not isinstance(rows, list):
        raise ValueError("CDX answer is not a list")
    out = []
    for row in rows[1:] if rows and rows[0] == ["timestamp"] else rows:
        if isinstance(row, list) and row and isinstance(row[0], str) and row[0].isdigit() and len(row[0]) == 14:
            out.append(row[0])
    return out


@register(
    "wayback",
    "Wayback Machine",
    {"domain"},
    "When the site was first and last archived by the Internet Archive, and on how many days",
    when=_valid_domain,
    budget=5.0,
)
async def wayback(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    res = await ctx.net.get(CDX, params={"url": domain, "output": "json", "fl": "timestamp", "collapse": "timestamp:8"})
    check_status(res, "Wayback Machine")
    try:
        stamps = parse_cdx(res)
    except ValueError:
        raise SourceError("The Wayback Machine sent an answer Vantage could not read") from None
    if not stamps:
        return Result()
    first, last = stamps[0], stamps[-1]
    days = str(len(stamps))
    if res.truncated:
        days += "+"
        try:
            latest = await ctx.net.get(CDX, params={"url": domain, "output": "json", "fl": "timestamp", "limit": "-1"})
            tail = parse_cdx(latest) if latest.ok else []
            last = tail[-1] if tail else last
        except (FetchError, ValueError):
            pass
    first_at, last_at = iso_time(first), iso_time(last)
    out = Result()
    times = [TimePoint("First archived snapshot", first_at)] if first_at else []
    if last_at and last_at != first_at:
        times.append(TimePoint("Latest archived snapshot", last_at))
    out.annotate(entity, times=times, props={"archived_days": days, "wayback": f"https://web.archive.org/web/*/{domain}"})
    snapshot = f"https://web.archive.org/web/{first}/{domain}/"
    out.link(
        entity,
        Entity(
            type="url",
            value=snapshot,
            label=f"Earliest snapshot ({first_at[:10]})" if first_at else "Earliest snapshot",
            confidence="confirmed",
            method="Wayback Machine index",
            url=snapshot,
            times=[TimePoint("Archived", first_at)] if first_at else [],
        ),
        "archived",
    )
    return out
