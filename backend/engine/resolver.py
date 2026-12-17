"""DNS lookups.

Without a proxy, dnspython queries the system's resolvers from the engine's
small shared thread pool (see blocking.py).
When requests go through a proxy (the one set in Vantage or the system's),
lookups go over DNS-over-HTTPS through the same proxied client instead, so the
names being investigated never leave this machine in plain DNS.
"""
from __future__ import annotations

import asyncio
import logging
import threading
from typing import Protocol

from . import blocking
from .net import FetchError, Net

log = logging.getLogger("vantage.dns")

DOH_URL = "https://cloudflare-dns.com/dns-query"
_RTYPE_CODES = {"A": 1, "NS": 2, "CNAME": 5, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28}

_system_resolver = None
_system_lock = threading.Lock()


class DnsError(Exception):
    """The lookup itself failed (timeout, SERVFAIL...). An empty answer is not an error."""


class Resolver(Protocol):
    async def query(self, name: str, rtype: str) -> list[str]: ...

    async def ptr(self, ip: str) -> list[str]: ...


def reverse_name(ip: str) -> str:
    import dns.reversename

    return dns.reversename.from_address(ip).to_text().rstrip(".")


def _dnspython_resolver():
    global _system_resolver
    with _system_lock:
        if _system_resolver is None:
            import dns.resolver

            try:
                _system_resolver = dns.resolver.Resolver()
            except Exception:  # no usable system configuration (rare, but seen on locked-down machines)
                log.warning("no system DNS configuration, falling back to public resolvers")
                _system_resolver = dns.resolver.Resolver(configure=False)
                _system_resolver.nameservers = ["1.1.1.1", "8.8.8.8"]
        return _system_resolver


def _format_rdata(rtype: str, rdata) -> str:
    if rtype == "MX":
        return str(rdata.exchange).rstrip(".")
    if rtype == "TXT":
        return b"".join(rdata.strings).decode("utf-8", errors="replace")
    return str(rdata).rstrip(".")


class SystemResolver:
    def __init__(self, timeout: float):
        self._lifetime = max(2.0, min(timeout, 8.0))

    def _blocking(self, name: str, rtype: str) -> list[str]:
        import dns.exception
        import dns.resolver

        try:
            answer = _dnspython_resolver().resolve(name, rtype, lifetime=self._lifetime)
        except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
            return []
        except dns.exception.Timeout:
            raise DnsError(f"DNS lookup for {name} timed out") from None
        except dns.exception.DNSException as exc:
            raise DnsError(f"DNS lookup for {name} failed: {exc.__class__.__name__}") from None
        records = list(answer)
        if rtype == "MX":
            records.sort(key=lambda r: r.preference)
        return [_format_rdata(rtype, r) for r in records]

    async def query(self, name: str, rtype: str) -> list[str]:
        try:
            return await blocking.run_blocking(self._blocking, name, rtype, timeout=self._lifetime + 2.0)
        except asyncio.TimeoutError:
            raise DnsError(f"DNS lookup for {name} timed out") from None

    async def ptr(self, ip: str) -> list[str]:
        return await self.query(reverse_name(ip), "PTR")


def _parse_doh_data(rtype: str, data: str) -> str:
    data = data.strip()
    if rtype == "MX":
        parts = data.split(None, 1)
        return (parts[1] if len(parts) == 2 else data).rstrip(".")
    if rtype == "TXT":
        # "part one" "part two" -> part onepart two, the same as joining rdata strings
        chunks: list[str] = []
        buf: list[str] = []
        inside = False
        escaped = False
        for ch in data:
            if escaped:
                buf.append(ch)
                escaped = False
            elif ch == "\\" and inside:
                escaped = True
            elif ch == '"':
                if inside:
                    chunks.append("".join(buf))
                    buf = []
                inside = not inside
            elif inside:
                buf.append(ch)
        if not chunks and not inside:
            return data
        return "".join(chunks)
    return data.rstrip(".")


class DohResolver:
    def __init__(self, net: Net):
        self._net = net

    async def query(self, name: str, rtype: str) -> list[str]:
        code = _RTYPE_CODES[rtype]
        try:
            res, data = await self._net.get_json(
                DOH_URL,
                params={"name": name, "type": rtype},
                headers={"Accept": "application/dns-json"},
            )
        except FetchError as exc:
            raise DnsError(f"DNS-over-HTTPS lookup for {name} failed: {exc}") from None
        except Exception as exc:
            raise DnsError(f"DNS-over-HTTPS lookup for {name} failed: {exc}") from None
        if data is None or not isinstance(data, dict):
            raise DnsError(f"DNS-over-HTTPS answered {res.status} for {name}")
        status = data.get("Status")
        if status == 3:  # NXDOMAIN
            return []
        if status != 0:
            raise DnsError(f"DNS lookup for {name} failed (rcode {status})")
        rows = [a for a in data.get("Answer") or [] if isinstance(a, dict) and a.get("type") == code]
        if rtype == "MX":
            rows.sort(key=lambda a: _mx_pref(str(a.get("data", ""))))
        return [_parse_doh_data(rtype, str(a.get("data", ""))) for a in rows if a.get("data")]

    async def ptr(self, ip: str) -> list[str]:
        return await self.query(reverse_name(ip), "PTR")


def _mx_pref(data: str) -> int:
    head = data.split(None, 1)[0] if data.strip() else ""
    return int(head) if head.isdigit() else 0


def resolver_for(net: Net) -> Resolver:
    return DohResolver(net) if net.proxied else SystemResolver(net.settings.timeout)


def shutdown() -> None:
    blocking.shutdown()
