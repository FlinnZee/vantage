"""ENS: a .eth name to the Ethereum address it points to, and an address to the name it chose
as its own (its primary name), with the profile records the name's owner published.

Asks enstate.rs, the ENS community's public profile API (keyless), and falls back to
ENSData. A primary name only counts when the name points back to the same address, the
check every ENS app makes; otherwise anyone could claim any name for their address.

The address a name resolves to is read on-chain, so it is confirmed. The profile records
(email, website, linked accounts, other chains' addresses) are what the owner chose to
publish about themselves: likely, not proven.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote, urlsplit

from ..detect import validate
from ..hosts import http_url
from ..net import FetchError
from ..registry import Ctx, Result, SourceError, register
from ..types import ENS_NAME as _ENS_NAME
from ..types import Entity, ens_name
from ._util import text_of
from .chain_common import CHAINS, address_problem, chain_of, get_json, same_address

ENSTATE = "https://enstate.rs"
ENSDATA = "https://api.ensdata.net"
PACE = 0.25
APP = "https://app.ens.domains"

_HANDLE = re.compile(r"[A-Za-z0-9_.-]{1,39}")
# address records linked per name: the other record types are bounded by their fixed keys, this
# one by whatever the profile's owner (or a broken answer) puts in it
MAX_CHAIN_RECORDS = 20
# other hosts a record may name for a service; com.twitter records are often a twitter.com link
_SAME_SERVICE = {"x.com": ("twitter.com", "mobile.twitter.com", "mobile.x.com")}

# text record -> (platform, profile URL, category); URLs match the ones the footprint uses
SERVICES: dict[str, tuple[str, str, str]] = {
    "com.github": ("GitHub", "https://github.com/{}", "Developer"),
    "com.twitter": ("X", "https://x.com/{}", "Social"),
    "com.x": ("X", "https://x.com/{}", "Social"),
    "org.telegram": ("Telegram", "https://t.me/{}", "Messaging"),
    "com.reddit": ("Reddit", "https://www.reddit.com/user/{}", "Social"),
    "io.keybase": ("Keybase", "https://keybase.io/{}", "Developer"),
    "xyz.farcaster": ("Farcaster", "https://warpcast.com/{}", "Social"),
}
# ENSData puts the common records at the top level under these names
_ENSDATA_RECORDS = {
    "twitter": "com.twitter",
    "github": "com.github",
    "telegram": "org.telegram",
    "discord": "com.discord",
    "email": "email",
    "url": "url",
    "description": "description",
    "location": "location",
}


def takes(entity: Entity) -> bool:
    if entity.type == "crypto":
        return chain_of(entity.value) == "ethereum"
    return ens_name(entity) is not None


@dataclass
class Profile:
    name: str | None = None
    address: str | None = None
    avatar: str | None = None
    resolver: str | None = None
    records: dict[str, str] = field(default_factory=dict)
    chains: dict[str, str] = field(default_factory=dict)


def _strings(value: Any) -> dict[str, str]:
    if not isinstance(value, dict):
        return {}
    return {str(k): str(v) for k, v in value.items() if isinstance(v, (str, int)) and str(v).strip()}


def parse_enstate(data: Any) -> Profile | None:
    if not isinstance(data, dict) or not (data.get("name") or data.get("address")):
        return None
    return Profile(
        name=str(data["name"]).lower() if data.get("name") else None,
        address=str(data["address"]) if data.get("address") else None,
        avatar=str(data.get("avatar") or "") or None,
        resolver=str(data.get("resolver") or "") or None,
        records=_strings(data.get("records")),
        chains=_strings(data.get("chains")),
    )


def parse_ensdata(data: Any) -> Profile | None:
    if not isinstance(data, dict) or data.get("error") or not (data.get("ens") or data.get("ens_primary") or data.get("address")):
        return None
    name = data.get("ens_primary") or data.get("ens")
    records = {key: str(data[src]) for src, key in _ENSDATA_RECORDS.items() if isinstance(data.get(src), str) and data[src].strip()}
    return Profile(
        name=str(name).lower() if name else None,
        address=str(data["address"]) if data.get("address") else None,
        avatar=str(data.get("avatar_url") or data.get("avatar") or "") or None,
        resolver=str(data.get("resolverAddress") or "") or None,
        records=records,
        chains=_strings(data.get("wallets")),
    )


async def fetch_profile(ctx: Ctx, kind: str, key: str) -> tuple[Profile | None, str | None]:
    """(profile, note) for a name (kind "n") or an address (kind "a"); None when ENS has none."""
    try:
        data = await get_json(ctx, "enstate.rs", PACE, f"{ENSTATE}/{kind}/{quote(key, safe='')}", "enstate.rs")
        return (parse_enstate(data) if data is not None else None), None
    except (SourceError, FetchError) as first:
        try:
            data = await get_json(ctx, "ENSData", PACE, f"{ENSDATA}/{quote(key, safe='')}", "ENSData")
        except (SourceError, FetchError):
            raise first from None
        return (parse_ensdata(data) if data is not None else None), f"enstate.rs failed ({first}); used ENSData"


def _handle(raw: str, template: str) -> str | None:
    text = raw.strip()
    host = (urlsplit(template.format("x")).hostname or "").removeprefix("www.")
    hosts = (host, *_SAME_SERVICE.get(host, ()))
    if "://" in text or text.startswith(("www.", *hosts)):
        parts = urlsplit(text if "://" in text else "https://" + text)
        if (parts.hostname or "").lower().removeprefix("www.") not in hosts:
            return None
        segments = [s for s in parts.path.split("/") if s]
        if template.endswith("/user/{}") and segments[:1] == ["user"]:
            segments = segments[1:]
        text = segments[0] if segments else ""
    text = text.lstrip("@")
    return text if _HANDLE.fullmatch(text) else None


def link_records(out: Result, name_entity: Entity, profile: Profile, method: str) -> None:
    """The profile records as entities hanging off the ENS name."""
    rec = profile.records
    how = f"{method}, published by the name's owner"
    email = (text_of(rec.get("email"), 254) or "").lower()
    if email and validate("email", email) is None:
        out.link(name_entity, Entity(type="email", value=email, label=email, confidence="likely", method=f"ENS email record ({how})"), "email")
    site = http_url(rec.get("url", ""))
    if site:
        out.link(name_entity, Entity(type="url", value=site, label=site, confidence="likely", method=f"ENS url record ({how})", url=site), "website")
    place = text_of(rec.get("location"), 120)
    if place:
        out.link(name_entity, Entity(type="location", value=place, label=place, confidence="likely", method=f"ENS location record ({how})"), "location")
    linked: set[str] = set()
    for key, (platform, template, category) in SERVICES.items():
        handle = _handle(rec.get(key, ""), template) if rec.get(key) else None
        if not handle:
            continue
        url = template.format(handle)
        if url.lower() in linked:
            continue
        linked.add(url.lower())
        account = out.link(
            name_entity,
            Entity(
                type="account",
                value=url,
                label=platform,
                props={"platform": platform, "category": category, "username": handle},
                confidence="likely",
                method=f"ENS {key} record ({how})",
                url=url,
            ),
            "linked account",
        )
        out.link(account, Entity(type="username", value=handle, label=handle, confidence="likely", method=f"{platform} handle in an ENS record"), "handle")
    discord = text_of(rec.get("com.discord"), 40)
    if discord and _HANDLE.fullmatch(discord.lstrip("@")):
        handle = discord.lstrip("@")
        out.link(
            name_entity,
            Entity(type="username", value=handle, label=handle, props={"platform": "Discord"}, confidence="likely", method=f"ENS com.discord record ({how})"),
            "handle",
        )
    linked_chains = 0
    for coin, address in sorted(profile.chains.items()):
        address = address.strip()
        chain = chain_of(address)
        if coin.lower() in ("eth", "60") or chain is None or chain == "ethereum" or address_problem(chain, address):
            continue
        if linked_chains >= MAX_CHAIN_RECORDS:
            out.note = "; ".join(n for n in (out.note, f"Showing {MAX_CHAIN_RECORDS} of the name's address records") if n)
            break
        linked_chains += 1
        out.link(
            name_entity,
            Entity(
                type="crypto",
                value=address,
                label=address,
                props={"chain": CHAINS[chain].name},
                confidence="likely",
                method=f"ENS {coin.upper()} address record ({how})",
            ),
            "address record",
        )


def name_props(profile: Profile) -> dict[str, Any]:
    return {
        "name_service": "ENS",
        "bio": text_of(profile.records.get("description"), 300),
        "resolver": profile.resolver,
    }


async def forward(entity: Entity, ctx: Ctx, name: str) -> Result:
    profile, note = await fetch_profile(ctx, "n", name)
    out = Result(note=note)
    if profile is None or not (profile.address or profile.records or profile.avatar):
        return out  # no such name, or one that points nowhere and says nothing
    method = "ENS lookup through ENSData" if note else "ENS lookup through enstate.rs"
    out.annotate(entity, props=name_props(profile), avatar=http_url(profile.avatar or ""), url=f"{APP}/{name}")
    if profile.address and chain_of(profile.address) == "ethereum":
        out.link(
            entity,
            Entity(
                type="crypto",
                value=profile.address,
                label=profile.address,
                props={"chain": "Ethereum"},
                confidence="confirmed",
                method=f"{method}: the address the name resolves to",
            ),
            "resolves to",
        )
    link_records(out, entity, profile, method)
    return out


async def reverse(entity: Entity, ctx: Ctx) -> Result:
    address = entity.value.strip()
    profile, note = await fetch_profile(ctx, "a", address)
    out = Result(note=note)
    if profile is None or not profile.name or not _ENS_NAME.fullmatch(profile.name):
        return out
    if not profile.address or not same_address(profile.address, address):
        out.note = "; ".join(
            n for n in (note, f"The address names {profile.name} as its ENS name, but that name does not point back to it, so it was left out.") if n
        )
        return out
    method = "ENS lookup through ENSData" if note else "ENS lookup through enstate.rs"
    name_entity = out.link(
        entity,
        Entity(
            type="domain",
            value=profile.name,
            label=profile.name,
            props=name_props(profile),
            confidence="confirmed",
            method=f"{method}: the address's primary name, which points back to it",
            avatar=http_url(profile.avatar or ""),
            url=f"{APP}/{profile.name}",
        ),
        "ENS name",
    )
    link_records(out, name_entity, profile, method)
    return out


@register(
    "ens",
    "ENS names",
    {"domain", "crypto"},
    "The Ethereum address a .eth name points to, or an address's own ENS name, with the profile its owner published",
    when=takes,
    takes_ens=True,
)
async def ens(entity: Entity, ctx: Ctx) -> Result:
    name = ens_name(entity)
    if name:
        return await forward(entity, ctx, name)
    if entity.type == "crypto" and chain_of(entity.value) == "ethereum":
        return await reverse(entity, ctx)
    raise SourceError("Only .eth names and Ethereum addresses can be looked up in ENS.")
