"""What the keyed sources share. Registers no source of its own.

- Service: one key-based service, with the request rate it allows.
- Lookup: one source run against one service. It waits its turn under the service's rate
  limit (shared by every run of the engine), keeps within the source's time budget, and
  turns the service's answers into the errors the run shows: a refused key, "limited"
  for HTTP 429 (and no more requests until the service's Retry-After has passed), and
  so on. Requests never follow a redirect off the service's own site, so a key sent in a
  header cannot be handed to another host.
- A per-run cap for services whose free plans allow a few lookups a month, so one deep
  search cannot spend a month's quota on results nobody asked about.
- Builders for the entity shapes several of these sources report, written the way the
  keyless sources write them (certificates come from net_common.py, so a serial is the same
  lowercase hex; an AS number is "AS64500"), so the same thing found two ways lands on one node.

Nothing here logs: a key can be in a request's query string, so no URL is ever written
anywhere, and messages never repeat what was sent.
"""
from __future__ import annotations

import asyncio
import contextlib
import html
import math
import re
import time
import weakref
from collections.abc import Callable, Iterable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from ...hosts import is_domain, public_ip
from ...net import Fetched, same_site
from ...registry import Ctx, SourceError, SourceLimited, SourceSkipped
from ...types import Entity, Finding, TimePoint, asn_value
from .._util import finding, iso_time, read_json, text_of
from ..net_common import certificate_entity  # noqa: F401  the keyless certificate sources' own, shared here
from ..net_common import serial_value as _hex_serial

# The runner gives a source max(MIN_BUDGET, budget * timeout) seconds (engine/runner.py).
MIN_BUDGET = 15.0
# Longest a 429's Retry-After is honoured for before the message just says "later".
MAX_COOLDOWN = 24 * 3600.0
DEFAULT_COOLDOWN = 60.0
# Keyed APIs answer with whole records (Shodan's banners carry each web page, VirusTotal's file
# reports every engine's verdict), so their answers may be larger than the engine's usual cap.
MAX_ANSWER = 4 * 1024 * 1024


@dataclass(frozen=True)
class Service:
    key: str  # the credentials.KEYS name; also names the rate gate the service's sources share
    name: str  # as messages show it: "VirusTotal"
    per: int  # at most this many requests ...
    window: float  # ... in any window of this many seconds
    rate: str  # the limit in words, for messages: "4 lookups a minute"

    @property
    def refused(self) -> str:
        return f"{self.name} refused the key. Check it in Settings > API keys."


# ---------------------------------------------------------------- rate gate
def _wait_words(seconds: float) -> str:
    if seconds <= 90:
        return f"in {max(1, math.ceil(seconds))} seconds"
    if seconds <= 90 * 60:
        return f"in {math.ceil(seconds / 60)} minutes"
    return "later"


class Gate:
    """Spaces out the requests to one service: at most per in any window seconds, for every
    run of the engine together. A 429 closes the gate until the service's Retry-After."""

    def __init__(self, per: int, window: float):
        self.per = max(1, per)
        self.window = window
        self._starts: list[float] = []  # reserved start times, never decreasing
        self._sent: list[float] = []  # when the last requests really went out
        self.closed_until = 0.0

    def next_start(self, now: float) -> float:
        start = now
        for times in (self._starts, self._sent):
            if times:
                start = max(start, times[-1])
            if len(times) >= self.per:
                start = max(start, times[-self.per] + self.window)
        return start

    def close_for(self, seconds: float) -> None:
        self.closed_until = max(self.closed_until, time.monotonic() + seconds)

    async def turn(
        self,
        svc: Service,
        max_wait: float,
        idle: Callable[[], AbstractAsyncContextManager[None]] = contextlib.nullcontext,
    ) -> None:
        """Wait for this request's turn, or SourceLimited when it cannot come in time.

        The turn is reserved before anything awaits, so requests that wait at the same time get
        one each, and a refusal comes at once. The wait itself runs inside idle() (the run slot
        is given back); getting the slot back can take a while, so the spacing is checked again
        against the requests really sent before this one goes.
        """
        now = time.monotonic()
        ends = now + max(0.0, max_wait)
        self._check_closed(svc, now)
        start = self.next_start(now)
        if start > ends:
            raise self._refusal(svc, start - now)
        self._starts.append(start)
        del self._starts[: -self.per]
        while start > now:
            async with idle():
                await asyncio.sleep(start - now)
            now = time.monotonic()
            self._check_closed(svc, now)
            start = self._spaced(now)
            if start > ends:
                raise self._refusal(svc, start - now)
        self._sent.append(now)
        del self._sent[: -self.per]

    def _spaced(self, now: float) -> float:
        if len(self._sent) >= self.per:
            return max(now, self._sent[-self.per] + self.window)
        return now

    def _refusal(self, svc: Service, wait: float) -> SourceLimited:
        return SourceLimited(
            f"{svc.name} allows {svc.rate} with this key, so this lookup was left out to stay "
            f"within it. Try again {_wait_words(wait)}."
        )

    def _check_closed(self, svc: Service, now: float) -> None:
        if self.closed_until > now:
            raise SourceLimited(f"{svc.name} is rate limiting this key; try again {_wait_words(self.closed_until - now)}")


# one set per event loop: shared by every run of the engine, never across loops (tests)
_GATES: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, Gate]] = weakref.WeakKeyDictionary()


def gate(svc: Service) -> Gate:
    table = _GATES.setdefault(asyncio.get_running_loop(), {})
    g = table.get(svc.key)
    if g is None or (g.per, g.window) != (svc.per, svc.window):
        g = table[svc.key] = Gate(svc.per, svc.window)
    return g


def retry_after(res: Fetched) -> float:
    raw = (res.headers.get("retry-after") or "").strip()
    if digits(raw) and len(raw) <= 30:
        return min(float(raw), MAX_COOLDOWN)
    at = iso_time(raw) if raw else None
    if at and len(at) > 10:
        seconds = datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp() - time.time()
        return min(max(seconds, 1.0), MAX_COOLDOWN)
    return DEFAULT_COOLDOWN


# ---------------------------------------------------------------- per-run quota
# lookups made so far, per run (a run has one Net) and source
_SPENT: weakref.WeakKeyDictionary[Any, dict[str, int]] = weakref.WeakKeyDictionary()


@dataclass(frozen=True)
class Quota:
    """A per-run cap for a source: at most limit lookups in one search."""

    source_id: str
    limit: int
    noun: str
    nouns: str


def _spent(ctx: Ctx) -> dict[str, int] | None:
    try:
        return _SPENT.setdefault(ctx.net, {})
    except TypeError:  # a context without a real Net (some tests): nothing to count against
        return None


def spend(ctx: Ctx, source_id: str, svc: Service, limit: int, noun: str, nouns: str) -> None:
    """Refuse with SourceSkipped once this run has made limit lookups with the source.

    For services whose free plans allow a few lookups a month. The entity the person searched
    or expanded is always looked up: its sources are scheduled first in a run. Only a request
    that is actually sent counts: Lookup.get() counts it once the rate gate lets it through, so
    a lookup refused as "limited" leaves the quota as it was.
    """
    spent = _spent(ctx)
    if spent is not None and spent.get(source_id, 0) >= limit:
        raise SourceSkipped(
            f"Left out to save your {svc.name} quota: one search looks up {limit} {nouns if limit != 1 else noun} at "
            f"most with this source. Expand this {noun} to look it up."
        )


def _count(ctx: Ctx, source_id: str) -> None:
    spent = _spent(ctx)
    if spent is not None:
        spent[source_id] = spent.get(source_id, 0) + 1


# ---------------------------------------------------------------- one lookup
class Lookup:
    """One source run against one service: rate gate, time budget and status handling."""

    def __init__(self, ctx: Ctx, svc: Service, budget: float, requests: int = 1, quota: Quota | None = None):
        self.ctx = ctx
        self.svc = svc
        self.ends = time.monotonic() + max(MIN_BUDGET, budget * ctx.settings.timeout)
        self.left = max(1, requests)  # requests still to make, the next one included
        self.quota = quota  # counted once, when the first request goes out

    async def get(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        accept: str = "application/json",
        max_bytes: int = MAX_ANSWER,
    ) -> Fetched:
        """GET url once its turn comes. Redirects are only followed within the service's own site."""
        reserve = self.left * self.ctx.net.deadline
        if self.quota is not None:
            q = self.quota
            spend(self.ctx, q.source_id, self.svc, q.limit, q.noun, q.nouns)
        await gate(self.svc).turn(self.svc, self.ends - time.monotonic() - reserve, self.ctx.idle)
        if self.quota is not None:
            # checked again: other lookups in this run may have used the last one while this one waited
            q, self.quota = self.quota, None
            spend(self.ctx, q.source_id, self.svc, q.limit, q.noun, q.nouns)
            _count(self.ctx, q.source_id)
        self.left = max(1, self.left - 1)
        host = httpx.URL(url).host
        return await self.ctx.net.get(
            url, params=params, headers={"Accept": accept, **(headers or {})}, policy=same_site(host), max_bytes=max_bytes
        )

    def check(self, res: Fetched, missing: tuple[int, ...] = (404,)) -> bool:
        """True for a usable answer, False for "nothing here" (missing); otherwise the right error."""
        if res.status in missing:
            return False
        if res.ok:
            return True
        if res.status in (401, 403):
            raise SourceError(self.svc.refused)
        if res.status == 429:
            self.limited(res)
        if res.status in (301, 302, 303, 307, 308):
            raise SourceError(f"{self.svc.name} answered with a redirect to another site, which Vantage does not follow")
        if res.status >= 500:
            raise SourceError(f"{self.svc.name} is having trouble right now (HTTP {res.status})")
        raise SourceError(f"{self.svc.name} answered HTTP {res.status}")

    def limited(self, res: Fetched | None = None, message: str | None = None, seconds: float | None = None) -> None:
        """Close the service's gate for its Retry-After and raise SourceLimited."""
        wait = seconds if seconds is not None else (retry_after(res) if res is not None else DEFAULT_COOLDOWN)
        gate(self.svc).close_for(wait)
        raise SourceLimited(message or f"{self.svc.name} is rate limiting this key; try again {_wait_words(wait)}")

    def json(self, res: Fetched, missing: tuple[int, ...] = (404,)) -> Any | None:
        """The parsed body of a usable answer, None for "nothing here"."""
        if not self.check(res, missing):
            return None
        return read_json(res, self.svc.name)


# ---------------------------------------------------------------- small parsers
def obj(value: Any) -> dict[str, Any]:
    """value when it is a JSON object, else an empty one: for reading nested answers safely."""
    return value if isinstance(value, dict) else {}


def number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def digits(text: str) -> bool:
    """True for a plain run of 0-9. str.isdigit() also accepts characters such as '²' that int() refuses."""
    return text.isascii() and text.isdigit()


def whole(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and digits(value.strip()) and len(value.strip()) <= 30:
        return int(value.strip())
    return None


# More than any real service counts (engines, reports, breaches, records); anything larger is a broken answer.
MAX_COUNT = 10**9


def tally(value: Any) -> int | None:
    """A count from an answer: a whole number from 0 to MAX_COUNT, else None."""
    n = whole(value)
    return n if n is not None and 0 <= n <= MAX_COUNT else None


def percent(value: Any) -> int | None:
    """A score out of 100 from an answer, else None."""
    n = whole(value)
    return n if n is not None and 0 <= n <= 100 else None


def strings(value: Any, limit: int = 50, size: int = 200) -> list[str]:
    """The non-empty strings in a list, trimmed, without duplicates."""
    out: list[str] = []
    if not isinstance(value, list):
        return out
    for item in value:
        text = text_of(item, size) if isinstance(item, (str, int, float)) and not isinstance(item, bool) else None
        if text and text not in out:
            out.append(text)
        if len(out) >= limit:
            break
    return out


_TAGS = re.compile(r"<[^>]{0,500}>")


def plain_text(value: Any, limit: int = 300) -> str | None:
    """Text from a snippet of HTML (a breach description), one line, cut at limit."""
    if not isinstance(value, str):
        return None
    return text_of(html.unescape(_TAGS.sub(" ", value)), limit)


def day(value: Any, unit: str = "s") -> str | None:
    at = iso_time(value, unit)
    return at[:10] if at else None


def count(n: int) -> str:
    return f"{n:,}"


# ---------------------------------------------------------------- entities
def domain_entity(name: Any, *, method: str, confidence: str = "confirmed", times: Iterable[TimePoint] = ()) -> Entity | None:
    if not isinstance(name, str):
        return None
    host = name.strip().lower().rstrip(".")
    if host.startswith("*."):
        host = host[2:]
    if not is_domain(host):
        return None
    return Entity(type="domain", value=host, label=host, confidence=confidence, method=method, times=list(times))  # type: ignore[arg-type]


def ip_entity(raw: Any, *, method: str, confidence: str = "confirmed", props: dict[str, Any] | None = None, times: Iterable[TimePoint] = ()) -> Entity | None:
    """An IP address entity, for public addresses only."""
    ip = public_ip(str(raw)) if isinstance(raw, str) else None
    if ip is None:
        return None
    value = str(ip)
    return Entity(type="ip", value=value, label=value, props=dict(props or {}), confidence=confidence, method=method, times=list(times))  # type: ignore[arg-type]


def asn_entity(raw: Any, *, holder: str | None, method: str, confidence: str = "confirmed", country: str | None = None) -> Entity | None:
    value = asn_value(raw, bare=True) if isinstance(raw, (int, str)) else None
    if value is None:
        return None
    return Entity(
        type="asn",
        value=value,
        label=f"{value} ({holder})" if holder else value,
        props={"holder": holder, "country": country},
        confidence=confidence,  # type: ignore[arg-type]
        method=method,
        url=f"https://stat.ripe.net/{value}",
    )


def serial_value(raw: Any, decimal: bool = False) -> str | None:
    """A certificate serial as net_common writes it (lowercase hex, no separators, no leading
    zeros). decimal=True reads a string of digits as a decimal number, as Censys writes them."""
    if decimal and isinstance(raw, str):
        text = raw.strip()
        if digits(text) and len(text) <= 100:
            return format(int(text), "x")
    return _hex_serial(raw)


_SHA256 = re.compile(r"[0-9a-f]{64}")


def sha256_hex(value: Any) -> str | None:
    """A SHA-256 fingerprint in lowercase hex, or None when value is not one."""
    if not isinstance(value, str):
        return None
    text = value.strip().replace(":", "").lower()
    return text if _SHA256.fullmatch(text) else None


def service_value(ip: str, port: int, transport: str) -> str:
    """The value of a service entity for one open port, the same from every scanner, so
    Shodan's and Censys's reports of one port land on one node."""
    host = f"[{ip}]" if ":" in ip else ip
    return f"{host}:{port}/{transport.lower()}"


def cvss_severity(score: float | None) -> str:
    if score is None:
        return "high"
    if score >= 9.0:
        return "critical"
    if score >= 7.0:
        return "high"
    if score >= 4.0:
        return "medium"
    return "low"


@dataclass(frozen=True)
class Vuln:
    id: str
    cvss: float | None = None
    verified: bool = False


_CVE = re.compile(r"CVE-\d{4}-\d{4,7}", re.IGNORECASE)


def vuln_findings(vulns: Iterable[Vuln], source: str, cap: int = 15) -> list[Finding]:
    """One finding per vulnerability, worst first, with a closing count past cap."""
    ranked = sorted(vulns, key=lambda v: (-(v.cvss or 0.0), v.id))
    out = []
    for v in ranked[:cap]:
        score = f" (CVSS {v.cvss:g})" if v.cvss is not None else ""
        label = "Vulnerability (verified)" if v.verified else "Possible vulnerability (version based)"
        out.append(finding(label, f"{v.id}{score}", cvss_severity(v.cvss), source))
    if len(ranked) > cap:
        worst = cvss_severity(ranked[cap].cvss)
        out.append(finding("More possible vulnerabilities", f"{len(ranked) - cap} more listed by {source}", worst, source))
    return out


def is_cve(text: str) -> bool:
    return bool(_CVE.fullmatch(text.strip()))


def detection_finding(stats: Any, kind: str, source: str, flagged_by: list[str]) -> Finding | None:
    """A finding for an antivirus verdict ({"malicious": n, "suspicious": n, ...}), or None when clean."""
    if not isinstance(stats, dict):
        return None
    counts = {k: tally(v) or 0 for k, v in stats.items() if isinstance(k, str)}
    malicious, suspicious = counts.get("malicious", 0), counts.get("suspicious", 0)
    total = sum(counts.values())
    if not malicious and not suspicious:
        return None
    if malicious >= 5:
        severity = "high"
    elif malicious >= 2:
        severity = "medium"
    else:
        severity = "low"
    parts = []
    if malicious:
        parts.append(f"{malicious} of {total} engines flag this {kind} as malicious")
    if suspicious:
        parts.append(f"{suspicious} as suspicious")
    value = ", ".join(parts)
    if flagged_by:
        value += f" ({', '.join(flagged_by[:6])}{' and others' if len(flagged_by) > 6 else ''})"
    return finding("Flagged by antivirus engines", value, severity, source)
