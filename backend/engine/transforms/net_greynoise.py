"""GreyNoise community API (keyless): is the address scanning the internet, or a known business service?"""
from __future__ import annotations

import ipaddress
from typing import Any

from ..registry import Ctx, Result, SourceError, register
from ..types import Entity, TimePoint
from ._util import finding, iso_time, read_json, text_of
from .ip import require_public
from .net_common import check_not_limited, limited

SOURCE = "GreyNoise"
API = "https://api.greynoise.io/v3/community/{ip}"
SEVERITY = {"malicious": "high", "suspicious": "medium", "unknown": "medium", "benign": "info"}


def _ipv4(entity: Entity) -> bool:
    try:
        return isinstance(ipaddress.ip_address(entity.value.strip()), ipaddress.IPv4Address)
    except ValueError:
        return False


def greynoise_result(entity: Entity, data: dict[str, Any]) -> Result:
    out = Result()
    noise = data.get("noise") is True
    riot = data.get("riot") is True
    if not noise and not riot:
        return out
    classification = (text_of(data.get("classification"), 20) or "unknown").lower()
    name = text_of(data.get("name"), 120)
    name = None if name and name.lower() == "unknown" else name
    last_seen = iso_time(data.get("last_seen"))
    link = text_of(data.get("link"), 200)
    findings = []
    if noise:
        who = f" ({name})" if name else ""
        findings.append(
            finding(
                "Scans the internet",
                f"GreyNoise has seen this address scanning the internet{who}; classified {classification}",
                SEVERITY.get(classification, "medium"),
                SOURCE,
            )
        )
    if riot:
        findings.append(
            finding(
                "Known business service",
                f"{name or 'A common business service'}: traffic from it is usually expected, not an attack",
                "info",
                SOURCE,
            )
        )
    out.annotate(
        entity,
        findings=findings,
        props={
            "scanning": classification if noise else None,
            "scanner_name": name if noise else None,
            "business_service": (name or "yes") if riot else None,
            "scan_details": link if link and link.startswith("https://") else None,
        },
        times=[TimePoint("Last seen scanning", last_seen)] if noise and last_seen else [],
    )
    return out


@register(
    "greynoise",
    "GreyNoise",
    {"ip"},
    "Whether the address scans the internet or belongs to a known business service (GreyNoise community data)",
    when=_ipv4,
)
async def greynoise(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    check_not_limited(ctx, SOURCE)
    res = await ctx.net.get(API.format(ip=ip), headers={"Accept": "application/json"})
    if res.status == 404:  # "IP not observed scanning the internet or contained in RIOT data set."
        return Result()
    if res.status == 429:
        raise limited(ctx, SOURCE, "GreyNoise allows a limited number of lookups a day without an account; try again tomorrow")
    if res.status == 400:
        return Result()  # an address GreyNoise does not cover
    if not res.ok:
        raise SourceError(f"GreyNoise answered HTTP {res.status}")
    data = read_json(res, SOURCE)
    if not isinstance(data, dict):
        raise SourceError("GreyNoise sent an answer Vantage could not read")
    return greynoise_result(entity, data)
