"""SecurityTrails: the subdomains it has seen for a domain, and every address a domain has
pointed to over the years. Free keys allow few lookups a month, so a search spends at most
two of each."""
from __future__ import annotations

from typing import Any

from ...hosts import is_domain, is_registrable
from ...registry import Ctx, Result, SourceError, register
from ...types import Entity, TimePoint
from .._util import text_of
from ._common import Lookup, Quota, Service, day, domain_entity, ip_entity, strings

SVC = Service("securitytrails", "SecurityTrails", per=1, window=1.0, rate="one lookup a second")
API = "https://api.securitytrails.com/v1"
BUDGET = 4.0
PER_RUN = 2
MAX_SUBDOMAINS = 100
MAX_ADDRESSES = 30
REFUSED = (
    "SecurityTrails refused the request. The key may be wrong, or the plan may not include this lookup. "
    "Check it in Settings > API keys."
)


def _domain(entity: Entity) -> str:
    domain = entity.value.strip().lower().rstrip(".")
    if not is_domain(domain):
        raise SourceError("That is not a valid domain name.")
    return domain


def _apex(entity: Entity) -> bool:
    value = entity.value.strip().lower().rstrip(".")
    return is_domain(value) and is_registrable(value)


async def _get(ctx: Ctx, path: str, quota: Quota, params: dict[str, str] | None = None) -> Any | None:
    assert ctx.key is not None
    lookup = Lookup(ctx, SVC, BUDGET, quota=quota)
    res = await lookup.get(f"{API}/{path}", params=params, headers={"APIKEY": ctx.key})
    if res.status == 403:
        raise SourceError(REFUSED)
    if res.status == 400:
        return None
    return lookup.json(res)


# ---------------------------------------------------------------- subdomains
def subdomains_result(entity: Entity, domain: str, data: dict[str, Any]) -> Result:
    out = Result()
    unique: dict[str, Entity] = {}
    for label in strings(data.get("subdomains"), 5000, 200):
        # passive DNS: seen in DNS at some point, not checked here, so "likely" like HackerTarget's
        found = domain_entity(f"{label}.{domain}", method="SecurityTrails DNS data", confidence="likely")
        if found is not None and found.value != domain:
            unique.setdefault(found.value, found)
    names = [unique[name] for name in sorted(unique)]
    for found in names[:MAX_SUBDOMAINS]:
        out.link(entity, found, "subdomain")
    notes = []
    if len(names) > MAX_SUBDOMAINS:
        notes.append(f"Showing {MAX_SUBDOMAINS} of {len(names)} subdomains")
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    if meta.get("limit_reached") is True:
        notes.append("SecurityTrails stopped at its limit for this plan, so there may be more")
    out.note = "; ".join(notes) or None
    return out


@register(
    "securitytrails_subdomains",
    "SecurityTrails subdomains",
    {"domain"},
    "Subdomains of the domain that SecurityTrails has seen in DNS and that still resolve",
    when=_apex,
    budget=BUDGET,
    needs_key="securitytrails",
)
async def securitytrails_subdomains(entity: Entity, ctx: Ctx) -> Result:
    domain = _domain(entity)
    quota = Quota("securitytrails_subdomains", PER_RUN, "domain", "domains")
    data = await _get(ctx, f"domain/{domain}/subdomains", quota, {"children_only": "false", "include_inactive": "false"})
    return subdomains_result(entity, domain, data) if isinstance(data, dict) else Result()


# ---------------------------------------------------------------- dns history
def history_result(entity: Entity, domain: str, data: dict[str, Any]) -> Result:
    """Each address the domain's A record has held, with when it was first and last seen."""
    seen: dict[str, dict[str, Any]] = {}
    for record in data.get("records") or []:
        if not isinstance(record, dict):
            continue
        first, last = day(record.get("first_seen")), day(record.get("last_seen"))
        orgs = strings(record.get("organizations"), 3, 120)
        for value in record.get("values") or []:
            ip = text_of(value.get("ip"), 45) if isinstance(value, dict) else None
            if not ip:
                continue
            entry = seen.setdefault(ip, {"first": first, "last": last, "orgs": []})
            if first and (entry["first"] is None or first < entry["first"]):
                entry["first"] = first
            if last and (entry["last"] is None or last > entry["last"]):
                entry["last"] = last
            entry["orgs"] += [o for o in orgs if o not in entry["orgs"]]
    out = Result()
    ranked = sorted(seen.items(), key=lambda kv: kv[1]["last"] or "", reverse=True)
    for ip, entry in ranked[:MAX_ADDRESSES]:
        times = []
        if entry["first"]:
            times.append(TimePoint(f"First seen for {domain}", entry["first"]))
        if entry["last"]:
            times.append(TimePoint(f"Last seen for {domain}", entry["last"]))
        found = ip_entity(
            ip,
            method="SecurityTrails DNS history",
            confidence="likely",
            props={"hosted_by": ", ".join(entry["orgs"][:3])},
            times=times,
        )
        if found is not None:
            out.link(entity, found, "pointed to")
    if len(ranked) > MAX_ADDRESSES:
        out.note = f"Showing the {MAX_ADDRESSES} most recent of {len(ranked)} addresses"
    return out


@register(
    "securitytrails_history",
    "SecurityTrails DNS history",
    {"domain"},
    "Every address the domain has pointed to, with when SecurityTrails first and last saw it",
    budget=BUDGET,
    needs_key="securitytrails",
)
async def securitytrails_history(entity: Entity, ctx: Ctx) -> Result:
    domain = _domain(entity)
    data = await _get(ctx, f"history/{domain}/dns/a", Quota("securitytrails_history", PER_RUN, "domain", "domains"))
    return history_result(entity, domain, data) if isinstance(data, dict) else Result()
