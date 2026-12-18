"""RIPEstat: which autonomous system announces an address, and for an AS number its holder,
prefixes and BGP neighbours. Keyless; RIPEstat asks callers to name their application."""
from __future__ import annotations

import asyncio
import re
from typing import Any

from ..net import BadResponse, FetchError, iter_json_array_prefix
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity, asn_value
from ._util import check_status, fetch_json, plural, read_json, text_of
from .ip import require_public
from .net_common import once_per_run

SOURCE = "RIPEstat"
API = "https://stat.ripe.net/data/{call}/data.json"
APP = "vantage"
MAX_ASNS = 2  # an address announced by more than two networks is rare (anycast, a move in progress)
MAX_NEIGHBOURS = 8
PREFIX_SAMPLE = 8
NEIGHBOUR_EDGE = {"left": "upstream", "right": "downstream"}
# a big transit network has thousands of neighbours, a few hundred KB of JSON
NEIGHBOURS_MAX_BYTES = 4 * 1024 * 1024
# one call failing leaves the others' answers usable
LOOKUP_FAILURES = (SourceError, FetchError, BadResponse)
# "CLOUDFLARENET - Cloudflare, Inc." -> the registry handle and the holder's own name
_HANDLE = re.compile(r"([A-Z0-9][A-Z0-9._-]{1,40})\s+-\s+(.+)")
_ASSIGNED = re.compile(r"assigned by\s+(.+)", re.IGNORECASE)


async def ripestat(
    ctx: Ctx, call: str, resource: str, *, max_bytes: int | None = None, salvage: str | None = None
) -> dict[str, Any] | None:
    """The data block of one RIPEstat call, or None when it has nothing for resource.

    An answer cut off at max_bytes cannot be parsed whole; with salvage set, the list under that
    key is read as far as it arrived (the rest of the data block is lost), otherwise None."""
    params = {"resource": resource, "sourceapp": APP}
    if max_bytes is None:
        payload = await fetch_json(ctx, API.format(call=call), SOURCE, params=params)
    else:
        res = await ctx.net.get(API.format(call=call), params=params, headers={"Accept": "application/json"}, max_bytes=max_bytes)
        if res.status == 404:
            return None
        if res.truncated:
            check_status(res, SOURCE)
            return salvaged(res.text(), salvage) if salvage else None
        check_status(res, SOURCE)
        payload = read_json(res, SOURCE)
    if not isinstance(payload, dict):
        return None
    if str(payload.get("status", "ok")).lower() not in ("ok", "success"):
        messages = payload.get("messages") or []
        text = next((m[1] for m in messages if isinstance(m, list) and len(m) > 1 and m[0] == "error"), None)
        raise SourceError(f"{SOURCE}: {text_of(text, 160) or 'the lookup failed'}")
    data = payload.get("data")
    return data if isinstance(data, dict) else None


def salvaged(text: str, key: str) -> dict[str, Any] | None:
    """{key: the complete items of the JSON list under key} from an answer cut off midway."""
    at = text.find(f'"{key}"')
    if at < 0:
        return None
    rows = iter_json_array_prefix(text[at + len(key) + 2 :], limit=20_000)
    return {key: rows, "cut": True} if rows else None


def holder_name(raw: Any) -> tuple[str | None, str | None]:
    """(holder, registry handle): "GOOGLE - Google LLC" -> ("Google LLC", "GOOGLE")."""
    text = text_of(raw, 200)
    if not text:
        return None, None
    m = _HANDLE.fullmatch(text)
    if m:
        return text_of(m.group(2), 160), m.group(1)
    return text, None


def registry_of(block: Any) -> str | None:
    desc = text_of(block.get("desc"), 120) if isinstance(block, dict) else None
    if not desc:
        return None
    m = _ASSIGNED.search(desc)
    return text_of(m.group(1), 60) if m else desc


def asn_entity(value: str, holder: str | None, *, props: dict[str, Any] | None = None, confidence: str = "confirmed", method: str) -> Entity:
    return Entity(
        type="asn",
        value=value,
        label=f"{value} ({holder})" if holder else value,
        props={"holder": holder, **(props or {})},
        confidence=confidence,  # type: ignore[arg-type]
        method=method,
        url=f"https://stat.ripe.net/{value}",
    )


def holder_org(holder: str, asn: str) -> Entity:
    return Entity(type="org", value=holder, label=holder, props={"asn": asn}, confidence="confirmed", method="RIPEstat AS holder")


async def overview(ctx: Ctx, asn: str) -> dict[str, Any] | None:
    """as-overview for asn, asked once per run however many addresses share the network."""
    return await once_per_run(ctx, ("ripestat-as-overview", asn), lambda: ripestat(ctx, "as-overview", asn))


# ---------------------------------------------------------------- address -> network
async def ip_networks(entity: Entity, ctx: Ctx) -> Result:
    ip = require_public(entity)
    info = await ripestat(ctx, "network-info", ip)
    if not info:
        return Result()
    asns = [a for a in (asn_value(x, bare=True) for x in info.get("asns") or []) if a]
    prefix = text_of(info.get("prefix"), 50)
    out = Result()
    if prefix or asns:
        out.annotate(entity, props={"prefix": prefix, "announced_by": ", ".join(asns[:MAX_ASNS])})
    overviews = await asyncio.gather(*(overview(ctx, a) for a in asns[:MAX_ASNS]), return_exceptions=True)
    failed = 0
    for asn, ov in zip(asns[:MAX_ASNS], overviews, strict=True):
        if isinstance(ov, LOOKUP_FAILURES):
            failed += 1
            ov = None
        elif isinstance(ov, BaseException):
            raise ov
        holder, handle = holder_name(ov.get("holder")) if ov else (None, None)
        # the prefix belongs to the address (annotated above), not to the whole network
        node = out.link(
            entity,
            asn_entity(
                asn,
                holder,
                props={"handle": handle, "registry": registry_of(ov.get("block")) if ov else None},
                method="RIPEstat routing data",
            ),
            "announced by",
        )
        if holder:
            out.link(node, holder_org(holder, asn), "held by")
    if failed:
        out.note = f"The holder of {plural(failed, 'network')} could not be looked up"
    return out


# ---------------------------------------------------------------- AS number -> details
def prefix_counts(routing: dict[str, Any] | None) -> tuple[str | None, str | None, str | None]:
    """(IPv4 prefixes, IPv6 prefixes, neighbours) from routing-status."""
    if not routing:
        return None, None, None
    space = routing.get("announced_space") or {}

    def count(family: str) -> str | None:
        v = space.get(family) if isinstance(space, dict) else None
        n = v.get("prefixes") if isinstance(v, dict) else None
        return str(n) if isinstance(n, int) and not isinstance(n, bool) else None

    neighbours = routing.get("observed_neighbours")
    return count("v4"), count("v6"), str(neighbours) if isinstance(neighbours, int) and not isinstance(neighbours, bool) else None


def sample_prefixes(data: dict[str, Any] | None) -> list[str]:
    rows = data.get("prefixes") if data else None
    out = []
    for row in rows or []:
        p = text_of(row.get("prefix"), 50) if isinstance(row, dict) else None
        if p and p not in out:
            out.append(p)
    return out


def neighbours(data: dict[str, Any] | None) -> tuple[list[tuple[str, str, int]], str | None]:
    """([(AS number, edge label, power)] strongest first, unique neighbour count)."""
    if not data:
        return [], None
    rows = []
    for row in data.get("neighbours") or []:
        if not isinstance(row, dict):
            continue
        asn = asn_value(row.get("asn"), bare=True) if isinstance(row.get("asn"), (int, str)) else None
        if not asn:
            continue
        power = row.get("power") if isinstance(row.get("power"), int) and not isinstance(row.get("power"), bool) else 0
        rows.append((asn, NEIGHBOUR_EDGE.get(str(row.get("type")), "neighbour"), power))
    rows.sort(key=lambda r: -r[2])
    counts = data.get("neighbour_counts")
    unique = counts.get("unique") if isinstance(counts, dict) else None
    if isinstance(unique, int) and not isinstance(unique, bool):
        return rows, str(unique)
    if not rows:
        return rows, None
    return rows, f"{len(rows)}+" if data.get("cut") else str(len(rows))


def country_of(data: dict[str, Any] | None) -> str | None:
    for row in (data or {}).get("located_resources") or []:
        if isinstance(row, dict):
            country = text_of(row.get("location"), 8)
            if country:
                return country
    return None


async def as_details(entity: Entity, ctx: Ctx) -> Result:
    asn = asn_value(entity.value, bare=True)
    if not asn:
        raise SourceError("That is not an AS number. It looks like AS64500.")
    calls = {
        "overview": overview(ctx, asn),
        "routing": ripestat(ctx, "routing-status", asn),
        "prefixes": ripestat(ctx, "announced-prefixes", asn, max_bytes=1024 * 1024),
        "neighbours": ripestat(ctx, "asn-neighbours", asn, max_bytes=NEIGHBOURS_MAX_BYTES, salvage="neighbours"),
        "country": ripestat(ctx, "rir-stats-country", asn),
    }
    answers = dict(zip(calls, await asyncio.gather(*calls.values(), return_exceptions=True), strict=True))
    failed = []
    for name, value in list(answers.items()):
        if isinstance(value, LOOKUP_FAILURES):
            failed.append(value)
            answers[name] = None
        elif isinstance(value, BaseException):
            raise value
    if len(failed) == len(calls):
        raise failed[0]
    ov = answers["overview"] or {}
    holder, handle = holder_name(ov.get("holder"))
    v4, v6, observed = prefix_counts(answers["routing"])
    peers, unique = neighbours(answers["neighbours"])
    prefixes = sample_prefixes(answers["prefixes"])
    if not any((holder, v4, v6, peers, prefixes)):
        return Result()  # nothing is known about this number (unallocated or never announced)
    if v4 is None and v6 is None and prefixes:
        v4 = str(sum(1 for p in prefixes if ":" not in p))
        v6 = str(sum(1 for p in prefixes if ":" in p))
    out = Result()
    note = out.annotate(
        entity,
        props={
            "holder": holder,
            "handle": handle,
            "country": country_of(answers["country"]),
            "registry": registry_of(ov.get("block")),
            "prefixes_v4": v4,
            "prefixes_v6": v6,
            "peers": unique if unique and not unique.endswith("+") else (observed or unique),
            "prefixes": ", ".join(prefixes[:PREFIX_SAMPLE]) + (" and more" if len(prefixes) > PREFIX_SAMPLE else ""),
            "announced": "yes" if ov.get("announced") is True else "no" if ov.get("announced") is False else None,
        },
        url=f"https://stat.ripe.net/{asn}",
    )
    if holder:
        note.label = f"{asn} ({holder})"
        out.link(entity, holder_org(holder, asn), "held by")
    for peer, label, _ in peers[:MAX_NEIGHBOURS]:
        if peer != asn:
            out.link(entity, asn_entity(peer, None, confidence="likely", method="BGP paths seen by RIPE RIS"), label)
    if failed:
        out.note = f"{plural(len(failed), 'RIPEstat lookup')} failed: {failed[0]}"
    return out


@register(
    "ripestat",
    "RIPEstat",
    {"ip", "asn"},
    "Which network (AS number) announces the address; for an AS number its holder, prefixes and BGP neighbours",
)
async def ripestat_lookup(entity: Entity, ctx: Ctx) -> Result:
    if entity.type == "asn":
        return await as_details(entity, ctx)
    return await ip_networks(entity, ctx)
