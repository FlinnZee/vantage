"""Host name helpers shared by the transforms."""
from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlsplit

from .detect import validate

# Second-level suffixes under which people register names (example.co.uk), so
# that registrable_domain() keeps three labels for them. Not the whole Public
# Suffix List: only the ICANN suffixes that come up often, which is enough to
# decide where RDAP, certificate and subdomain lookups should be pointed.
_MULTI_PART_SUFFIXES = frozenset(
    """
    co.uk org.uk ac.uk gov.uk me.uk ltd.uk plc.uk net.uk sch.uk nhs.uk
    com.au net.au org.au edu.au gov.au id.au
    co.nz org.nz net.nz govt.nz ac.nz
    co.jp ne.jp or.jp ac.jp go.jp
    co.kr or.kr ne.kr
    com.br net.br org.br gov.br
    com.cn net.cn org.cn gov.cn edu.cn
    com.hk com.tw com.sg com.my com.ph com.vn com.pk com.bd com.np com.lk org.lk edu.lk gov.lk
    co.in net.in org.in gov.in ac.in
    co.id or.id ac.id
    co.th in.th ac.th
    co.za org.za gov.za
    com.mx com.ar com.co com.pe com.ve com.uy com.ec
    com.tr com.sa com.eg com.ng com.ua com.gh co.ke co.il org.il ac.il
    """.split()
)


def is_domain(value: str) -> bool:
    return validate("domain", value) is None


def registrable_domain(host: str) -> str:
    """example.com for www.example.com, example.co.uk for a.b.example.co.uk."""
    labels = host.lower().rstrip(".").split(".")
    if len(labels) <= 2:
        return ".".join(labels)
    if ".".join(labels[-2:]) in _MULTI_PART_SUFFIXES:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:])


def is_registrable(host: str) -> bool:
    h = host.lower().rstrip(".")
    return registrable_domain(h) == h


def within(host: str, base: str) -> bool:
    """host is base itself or a subdomain of it (dot boundary, so evilbase.com is not)."""
    h = host.lower().rstrip(".")
    b = base.lower().rstrip(".")
    return h == b or h.endswith("." + b)


# On IPv6-only networks DNS64 answers 64:ff9b::a.b.c.d for every IPv4-only
# site and the NAT64 gateway delivers it to a.b.c.d, so that prefix is judged by
# the IPv4 address it carries (Python calls the whole prefix global).
_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")
# Local-use NAT64 (where the IPv4 part sits depends on the operator), and the
# deprecated IPv4-translated, IPv4-compatible and 6to4 forms: no public service
# needs them, and a gateway could still turn them into a private IPv4 address.
_NEVER_PUBLIC_V6 = tuple(
    ipaddress.IPv6Network(net) for net in ("64:ff9b:1::/48", "::ffff:0:0:0/96", "::/96", "2002::/16")
)


def _ipv4_inside(ip: ipaddress.IPv6Address) -> ipaddress.IPv4Address | None:
    if ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    if ip in _NAT64:
        return ipaddress.IPv4Address(int(ip) & 0xFFFF_FFFF)
    return None


def is_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True when ip is reachable on the public internet; IPv4 carried in IPv6 is judged as IPv4."""
    if isinstance(ip, ipaddress.IPv6Address):
        inner = _ipv4_inside(ip)
        if inner is not None:
            ip = inner
        elif any(ip in net for net in _NEVER_PUBLIC_V6):
            return False
    return ip.is_global and not ip.is_multicast


def public_ip(value: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """The address when value is a public IP, else None. Scoped IPv6 addresses ("...%zone") are refused."""
    text = value.strip()
    if "%" in text:
        return None
    try:
        ip = ipaddress.ip_address(text)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address):
        inner = _ipv4_inside(ip)
        if inner is not None:
            ip = inner
    return ip if is_public_ip(ip) else None


def host_of(url: str) -> str | None:
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return None
    return host.lower().rstrip(".") if host else None


def http_url(value: str, limit: int = 500) -> str | None:
    """value when it is a plain http(s) URL with a host, else None."""
    text = value.strip()
    if not text or len(text) > limit or any(ord(c) < 0x21 for c in text):
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return None
    return text


_HOST_LIKE = re.compile(r"[a-z0-9.-]{1,253}", re.IGNORECASE)


def domain_from_url(value: str) -> str | None:
    """The host of a website field (with or without a scheme), when it is a real domain."""
    text = value.strip()
    if not text or len(text) > 500:
        return None
    if "://" not in text:
        text = "https://" + text
    host = host_of(text)
    if not host or not _HOST_LIKE.fullmatch(host) or not is_domain(host):
        return None
    return host
