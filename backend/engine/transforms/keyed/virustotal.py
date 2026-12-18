"""VirusTotal: antivirus and reputation verdicts for a domain, an IP address, a link or a file
hash, with what VirusTotal knows about each (DNS records, certificate, network, file names).

Only lookups: nothing is ever submitted for scanning, since VirusTotal shares submissions.

Free keys allow 4 lookups a minute, so lookups wait their turn and the rest of a big search
is reported as limited rather than sent anyway.
"""
from __future__ import annotations

import base64
import weakref
from typing import Any

from ...hosts import http_url, is_domain
from ...registry import Ctx, Result, SourceError, register
from ...types import Entity, TimePoint, digest_of, hash_algorithm, is_digest
from .._util import finding, iso_time, text_of
from ..ip import require_public
from ._common import (
    MAX_COUNT,
    Lookup,
    Service,
    asn_entity,
    certificate_entity,
    count,
    detection_finding,
    ip_entity,
    serial_value,
    sha256_hex,
    strings,
    tally,
    whole,
)

SVC = Service("virustotal", "VirusTotal", per=4, window=61.0, rate="4 lookups a minute")
SOURCE = "VirusTotal"
API = "https://www.virustotal.com/api/v3"
GUI = "https://www.virustotal.com/gui"
# Room to wait for a turn: a free key's fifth lookup in a minute waits up to a minute.
BUDGET = 8.0
MAX_ADDRESSES = 10
MAX_NAMES = 5
REFUSED = "VirusTotal refused the request. The key may be wrong or not allowed this lookup. Check it in Settings > API keys."

# the digests of each file looked up in a run, so its other hashes are not looked up again
_FILES: weakref.WeakKeyDictionary[Any, dict[str, str]] = weakref.WeakKeyDictionary()


def _applies(entity: Entity) -> bool:
    if entity.type == "hash":
        return is_digest(entity)
    if entity.type == "domain":
        return is_domain(entity.value.strip().lower().rstrip("."))
    if entity.type == "url":
        return http_url(entity.value) is not None
    return True


def url_id(url: str) -> str:
    """VirusTotal's id for a link: the link in unpadded URL-safe base64."""
    return base64.urlsafe_b64encode(url.encode("utf-8")).decode("ascii").rstrip("=")


def flagged_by(results: Any) -> list[str]:
    """Names of the engines that call it malicious or suspicious."""
    names = []
    for engine, verdict in (results.items() if isinstance(results, dict) else []):
        if isinstance(verdict, dict) and verdict.get("category") in ("malicious", "suspicious"):
            name = text_of(verdict.get("engine_name") or engine, 40)
            if name:
                names.append(name)
    return sorted(set(names), key=str.lower)


def verdict(attrs: dict[str, Any], kind: str) -> tuple[list[Any], dict[str, Any]]:
    """Findings and props shared by every kind of report: detections, reputation, tags."""
    findings = []
    stats = attrs.get("last_analysis_stats")
    found = detection_finding(stats, kind, SOURCE, flagged_by(attrs.get("last_analysis_results")))
    if found is not None:
        findings.append(found)
    reputation = whole(attrs.get("reputation"))
    if reputation is not None and abs(reputation) > MAX_COUNT:
        reputation = None
    if reputation is not None and reputation < 0:
        findings.append(
            finding(
                "Poor reputation",
                f"VirusTotal's community score for this {kind} is {reputation}",
                "medium" if reputation <= -10 else "low",
                SOURCE,
            )
        )
    props: dict[str, Any] = {"vt_reputation": str(reputation) if reputation is not None else None}
    if isinstance(stats, dict):
        counts = {k: tally(v) or 0 for k, v in stats.items()}
        total = sum(counts.values())
        if total:
            props["vt_detections"] = f"{counts.get('malicious', 0)} of {total} engines"
    props["vt_tags"] = ", ".join(strings(attrs.get("tags"), 8, 40))
    return findings, props


def analysed(attrs: dict[str, Any]) -> list[TimePoint]:
    at = iso_time(attrs.get("last_analysis_date"))
    return [TimePoint("Last analysed by VirusTotal", at)] if at else []


def certificate_of(raw: Any) -> Entity | None:
    if not isinstance(raw, dict):
        return None
    serial = serial_value(raw.get("serial_number"))
    if serial is None:
        return None
    subject = raw.get("subject") if isinstance(raw.get("subject"), dict) else {}
    issuer = raw.get("issuer") if isinstance(raw.get("issuer"), dict) else {}
    validity = raw.get("validity") if isinstance(raw.get("validity"), dict) else {}
    extensions = raw.get("extensions") if isinstance(raw.get("extensions"), dict) else {}
    names = strings(extensions.get("subject_alternative_name"), 60, 253)
    return certificate_entity(
        serial=serial,
        common_name=text_of(subject.get("CN"), 200),
        issuer=text_of(issuer.get("O") or issuer.get("CN"), 120),
        names=names,
        valid_from=iso_time(validity.get("not_before")),
        valid_until=iso_time(validity.get("not_after")),
        fingerprint=sha256_hex(raw.get("thumbprint_sha256")),
        log="VirusTotal",
        method="the HTTPS certificate VirusTotal last saw",
    )


def best_rank(ranks: Any) -> str | None:
    best: tuple[int, str] | None = None
    for name, info in (ranks.items() if isinstance(ranks, dict) else []):
        rank = tally(info.get("rank")) if isinstance(info, dict) else None
        if rank and (best is None or rank < best[0]):
            best = (rank, str(name))
    return f"{count(best[0])} on {best[1]}" if best else None


# ---------------------------------------------------------------- domains
def domain_result(entity: Entity, domain: str, attrs: dict[str, Any]) -> Result:
    out = Result()
    findings, props = verdict(attrs, "domain")
    categories = []
    for value in (attrs.get("categories") or {}).values() if isinstance(attrs.get("categories"), dict) else []:
        text = text_of(value, 60)
        if text and text.lower() not in [c.lower() for c in categories]:
            categories.append(text)
    registered = iso_time(attrs.get("creation_date"))
    times = analysed(attrs)
    if registered:
        times.append(TimePoint("Domain registered", registered))
    records = [r for r in attrs.get("last_dns_records") or [] if isinstance(r, dict)]
    by_type: dict[str, list[str]] = {}
    for r in records:
        rtype, value = text_of(r.get("type"), 10), text_of(r.get("value"), 253)
        if rtype and value:
            by_type.setdefault(rtype.upper(), []).append(value)
    out.annotate(
        entity,
        findings=findings,
        props={
            **props,
            "vt_categories": ", ".join(categories[:4]),
            "registrar": text_of(attrs.get("registrar"), 120),
            "popularity": best_rank(attrs.get("popularity_ranks")),
        },
        times=times,
        url=f"{GUI}/domain/{domain}",
    )
    linked = 0
    for value in by_type.get("A", []) + by_type.get("AAAA", []):
        found = ip_entity(value, method="DNS records VirusTotal last saw", confidence="likely")
        if found is not None and linked < MAX_ADDRESSES:
            out.link(entity, found, "resolves to")
            linked += 1
    cert = certificate_of(attrs.get("last_https_certificate"))
    if cert is not None:
        out.link(entity, cert, "certificate")
    return out


# ---------------------------------------------------------------- addresses
def ip_result(entity: Entity, ip: str, attrs: dict[str, Any]) -> Result:
    out = Result()
    findings, props = verdict(attrs, "address")
    owner = text_of(attrs.get("as_owner"), 120)
    out.annotate(
        entity,
        findings=findings,
        props={
            **props,
            "network": text_of(attrs.get("network"), 50),
            "country": text_of(attrs.get("country"), 4),
            "registry": text_of(attrs.get("regional_internet_registry"), 20),
        },
        times=analysed(attrs),
        url=f"{GUI}/ip-address/{ip}",
    )
    asn = asn_entity(attrs.get("asn"), holder=owner, method="VirusTotal address report", country=text_of(attrs.get("country"), 4))
    if asn is not None:
        out.link(entity, asn, "announced by")
    cert = certificate_of(attrs.get("last_https_certificate"))
    if cert is not None:
        out.link(entity, cert, "certificate")
    return out


# ---------------------------------------------------------------- links
def url_result(entity: Entity, link_id: str, attrs: dict[str, Any]) -> Result:
    out = Result()
    findings, props = verdict(attrs, "link")
    final = http_url(str(attrs.get("last_final_url") or ""))
    threats = strings(attrs.get("threat_names"), 5, 80)
    first = iso_time(attrs.get("first_submission_date"))
    times = analysed(attrs)
    if first:
        times.append(TimePoint("First submitted to VirusTotal", first))
    categories = []
    for value in (attrs.get("categories") or {}).values() if isinstance(attrs.get("categories"), dict) else []:
        text = text_of(value, 60)
        if text and text.lower() not in [c.lower() for c in categories]:
            categories.append(text)
    out.annotate(
        entity,
        findings=findings,
        props={
            **props,
            "page_title": text_of(attrs.get("title"), 160),
            "final_url": final if final and final != entity.value.strip() else None,
            "http_status": text_of(attrs.get("last_http_response_code"), 4),
            "vt_categories": ", ".join(categories[:4]),
            "vt_threats": ", ".join(threats),
        },
        times=times,
        url=f"{GUI}/url/{link_id}",
    )
    return out


# ---------------------------------------------------------------- files
def file_result(entity: Entity, attrs: dict[str, Any]) -> Result:
    out = Result()
    findings, props = verdict(attrs, "file")
    threat = attrs.get("popular_threat_classification") if isinstance(attrs.get("popular_threat_classification"), dict) else {}
    label = text_of(threat.get("suggested_threat_label"), 120)
    if label:
        stats = attrs.get("last_analysis_stats") if isinstance(attrs.get("last_analysis_stats"), dict) else {}
        malicious = tally(stats.get("malicious")) or 0
        findings.append(finding("Malware family", label, "high" if malicious >= 5 else "medium", SOURCE))
    name = text_of(attrs.get("meaningful_name"), 200)
    names = [n for n in strings(attrs.get("names"), 20, 200) if n != name]
    size = whole(attrs.get("size"))
    size = size if size is not None and 0 <= size <= 2**40 else None
    signature = attrs.get("signature_info") if isinstance(attrs.get("signature_info"), dict) else {}
    first = iso_time(attrs.get("first_submission_date"))
    times = analysed(attrs)
    if first:
        times.append(TimePoint("First submitted to VirusTotal", first))
    sha256 = text_of(attrs.get("sha256"), 64)
    out.annotate(
        entity,
        findings=findings,
        props={
            **props,
            "of": "file",
            "name": name,
            "other_names": ", ".join(names[:MAX_NAMES]),
            "size": f"{count(size)} bytes" if size is not None else None,
            "file_type": text_of(attrs.get("type_description"), 80),
            "magic": text_of(attrs.get("magic"), 160),
            "signed_by": text_of(signature.get("signers") or signature.get("product"), 160),
            "times_submitted": count(n) if (n := tally(attrs.get("times_submitted"))) else None,
        },
        times=times,
        url=f"{GUI}/file/{sha256}" if sha256 else None,
    )
    for algorithm in ("md5", "sha1", "sha256"):
        digest = text_of(attrs.get(algorithm), 64)
        if not digest or hash_algorithm(digest) != algorithm or digest.lower() == entity.value.strip().lower():
            continue
        out.link(
            entity,
            Entity(
                type="hash",
                value=digest.lower(),
                label=digest.lower(),
                props={"algorithm": algorithm, "of": "file", "name": name},
                confidence="confirmed",
                method="VirusTotal file report",
                url=f"{GUI}/file/{sha256}" if sha256 else None,
            ),
            "same file",
        )
    return out


def _remember_file(ctx: Ctx, attrs: dict[str, Any]) -> None:
    try:
        seen = _FILES.setdefault(ctx.net, {})
    except TypeError:
        return
    sha256 = text_of(attrs.get("sha256"), 64)
    for algorithm in ("md5", "sha1", "sha256"):
        digest = text_of(attrs.get(algorithm), 64)
        if digest and sha256:
            seen[digest.lower()] = sha256.lower()


def _known_file(ctx: Ctx, digest: str) -> str | None:
    try:
        return _FILES.get(ctx.net, {}).get(digest)
    except TypeError:
        return None


@register(
    "virustotal",
    "VirusTotal",
    {"domain", "ip", "url", "hash"},
    "Antivirus and reputation verdicts for a domain, IP address, link or file hash, with what VirusTotal knows about it",
    when=_applies,
    budget=BUDGET,
    needs_key="virustotal",
)
async def virustotal(entity: Entity, ctx: Ctx) -> Result:
    assert ctx.key is not None
    if entity.type == "ip":
        target, path = require_public(entity), "ip_addresses"
    elif entity.type == "domain":
        target, path = entity.value.strip().lower().rstrip("."), "domains"
    elif entity.type == "url":
        link = http_url(entity.value)
        if link is None:
            raise SourceError("VirusTotal looks up http and https links only")
        target, path = url_id(link), "urls"
    else:
        if digest_of(entity) is None:
            raise SourceError("VirusTotal looks up MD5, SHA-1 and SHA-256 file hashes only")
        target, path = entity.value.strip().lower(), "files"
        if _known_file(ctx, target):  # one of this file's other hashes was looked up in this search
            return Result(note="Same file as a hash already looked up in this search")
    lookup = Lookup(ctx, SVC, BUDGET)
    res = await lookup.get(f"{API}/{path}/{target}", headers={"x-apikey": ctx.key})
    if res.status == 403:
        raise SourceError(REFUSED)
    if res.status == 429:
        lookup.limited(res, "VirusTotal says this key has used its lookups for now (4 a minute and 500 a day on a free key)")
    if res.status == 400:
        return Result()
    data = lookup.json(res)
    attrs = data.get("data", {}).get("attributes") if isinstance(data, dict) and isinstance(data.get("data"), dict) else None
    if not isinstance(attrs, dict):
        if path == "files":
            return Result(note="VirusTotal has never seen this file")
        if path == "urls":
            return Result(note="VirusTotal has never seen this link. Vantage does not submit links, since VirusTotal shares submissions")
        return Result()
    if entity.type == "url":
        return url_result(entity, target, attrs)
    if entity.type == "ip":
        return ip_result(entity, target, attrs)
    if entity.type == "domain":
        return domain_result(entity, target, attrs)
    _remember_file(ctx, attrs)
    return file_result(entity, attrs)
