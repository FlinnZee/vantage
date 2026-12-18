"""DNS blocklists: is the address on Spamhaus ZEN or another well-known spam and abuse list?

Each list is one DNS lookup (the address reversed, under the list's zone) through the engine's
resolver, which means DNS-over-HTTPS through the proxy whenever a proxy is set. Only answers in
127.0.0.0/8 count: some ISP resolvers answer every unknown name with an address of their own,
which would otherwise look like a listing everywhere.
"""
from __future__ import annotations

import asyncio
import ipaddress
from dataclasses import dataclass, field

from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity
from ._util import finding, plural
from .ip import require_public


@dataclass(frozen=True)
class Blocklist:
    zone: str
    name: str
    # last octet of the 127.0.0.x answer -> (what it means, severity); missing codes use default
    codes: dict[int, tuple[str, str]] = field(default_factory=dict)
    default: tuple[str, str] = ("listed", "medium")
    lookup: str | None = None  # a page where a person can check the listing


SPAMHAUS_CODES = {
    2: ("SBL: a known spam source or spam operation", "high"),
    3: ("SBL CSS: sends low-reputation (snowshoe) spam", "high"),
    4: ("XBL: an exploited or infected machine", "high"),
    5: ("XBL: an exploited or infected machine", "high"),
    6: ("XBL: an exploited or infected machine", "high"),
    7: ("XBL: an exploited or infected machine", "high"),
    9: ("DROP: a hijacked or criminal network", "high"),
    10: ("PBL: an end-user range that should not send mail directly", "info"),
    11: ("PBL: an end-user range that should not send mail directly", "info"),
}
DRONEBL_CODES = {
    3: ("IRC drone", "high"),
    5: ("bottler", "high"),
    6: ("unknown spambot or drone", "high"),
    7: ("DDoS drone", "high"),
    8: ("open SOCKS proxy", "high"),
    9: ("open HTTP proxy", "high"),
    10: ("proxy chain", "high"),
    11: ("web page proxy", "medium"),
    12: ("open DNS resolver", "medium"),
    13: ("brute force attacker", "high"),
    14: ("open WinGate proxy", "high"),
    15: ("compromised router or gateway", "high"),
    16: ("autorooting worm", "high"),
    17: ("botnet member (found automatically)", "high"),
    18: ("DNS or mail host name seen on IRC", "medium"),
    19: ("abused VPN service", "medium"),
}

BLOCKLISTS: tuple[Blocklist, ...] = (
    Blocklist("zen.spamhaus.org", "Spamhaus ZEN", SPAMHAUS_CODES, lookup="https://check.spamhaus.org/"),
    Blocklist("bl.spamcop.net", "SpamCop", default=("reported as a spam source", "medium")),
    Blocklist("psbl.surriel.com", "PSBL", default=("sent mail to spam traps", "medium")),
    Blocklist("bl.mailspike.net", "Mailspike", default=("poor mail sending reputation", "medium")),
    Blocklist("dnsbl.dronebl.org", "DroneBL", DRONEBL_CODES, default=("listed as abusive", "high")),
)
# 127.255.255.x is how Spamhaus (and lists that copy it) says "not answering this resolver"
REFUSED = {252: "the query was malformed", 254: "it does not answer public DNS resolvers", 255: "the resolver sent too many queries"}


def _ipv4(entity: Entity) -> bool:
    try:
        return isinstance(ipaddress.ip_address(entity.value.strip()), ipaddress.IPv4Address)
    except ValueError:
        return False


def query_name(ip: str, zone: str) -> str:
    return ".".join(reversed(ip.split("."))) + "." + zone


@dataclass
class Verdict:
    listed: list[tuple[str, str, str]] = field(default_factory=list)  # (meaning, severity, answer)
    refused: str | None = None


def read_answer(bl: Blocklist, answers: list[str]) -> Verdict:
    out = Verdict()
    for raw in answers:
        try:
            addr = ipaddress.IPv4Address(raw.strip())
        except ValueError:
            continue
        if addr not in ipaddress.IPv4Network("127.0.0.0/8"):
            continue  # a resolver that rewrites unknown names, not a listing
        octets = addr.packed
        if octets[1] == 255 and octets[2] == 255:
            out.refused = REFUSED.get(octets[3], "it refused the query")
            continue
        meaning, severity = bl.codes.get(octets[3], bl.default)
        if (meaning, severity, str(addr)) not in out.listed:
            out.listed.append((meaning, severity, str(addr)))
    return out


@register(
    "dnsbl",
    "Spam and abuse blocklists",
    {"ip"},
    "Whether the address is on Spamhaus ZEN, SpamCop, PSBL, Mailspike or DroneBL (DNS blocklists)",
    when=_ipv4,
)
async def dnsbl(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    answers = await asyncio.gather(*(ctx.dns.query(query_name(ip, bl.zone), "A") for bl in BLOCKLISTS), return_exceptions=True)
    findings = []
    on: list[str] = []
    notes: list[str] = []
    failed = answered = 0
    for bl, answer in zip(BLOCKLISTS, answers, strict=True):
        if isinstance(answer, DnsError):
            failed += 1
            continue
        if isinstance(answer, BaseException):
            raise answer
        verdict = read_answer(bl, answer)
        if verdict.refused and not verdict.listed:
            notes.append(f"{bl.name} gave no answer because {verdict.refused}")
            continue
        answered += 1
        if any(severity != "info" for _, severity, _ in verdict.listed):
            on.append(bl.name)
        for meaning, severity, code in verdict.listed:
            findings.append(finding(f"Listed on {bl.name}", f"{meaning} ({code})", severity, bl.name))
    if failed == len(BLOCKLISTS):
        raise SourceError("None of the blocklists could be asked; DNS lookups are failing")
    if failed:
        notes.append(f"{plural(failed, 'list')} could not be checked")
    out = Result()
    if findings:
        out.annotate(entity, findings=findings, props={"blocklists": ", ".join(on)})
    elif answered:
        notes.insert(0, "Not on the one list that answered" if answered == 1 else f"Not on any of the {answered} lists that answered")
    out.note = "; ".join(notes) or None
    return out
