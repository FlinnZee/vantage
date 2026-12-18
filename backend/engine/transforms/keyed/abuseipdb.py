"""AbuseIPDB: abuse reports filed against an IP address in the last 90 days, with AbuseIPDB's
confidence that the address is abusive. Report comments are never read into the case: only
how many reports there were, of which kinds, and when."""
from __future__ import annotations

from collections import Counter
from typing import Any

from ...registry import Ctx, Result, register
from ...types import Entity, TimePoint
from .._util import finding, iso_time, text_of
from ..ip import require_public
from ._common import Lookup, Service, count, domain_entity, percent, strings, tally, whole

SVC = Service("abuseipdb", "AbuseIPDB", per=1, window=1.0, rate="one lookup a second")
SOURCE = "AbuseIPDB"
API = "https://api.abuseipdb.com/api/v2/check"
BUDGET = 4.0
MAX_AGE_DAYS = 90
MAX_HOSTNAMES = 6
# with verbose the answer lists every report; a much-reported address can run to megabytes
VERBOSE_MAX_BYTES = 2 * 1024 * 1024

# AbuseIPDB's report categories (abuseipdb.com/categories)
CATEGORIES = {
    1: "DNS compromise",
    2: "DNS poisoning",
    3: "Fraud orders",
    4: "DDoS attack",
    5: "FTP brute force",
    6: "Ping of death",
    7: "Phishing",
    8: "Fraud VoIP",
    9: "Open proxy",
    10: "Web spam",
    11: "Email spam",
    12: "Blog spam",
    13: "VPN IP",
    14: "Port scan",
    15: "Hacking",
    16: "SQL injection",
    17: "Spoofing",
    18: "Brute force",
    19: "Bad web bot",
    20: "Exploited host",
    21: "Web app attack",
    22: "SSH",
    23: "IoT targeted",
}


def score_severity(score: int) -> str:
    if score >= 75:
        return "high"
    if score >= 25:
        return "medium"
    return "low"


def categories(reports: Any) -> list[tuple[str, int]]:
    """(category, number of reports naming it), most common first."""
    named: Counter[str] = Counter()
    for report in reports if isinstance(reports, list) else []:
        if not isinstance(report, dict):
            continue
        for raw in report.get("categories") or []:
            n = whole(raw)
            if n in CATEGORIES:
                named[CATEGORIES[n]] += 1
    return named.most_common()


def check_result(entity: Entity, ip: str, data: dict[str, Any]) -> Result:
    out = Result()
    score = percent(data.get("abuseConfidenceScore")) or 0
    reports = tally(data.get("totalReports")) or 0
    users = tally(data.get("numDistinctUsers")) or 0
    last = iso_time(data.get("lastReportedAt"))
    kinds = categories(data.get("reports"))
    findings = []
    if reports:
        when = f", most recently on {last[:10]}" if last else ""
        reporters = f" by {count(users)} {'person' if users == 1 else 'people'}" if users else ""
        findings.append(
            finding(
                "Abuse reports",
                f"{score}% abuse confidence from {count(reports)} report{'s' if reports != 1 else ''}{reporters} "
                f"in the last {MAX_AGE_DAYS} days{when}",
                score_severity(score),
                SOURCE,
            )
        )
    if kinds:
        top = ", ".join(f"{name} ({n})" for name, n in kinds[:5])
        findings.append(finding("Reported for", top, score_severity(score) if score else "low", SOURCE))
    if data.get("isTor") is True:
        findings.append(finding("Tor exit node", "AbuseIPDB lists this address as a Tor exit node", "high", SOURCE))
    if data.get("isWhitelisted") is True:
        findings.append(finding("On AbuseIPDB's allow list", "AbuseIPDB treats this address as a known, trusted service", "info", SOURCE))
    out.annotate(
        entity,
        findings=findings,
        props={
            "abuse_score": f"{score}%" if reports or score else "0% (no reports)",
            "abuse_reports": count(reports) if reports else None,
            "usage_type": text_of(data.get("usageType"), 80),
            "isp": text_of(data.get("isp"), 120),
            "isp_domain": text_of(data.get("domain"), 120),
            "country": text_of(data.get("countryName"), 80) or text_of(data.get("countryCode"), 4),
        },
        times=[TimePoint("Last reported for abuse", last)] if last else [],
        url=f"https://www.abuseipdb.com/check/{ip}",
    )
    linked = 0
    for name in strings(data.get("hostnames"), 20, 253):
        host = domain_entity(name, method="host name AbuseIPDB lists for the address", confidence="likely")
        if host is not None and linked < MAX_HOSTNAMES:
            out.link(entity, host, "hostname")
            linked += 1
    return out


@register(
    "abuseipdb",
    "AbuseIPDB",
    {"ip"},
    "Abuse reports filed against the address in the last 90 days, with how sure AbuseIPDB is that it is abusive",
    budget=BUDGET,
    needs_key="abuseipdb",
)
async def abuseipdb(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    assert ctx.key is not None
    lookup = Lookup(ctx, SVC, BUDGET, requests=2)
    params = {"ipAddress": ip, "maxAgeInDays": str(MAX_AGE_DAYS), "verbose": "true"}
    res = await lookup.get(API, params=params, headers={"Key": ctx.key}, max_bytes=VERBOSE_MAX_BYTES)
    if res.ok and res.truncated:
        # the reports of a much-reported address do not fit; ask again for the summary alone
        del params["verbose"]
        res = await lookup.get(API, params=params, headers={"Key": ctx.key})
    if res.status == 422:  # an address AbuseIPDB does not take
        return Result()
    data = lookup.json(res)
    block = data.get("data") if isinstance(data, dict) else None
    if not isinstance(block, dict):
        return Result()
    return check_result(entity, ip, block)
