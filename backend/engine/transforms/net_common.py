"""Pieces the network sources (net_*.py, domain.py) share. Registers no source of its own.

- one fetch of a site's home page per run, however many sources read it
- a pacer that spaces out requests to services that ask for it
- DNS record types the engine's resolver does not ask DNS-over-HTTPS for itself
- certificate entities (value = serial, see CONTRACTS_2_1.md) and a small DER reader
- MurmurHash3, for Shodan-style favicon hashes
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import re
import time
import weakref
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, TypeVar

from .. import resolver as resolver_mod
from ..hosts import host_of, is_domain, registrable_domain, within
from ..net import BadResponse, Fetched, FetchError, Net
from ..registry import Ctx, SourceLimited
from ..resolver import DnsError
from ..types import Entity, TimePoint
from ._util import text_of

T = TypeVar("T")

HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"


# ---------------------------------------------------------------- once per run
# A run has one Net, so answers kept on it live exactly as long as the run. They are kept on
# the Net itself rather than in a table keyed by it: the shared work refers back to the run's
# Net, and a module-level table would then keep every run's answers alive for good.
_SHARED = "_vantage_shared_answers"


def _settle(fut: asyncio.Future[Any]) -> None:
    # read the outcome so an answer nobody waited for is not reported as lost
    if not fut.cancelled():
        fut.exception()


async def once_per_run(ctx: Ctx, key: Any, factory: Callable[[], Awaitable[T]]) -> T:
    """factory()'s answer, computed once per run for key and shared by every caller.

    Callers that give up (a source that runs out of time) do not cancel the shared work,
    so the others still get it. Errors are shared too.
    """
    per_run: dict[Any, asyncio.Future[Any]] = vars(ctx.net).setdefault(_SHARED, {})
    fut = per_run.get(key)
    if fut is None:
        fut = asyncio.ensure_future(factory())
        fut.add_done_callback(_settle)
        per_run[key] = fut
    return await asyncio.shield(fut)


# Services that said "enough" during a run (a 429, a used-up daily quota). Kept on the run's
# Net like the shared answers, so the rest of the run does not ask them again.
_LIMITED = "_vantage_limited_services"


def limited(ctx: Ctx, service: str, message: str) -> SourceLimited:
    """Remember for the rest of the run that service is limiting this machine; raise what this returns."""
    vars(ctx.net).setdefault(_LIMITED, {})[service] = message
    return SourceLimited(message)


def check_not_limited(ctx: Ctx, service: str) -> None:
    """SourceLimited, without asking, when service already said stop earlier in this run."""
    message = vars(ctx.net).get(_LIMITED, {}).get(service)
    if message:
        raise SourceLimited(message)


async def homepage(ctx: Ctx, domain: str) -> Fetched:
    """The site's home page over HTTPS, fetched once per run for the Website, technology and
    favicon sources together. Redirects are followed to any public https address."""

    async def fetch() -> Fetched:
        return await ctx.net.get(f"https://{domain}/", headers={"Accept": HTML_ACCEPT})

    return await once_per_run(ctx, ("homepage", domain), fetch)


def lands_on_site(res: Fetched, domain: str) -> bool:
    """Did the request end up on domain's own site (after any redirects)?"""
    final = host_of(res.url) or domain
    return within(final, registrable_domain(domain))


# ---------------------------------------------------------------- pacing
class Pacer:
    """Spaces out the start of requests to one service: at most one every interval seconds."""

    def __init__(self, interval: float):
        self.interval = interval
        self._next = 0.0
        self._lock = asyncio.Lock()

    async def wait(self) -> None:
        async with self._lock:
            now = time.monotonic()
            if self._next > now:
                await asyncio.sleep(self._next - now)
                now = time.monotonic()
            self._next = now + self.interval


# one set per event loop: shared by every run of the engine, and never across loops (tests)
_PACERS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, Pacer]] = weakref.WeakKeyDictionary()


def pacer(name: str, interval: float) -> Pacer:
    loop = asyncio.get_running_loop()
    table = _PACERS.setdefault(loop, {})
    p = table.get(name)
    if p is None or p.interval != interval:
        p = table[name] = Pacer(interval)
    return p


# ---------------------------------------------------------------- dns
# Types the engine's DoH resolver may not map to a number yet. The system resolver
# (dnspython) takes any type by name, so this is only used while a proxy is set.
DNS_TYPE_CODES = {"A": 1, "NS": 2, "CNAME": 5, "SOA": 6, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28, "DS": 43, "DNSKEY": 48, "CAA": 257}


async def dns_query(ctx: Ctx, name: str, rtype: str) -> list[str]:
    """Records of rtype for name in presentation format, through the engine's resolver.

    While a proxy is set the engine resolves over DNS-over-HTTPS; for record types its
    resolver does not know, the same DoH service is asked here, through the same client.
    """
    known = getattr(resolver_mod, "_RTYPE_CODES", {})
    if isinstance(ctx.dns, resolver_mod.DohResolver) and rtype not in known:
        return await _doh(ctx.net, name, rtype)
    return await ctx.dns.query(name, rtype)


async def _doh(net: Net, name: str, rtype: str) -> list[str]:
    code = DNS_TYPE_CODES[rtype]
    try:
        res, data = await net.get_json(
            resolver_mod.DOH_URL, params={"name": name, "type": rtype}, headers={"Accept": "application/dns-json"}
        )
    except (FetchError, BadResponse) as exc:
        raise DnsError(f"DNS-over-HTTPS lookup for {name} failed: {exc}") from None
    if not isinstance(data, dict):
        raise DnsError(f"DNS-over-HTTPS answered {res.status} for {name}")
    status = data.get("Status")
    if status == 3:
        return []
    if status != 0:
        raise DnsError(f"DNS lookup for {name} failed (rcode {status})")
    out = []
    for row in data.get("Answer") or []:
        if isinstance(row, dict) and row.get("type") == code and isinstance(row.get("data"), str):
            text = row["data"].strip()
            out.append(caa_text(text) if rtype == "CAA" else text.rstrip("."))
    return out


_GENERIC = re.compile(r"\\#\s+(\d+)\s*([0-9a-fA-F\s]*)")


def caa_text(data: str) -> str:
    """A CAA record as 'flags tag "value"', also from the RFC 3597 form (\\# 19 00 05 69 73 ...)
    that some DoH services send for it."""
    m = _GENERIC.fullmatch(data.strip())
    if not m:
        return data.strip()
    try:
        raw = bytes.fromhex("".join(m.group(2).split()))
    except ValueError:
        return data.strip()
    if len(raw) < 2 or len(raw) < 2 + raw[1]:
        return data.strip()
    flags, tag_len = raw[0], raw[1]
    tag = raw[2 : 2 + tag_len].decode("ascii", errors="replace")
    value = raw[2 + tag_len :].decode("utf-8", errors="replace")
    return f'{flags} {tag} "{value}"'


# ---------------------------------------------------------------- certificates
def serial_value(raw: Any) -> str | None:
    """A certificate serial as the contract writes it: lowercase hex, no separators, no leading
    zeros ("04:AB:0c" -> "4ab0c"). None when raw is not hex."""
    if raw is None:
        return None
    if isinstance(raw, int) and not isinstance(raw, bool):
        return format(raw, "x") if raw >= 0 else None
    text = re.sub(r"[\s:]", "", str(raw)).lower()
    if not text or len(text) > 80 or not re.fullmatch(r"[0-9a-f]+", text):
        return None
    return text.lstrip("0") or "0"


def der_serial(serial: str) -> str:
    """A serial (contract form) as DER stores it, which is what crt.sh searches: whole bytes, and
    a zero byte in front when the top bit is set ("8fed..." -> "008fed...")."""
    whole = serial if len(serial) % 2 == 0 else "0" + serial
    return "00" + whole if int(whole[0], 16) >= 8 else whole


def crtsh_serial_url(serial: str) -> str:
    return f"https://crt.sh/?serial={der_serial(serial)}"


def san_name(raw: str) -> str | None:
    """A DNS name from a certificate's names, without a leading wildcard label."""
    name = raw.strip().lower().rstrip(".")
    if name.startswith("*."):
        name = name[2:]
    return name if is_domain(name) else None


def certificate_entity(
    *,
    serial: str,
    common_name: str | None,
    issuer: str | None,
    names: list[str],
    valid_from: str | None,
    valid_until: str | None,
    fingerprint: str | None,
    log: str,
    method: str,
    url: str | None = None,
) -> Entity:
    """A certificate node (CONTRACTS_2_1.md section 1): one per serial, whoever reports it."""
    issued = (valid_from or "")[:10]
    shown = common_name or (names[0] if names else None)
    label = f"{shown} (issued {issued})" if shown and issued else (shown or serial)
    times = []
    if valid_from:
        times.append(TimePoint("Certificate issued", valid_from))
    if valid_until:
        times.append(TimePoint("Certificate expires", valid_until))
    return Entity(
        type="certificate",
        value=serial,
        label=label,
        props={
            "subject": common_name,
            "issuer": issuer,
            "names": ", ".join(names[:40]) + (f" and {len(names) - 40} more" if len(names) > 40 else ""),
            "valid_from": valid_from[:10] if valid_from else None,
            "valid_until": valid_until[:10] if valid_until else None,
            "fingerprint": fingerprint,
            "log": log,
        },
        times=times,
        confidence="confirmed",
        method=method,
        url=url or crtsh_serial_url(serial),
    )


_DN_PART = re.compile(r"(?:^|,)\s*(CN|O)\s*=\s*(\"[^\"]*\"|[^,]*)")


def issuer_from_dn(dn: str | None) -> str | None:
    """The issuing organisation (or its common name) from a DN like "C=US, O=Let's Encrypt, CN=R3"."""
    if not dn:
        return None
    parts = {k: v.strip().strip('"') for k, v in _DN_PART.findall(dn)}
    return text_of(parts.get("O") or parts.get("CN") or dn, 120)


# A DER reader just big enough for what a certificate's first fields hold.
class DerError(ValueError):
    pass


def _tlv(data: bytes, i: int) -> tuple[int, int, int]:
    """(tag, start of contents, end of contents) of the element at i."""
    if i + 2 > len(data):
        raise DerError("truncated")
    tag = data[i]
    length = data[i + 1]
    i += 2
    if length & 0x80:
        n = length & 0x7F
        if n == 0 or n > 4 or i + n > len(data):
            raise DerError("bad length")
        length = int.from_bytes(data[i : i + n], "big")
        i += n
    end = i + length
    if end > len(data):
        raise DerError("truncated")
    return tag, i, end


def _children(data: bytes, start: int, end: int) -> list[tuple[int, int, int]]:
    out = []
    i = start
    while i < end:
        tag, s, e = _tlv(data, i)
        out.append((tag, s, e))
        i = e
    return out


_OID_CN = bytes.fromhex("550403")
_OID_O = bytes.fromhex("55040a")


def _name_attr(data: bytes, start: int, end: int, oid: bytes) -> str | None:
    for set_tag, s, e in _children(data, start, end):
        if set_tag != 0x31:
            continue
        for seq_tag, s2, e2 in _children(data, s, e):
            if seq_tag != 0x30:
                continue
            parts = _children(data, s2, e2)
            if len(parts) >= 2 and parts[0][0] == 0x06 and data[parts[0][1] : parts[0][2]] == oid:
                _, vs, ve = parts[1]
                raw = data[vs:ve]
                codec = "utf-16-be" if parts[1][0] == 0x1E else "utf-8"
                return raw.decode(codec, errors="replace")
    return None


def _der_time(data: bytes, tag: int, s: int, e: int) -> str | None:
    text = data[s:e].decode("ascii", errors="replace").rstrip("Z")
    try:
        if tag == 0x17:  # UTCTime, YYMMDDHHMMSS
            dt = datetime.strptime(text[:12], "%y%m%d%H%M%S")
        elif tag == 0x18:  # GeneralizedTime
            dt = datetime.strptime(text[:14], "%Y%m%d%H%M%S")
        else:
            return None
    except ValueError:
        return None
    return dt.replace(tzinfo=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class DerCert:
    serial: str
    subject_cn: str | None
    issuer: str | None
    valid_from: str | None
    valid_until: str | None


def read_der_certificate(der: bytes) -> DerCert:
    """Serial, subject common name, issuer and validity from an X.509 certificate in DER."""
    tag, s, e = _tlv(der, 0)
    if tag != 0x30:
        raise DerError("not a certificate")
    tbs_tag, ts, te = _tlv(der, s)
    if tbs_tag != 0x30:
        raise DerError("not a certificate")
    fields = _children(der, ts, te)
    if fields and fields[0][0] == 0xA0:  # [0] version
        fields = fields[1:]
    if len(fields) < 5 or fields[0][0] != 0x02:
        raise DerError("no serial number")
    _, ss, se = fields[0]
    serial = serial_value(der[ss:se].hex())
    if serial is None:
        raise DerError("no serial number")
    issuer = subject = None
    valid_from = valid_until = None
    if fields[2][0] == 0x30:
        issuer = _name_attr(der, fields[2][1], fields[2][2], _OID_O) or _name_attr(der, fields[2][1], fields[2][2], _OID_CN)
    if fields[3][0] == 0x30:
        times = _children(der, fields[3][1], fields[3][2])
        if len(times) == 2:
            valid_from = _der_time(der, *times[0])
            valid_until = _der_time(der, *times[1])
    if fields[4][0] == 0x30:
        subject = _name_attr(der, fields[4][1], fields[4][2], _OID_CN)
    return DerCert(serial=serial, subject_cn=text_of(subject, 200), issuer=text_of(issuer, 120), valid_from=valid_from, valid_until=valid_until)


def der_from_base64(text: Any) -> bytes | None:
    if not isinstance(text, str) or not text:
        return None
    try:
        return base64.b64decode(text, validate=False)
    except (binascii.Error, ValueError):
        return None


# ---------------------------------------------------------------- murmurhash3
def murmur3_32(data: bytes, seed: int = 0) -> int:
    """MurmurHash3 x86 32-bit as a signed int: what Python's mmh3.hash() returns."""
    c1, c2, mask = 0xCC9E2D51, 0x1B873593, 0xFFFFFFFF
    h = seed & mask
    n = len(data)
    whole = n - n % 4
    for i in range(0, whole, 4):
        k = int.from_bytes(data[i : i + 4], "little")
        k = (k * c1) & mask
        k = ((k << 15) | (k >> 17)) & mask
        k = (k * c2) & mask
        h ^= k
        h = ((h << 13) | (h >> 19)) & mask
        h = (h * 5 + 0xE6546B64) & mask
    tail = data[whole:]
    k = 0
    if len(tail) == 3:
        k ^= tail[2] << 16
    if len(tail) >= 2:
        k ^= tail[1] << 8
    if tail:
        k ^= tail[0]
        k = (k * c1) & mask
        k = ((k << 15) | (k >> 17)) & mask
        k = (k * c2) & mask
        h ^= k
    h ^= n
    h ^= h >> 16
    h = (h * 0x85EBCA6B) & mask
    h ^= h >> 13
    h = (h * 0xC2B2AE35) & mask
    h ^= h >> 16
    return h - 0x1_0000_0000 if h & 0x8000_0000 else h


def favicon_hash(body: bytes) -> int:
    """Shodan's http.favicon.hash: MurmurHash3 of the icon's base64 with a newline every 76 characters."""
    return murmur3_32(base64.encodebytes(body))

