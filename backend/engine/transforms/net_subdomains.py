"""Subdomain brute force: try common names under a domain in DNS (an active technique, off until
turned on in Settings). Lookups go through the engine's resolver (DNS-over-HTTPS through the
proxy when one is set), at most RATE a second across every run, and stop before the source's
time is up so whatever was found is kept."""
from __future__ import annotations

import asyncio
import functools
import ipaddress
import secrets
import time
import weakref

from ..hosts import is_domain, is_registrable, public_ip
from ..registry import Ctx, Result, SourceError, register
from ..resolver import DnsError
from ..types import Entity
from ._util import DATA_DIR, plural
from .domain import require_domain
from .net_common import pacer

RATE = 20  # lookups a second, shared by every brute force running in the engine
# lookups in flight at once, for every brute force in the engine together: with the system
# resolver each one holds a thread of the engine's shared pool (blocking.THREADS) for as long
# as the target's name servers take, and the other sources need those threads too
PARALLEL = 3
MAX_FOUND = 50
MAX_ADDRESSES = 2  # per name found
# give up when the resolver fails this many of the first lookups in a row
FAILING_START = 25
BUDGET_SMALL = 5.0
BUDGET_LARGE = 30.0
# list sizes for the descriptions (the lists are read on first use, not at import; a test keeps these right)
SMALL_SIZE = 250
LARGE_SIZE = 5000


@functools.lru_cache(maxsize=4)
def wordlist(name: str) -> tuple[str, ...]:
    lines = (DATA_DIR / name).read_text(encoding="utf-8").splitlines()
    return tuple(w.strip().lower() for w in lines if w.strip() and not w.startswith("#"))


_SLOTS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = weakref.WeakKeyDictionary()


def lookup_slots() -> asyncio.Semaphore:
    """The engine-wide limit on brute-force lookups in flight (one per event loop, so tests get their own)."""
    loop = asyncio.get_running_loop()
    slots = _SLOTS.get(loop)
    if slots is None:
        slots = _SLOTS[loop] = asyncio.Semaphore(PARALLEL)
    return slots


def _apex(entity: Entity) -> bool:
    value = entity.value.strip().rstrip(".")
    return is_domain(value) and is_registrable(value)


def _addresses(records: list[str]) -> list[str]:
    out = []
    for raw in records:
        try:
            out.append(str(ipaddress.ip_address(raw.strip())))
        except ValueError:
            continue
    return out


async def brute_force(entity: Entity, ctx: Ctx, words: tuple[str, ...], budget: float) -> Result:
    domain = require_domain(entity)
    started = time.monotonic()
    deadline = started + max(15.0, budget * ctx.settings.timeout) * 0.9 - 2.0
    pace = pacer("subdomain-brute-force", 1.0 / RATE)

    slots = lookup_slots()
    # a domain that answers for every name (wildcard DNS) would make every guess a hit
    wildcard: set[str] = set()
    for _ in range(2):
        try:
            async with slots:
                await pace.wait()
                wildcard |= set(_addresses(await ctx.dns.query(f"{secrets.token_hex(6)}-check.{domain}", "A")))
        except DnsError:
            pass

    found: dict[str, list[str]] = {}
    state = {"checked": 0, "failed": 0, "in_a_row": 0, "stopped": False}
    names = iter(words)

    async def worker() -> None:
        for word in names:
            if time.monotonic() > deadline:
                state["stopped"] = True
                return
            if state["checked"] == 0 and state["in_a_row"] >= FAILING_START:
                return
            name = f"{word}.{domain}"
            try:
                async with slots:
                    await pace.wait()
                    if time.monotonic() > deadline:  # waited for a slot while another brute force ran
                        state["stopped"] = True
                        return
                    records = await ctx.dns.query(name, "A")
            except DnsError:
                state["failed"] += 1
                state["in_a_row"] += 1
                continue
            state["checked"] += 1
            state["in_a_row"] = 0
            addresses = _addresses(records)
            if addresses and not set(addresses) <= wildcard:
                found[name] = addresses

    await asyncio.gather(*(worker() for _ in range(PARALLEL)))
    if state["checked"] == 0 and state["failed"]:
        raise SourceError("DNS lookups are failing, so no names could be tried")

    out = Result()
    for name in sorted(found)[:MAX_FOUND]:
        sub = out.link(
            entity,
            Entity(type="domain", value=name, label=name, confidence="confirmed", method="DNS lookup (subdomain brute force)"),
            "subdomain",
        )
        for address in [a for a in found[name] if public_ip(a)][:MAX_ADDRESSES]:
            out.link(sub, Entity(type="ip", value=address, label=address, confidence="confirmed", method="A record"), "resolves to")
    notes = []
    tried = state["checked"] + state["failed"]
    if state["stopped"]:
        notes.append(f"Stopped after {tried:,} of {len(words):,} names to stay within the time limit")
    if len(found) > MAX_FOUND:
        notes.append(f"Showing {MAX_FOUND} of {len(found)} names found")
    if wildcard:
        notes.append("The domain answers for any name (wildcard DNS), so only names with addresses of their own are kept")
    if state["failed"]:
        notes.append(f"{plural(state['failed'], 'lookup')} failed")
    out.note = "; ".join(notes) or None
    return out


@register(
    "subdomains",
    "Subdomain brute force",
    {"domain"},
    f"Tries the {SMALL_SIZE} most common subdomain names in DNS, at most {RATE} lookups a second",
    when=_apex,
    budget=BUDGET_SMALL,
    active=True,
)
async def subdomains(entity: Entity, ctx: Ctx) -> Result:
    return await brute_force(entity, ctx, wordlist("subdomains-small.txt"), BUDGET_SMALL)


@register(
    "subdomains_large",
    "Subdomain brute force, long list",
    {"domain"},
    f"Tries about {LARGE_SIZE:,} common subdomain names in DNS, at most {RATE} lookups a second; stops at the time limit and keeps what it found",
    when=_apex,
    budget=BUDGET_LARGE,
    active=True,
)
async def subdomains_large(entity: Entity, ctx: Ctx) -> Result:
    return await brute_force(entity, ctx, wordlist("subdomains-large.txt"), BUDGET_LARGE)
