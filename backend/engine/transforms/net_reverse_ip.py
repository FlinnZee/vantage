"""Reverse IP: other domains whose DNS points at the same address (HackerTarget's free tier)."""
from __future__ import annotations

import ipaddress

from ..hosts import is_domain
from ..registry import Ctx, Result, register
from ..types import Entity
from ._util import finding
from .domain import hackertarget_text
from .ip import require_public

MAX_DOMAINS = 40
# More names than this on one address is shared hosting or a CDN: the names are most likely
# unrelated to each other, so they are kept as leads rather than results.
SHARED_HOSTING = 25


def _ipv4(entity: Entity) -> bool:
    try:
        return isinstance(ipaddress.ip_address(entity.value.strip()), ipaddress.IPv4Address)
    except ValueError:
        return False


def parse_reverse_ip(text: str) -> list[str]:
    names: dict[str, None] = {}  # a dict keeps the answer's order and looks up in constant time
    for line in text.splitlines()[:20_000]:
        name = line.strip().lower().rstrip(".")
        if name and name not in names and is_domain(name):
            names[name] = None
    return list(names)


def reverse_ip_result(entity: Entity, names: list[str]) -> Result:
    out = Result()
    shared = len(names) > SHARED_HOSTING
    for name in names[:MAX_DOMAINS]:
        out.link(
            entity,
            Entity(
                type="domain",
                value=name,
                label=name,
                confidence="unverified" if shared else "likely",
                method="HackerTarget reverse IP (DNS data)",
            ),
            "hosts",
        )
    if shared:
        out.annotate(
            entity,
            findings=[
                finding(
                    "Shared hosting",
                    f"{len(names)} domains point at this address, so they are probably unrelated to each other",
                    "info",
                    "HackerTarget",
                )
            ],
            props={"domains_on_address": str(len(names))},
        )
    if len(names) > MAX_DOMAINS:
        out.note = f"Showing {MAX_DOMAINS} of {len(names)} domains"
    return out


@register(
    "reverse_ip",
    "Reverse IP",
    {"ip"},
    "Other domains hosted on the same address, from HackerTarget's free DNS data",
    when=_ipv4,
)
async def reverse_ip(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    text = await hackertarget_text(ctx, "reverseiplookup", ip)
    if text is None:
        return Result()
    return reverse_ip_result(entity, parse_reverse_ip(text))
