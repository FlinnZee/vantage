"""Live checks: every keyless network source asked once about a public, non-personal target.

The normal run leaves these out (pytest.ini deselects the "live" marker). To run them:

    python -m pytest tests/live -m live -s

They print one line per source: ok with what came back, limited, skipped or error with the
reason. A service that is down, slow or rate limiting does not fail the check; only a source
that crashes on what a service really sent does (the app would show it as "Unexpected error").

Targets are organisations and public infrastructure, never a person: example.com and iana.org,
1.1.1.1, AS13335, the organisation account "github", the Bitcoin genesis address, ens.eth, the
TRON USDT contract, and for Litecoin and Dogecoin the mining pool paid in a recent block. Long
site lists are cut to a sample so one run sends few requests to each site.

The tests in this file without the marker run offline in the normal suite: they keep the list
of targets in step with the registry.
"""
from __future__ import annotations

import asyncio
import os
import time
import traceback
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

import httpx
import pytest

from engine import transforms  # noqa: F401  (registers every source)
from engine.net import BadResponse, FetchError, Limiter, Net
from engine.registry import REGISTRY, Ctx, Result, SourceError, SourceLimited, SourceSkipped, Transform
from engine.resolver import DnsError, resolver_for
from engine.runner import MIN_BUDGET
from engine.settings import Settings
from engine.transforms import footprint, net_subdomains
from engine.transforms.chain_common import BLOCKCYPHER
from engine.transforms.chain_litecoin import LITECOIN_SPACE
from engine.types import ENTITY_TYPES, Entity

from conftest import FakeResolver, make_ctx

DOMAIN = "example.com"
SITE = "iana.org"  # has a robots.txt, a favicon and a real web stack, unlike example.com
IP = "1.1.1.1"
ASN = "AS13335"
USERNAME = "github"
EMAIL = "info@example.com"
NAME = "Daniel Hart iana.org"  # a made-up person at a domain that takes mail; nothing is sent
BITCOIN = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"  # the genesis block's address
TRON = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"  # the USDT contract
SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"  # the USDC mint
ENS = "ens.eth"

SAMPLE_SITES = 20
SAMPLE_WORDS = 40
PARALLEL = 6
TIMEOUT = 15.0


class NoTarget(Exception):
    """The check could not find something to ask the source about (not the source's fault)."""


Picker = Callable[[Ctx, dict[str, "Outcome"]], Awaitable[Entity]]


@dataclass(frozen=True)
class Case:
    source: str
    entity: Entity | None = None
    # for a target that has to be looked up first, from the same public service or from what
    # another source answered (in `answered`)
    pick: Picker | None = None
    after: tuple[str, ...] = ()


@dataclass
class Outcome:
    source: str
    target: str
    state: str  # ok, limited, skipped, error, crash
    seconds: float = 0.0
    detail: str = ""
    result: Result | None = field(default=None, repr=False)

    def line(self) -> str:
        return f"{self.state:<8} {self.source:<26} {self.target[:40]:<40} {self.seconds:5.1f} s  {self.detail}"


def _e(type_: str, value: str) -> Entity:
    return Entity(type=type_, value=value, label=value)


async def _json(ctx: Ctx, url: str, what: str) -> object:
    res, data = await ctx.net.get_json(url)
    if data is None:
        raise NoTarget(f"{what} answered HTTP {res.status}")
    return data


async def recent_litecoin_address(ctx: Ctx, _: dict[str, Outcome]) -> Entity:
    """The address paid by the coinbase of Litecoin Space's latest block: a mining pool's."""
    res = await ctx.net.get(f"{LITECOIN_SPACE.api}/blocks/tip/hash")
    tip = res.text().strip() if res.ok else ""
    if len(tip) != 64:
        raise NoTarget(f"Litecoin Space did not name its latest block (HTTP {res.status})")
    txs = await _json(ctx, f"{LITECOIN_SPACE.api}/block/{tip}/txs", "Litecoin Space")
    try:
        outputs = txs[0]["vout"]  # type: ignore[index]
        address = next(o["scriptpubkey_address"] for o in outputs if o.get("scriptpubkey_address"))
    except (AttributeError, KeyError, IndexError, TypeError, StopIteration):
        raise NoTarget("Litecoin Space sent a block this check could not read an address from") from None
    return _e("crypto", str(address))


async def recent_dogecoin_address(ctx: Ctx, _: dict[str, Outcome]) -> Entity:
    """The address paid by the coinbase of Blockcypher's latest Dogecoin block."""
    try:
        chain = await _json(ctx, f"{BLOCKCYPHER}/doge/main", "Blockcypher")
        block = await _json(ctx, f"{BLOCKCYPHER}/doge/main/blocks/{chain['hash']}?limit=1", "Blockcypher")  # type: ignore[index]
        tx = await _json(ctx, f"{BLOCKCYPHER}/doge/main/txs/{block['txids'][0]}", "Blockcypher")  # type: ignore[index]
        address = next(a for o in tx["outputs"] for a in (o.get("addresses") or []))  # type: ignore[index]
    except (AttributeError, KeyError, IndexError, TypeError, StopIteration):
        raise NoTarget("Blockcypher sent a block this check could not read an address from") from None
    return _e("crypto", str(address))


async def certificate_from_certspotter(_: Ctx, answered: dict[str, Outcome]) -> Entity:
    """A certificate Cert Spotter found for example.com, looked up again by its serial number."""
    first = answered.get("certspotter")
    found = [e for e in (first.result.entities if first and first.result else []) if e.type == "certificate"]
    if not found:
        why = f"Cert Spotter: {first.state} {first.detail}".strip() if first else "Cert Spotter was not asked"
        raise NoTarget(f"no certificate to look up ({why})")
    return _e("certificate", found[0].value)


CASES: list[Case] = [
    # usernames
    Case("footprint", _e("username", USERNAME)),
    Case("whatsmyname", _e("username", USERNAME)),
    Case("github", _e("username", USERNAME)),
    Case("github_emails", _e("username", USERNAME)),
    Case("github_repos", _e("username", USERNAME)),
    Case("github_keys", _e("username", USERNAME)),
    Case("gitlab_keys", _e("username", USERNAME)),
    Case("keybase", _e("username", USERNAME)),
    Case("forges", _e("username", USERNAME)),
    Case("twitch", _e("username", USERNAME)),
    Case("tiktok", _e("username", USERNAME)),
    Case("telegram", _e("username", USERNAME)),
    # email addresses and names
    Case("email", _e("email", EMAIL)),
    Case("gravatar", _e("email", EMAIL)),
    Case("xposedornot", _e("email", EMAIL)),
    Case("libravatar", _e("email", EMAIL)),
    Case("email_patterns", _e("name", NAME)),
    # domains
    Case("mail_security", _e("domain", DOMAIN)),
    Case("dns", _e("domain", DOMAIN)),
    Case("dns_details", _e("domain", DOMAIN)),
    Case("crtsh", _e("domain", DOMAIN)),
    Case("certspotter", _e("domain", DOMAIN)),
    Case("crtsh_certificate", pick=certificate_from_certspotter, after=("certspotter",)),
    Case("hackertarget", _e("domain", DOMAIN)),
    Case("web", _e("domain", DOMAIN)),
    Case("wayback", _e("domain", DOMAIN)),
    Case("rdap", _e("domain", DOMAIN)),
    Case("robots", _e("domain", SITE)),
    Case("favicon", _e("domain", SITE)),
    Case("tech", _e("domain", SITE)),
    Case("subdomains", _e("domain", DOMAIN)),
    Case("subdomains_large", _e("domain", DOMAIN)),
    # IP addresses and AS numbers
    Case("ip_geo", _e("ip", IP)),
    Case("internetdb", _e("ip", IP)),
    Case("rdns", _e("ip", IP)),
    Case("tor_exit", _e("ip", IP)),
    Case("dnsbl", _e("ip", IP)),
    Case("greynoise", _e("ip", IP)),
    Case("reverse_ip", _e("ip", IP)),
    Case("ripestat", _e("asn", ASN)),
    # crypto
    Case("crypto", _e("crypto", BITCOIN)),
    Case("bitcoin_txs", _e("crypto", BITCOIN)),
    Case("litecoin", pick=recent_litecoin_address),
    Case("dogecoin", pick=recent_dogecoin_address),
    Case("tron", _e("crypto", TRON)),
    Case("solana", _e("crypto", SOLANA)),
    Case("ens", _e("domain", ENS)),
]


def keyless_network_sources() -> set[str]:
    return {t.id for t in REGISTRY.values() if t.network and not t.needs_key}


def sample(items: list, size: int) -> list:
    """size items spread evenly over items, so the sample is not all from the top of the list."""
    if len(items) <= size:
        return list(items)
    step = len(items) / size
    return [items[int(i * step)] for i in range(size)]


def use_samples(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(footprint, "SITES", sample(footprint.SITES, SAMPLE_SITES))
    monkeypatch.setattr(footprint, "WMN_SITES", sample(footprint.WMN_SITES, SAMPLE_SITES))
    words = net_subdomains.wordlist

    def fewer_words(name: str) -> tuple[str, ...]:
        full = words(name)
        return full if name == "subdomains-small.txt" else tuple(sample(list(full), SAMPLE_WORDS))

    monkeypatch.setattr(net_subdomains, "wordlist", fewer_words)


def summary(result: Result) -> str:
    findings = sum(len(e.findings) for e in result.entities)
    parts = [f"{len(result.entities)} entities", f"{len(result.edges)} edges", f"{findings} findings"]
    if result.note:
        parts.append(f"note: {result.note}")
    return ", ".join(parts)


def check_result(result: Result) -> None:
    """What the engine does with a result next: an entity it cannot send would crash the run."""
    for e in result.entities:
        if e.type not in ENTITY_TYPES:
            raise TypeError(f"entity of unknown type {e.type!r}")
        e.to_dict()
    for ed in result.edges:
        ed.to_dict()


async def ask(t: Transform, case: Case, ctx: Ctx, answered: dict[str, Outcome]) -> Outcome:
    """Run one source the way the engine's runner does and say how it ended."""
    started = time.monotonic()
    target = case.entity.value if case.entity else "?"

    def done(state: str, detail: str, result: Result | None = None) -> Outcome:
        return Outcome(t.id, target, state, time.monotonic() - started, detail, result)

    try:
        entity = case.entity or await case.pick(ctx, answered)  # type: ignore[misc]
    except (NoTarget, FetchError, BadResponse) as exc:
        return done("error", f"no target: {exc}")
    except Exception as exc:  # noqa: BLE001 - a picker reading an odd answer is not a source crash
        return done("error", f"no target: {type(exc).__name__}: {exc}")
    target = entity.value
    if not t.applies_to(entity):
        return done("error", f"the source does not take {entity.type} {entity.value}")
    budget = max(MIN_BUDGET, t.budget * ctx.settings.timeout)
    try:
        result = await asyncio.wait_for(t.run(entity, ctx), timeout=budget)
        result = result if result is not None else Result()
        check_result(result)
    except SourceLimited as exc:
        return done("limited", str(exc) or "rate limited")
    except SourceSkipped as exc:
        return done("skipped", str(exc))
    except SourceError as exc:
        return done("error", str(exc) or "the source did not answer")
    except asyncio.TimeoutError:
        return done("error", f"gave up after {int(budget)} seconds")
    except (FetchError, BadResponse, DnsError) as exc:
        return done("error", str(exc))
    except Exception:
        return done("crash", traceback.format_exc(limit=8))
    return done("ok", summary(result), result)


async def ask_all(ctx: Ctx, cases: list[Case]) -> list[Outcome]:
    gate = asyncio.Semaphore(PARALLEL)
    answered: dict[str, Outcome] = {}
    events = {c.source: asyncio.Event() for c in cases}

    async def one(case: Case) -> Outcome:
        for dep in case.after:
            await events[dep].wait()
        async with gate:
            out = await ask(REGISTRY[case.source], case, ctx, answered)
        answered[case.source] = out
        events[case.source].set()
        return out

    return list(await asyncio.gather(*(one(c) for c in cases)))


def report(outcomes: list[Outcome]) -> str:
    counts = {s: sum(o.state == s for o in outcomes) for s in ("ok", "limited", "skipped", "error", "crash")}
    head = ", ".join(f"{n} {s}" for s, n in counts.items() if n)
    lines = [o.line() if o.state != "crash" else f"crash    {o.source:<26} {o.target}" for o in sorted(outcomes, key=lambda o: o.source)]
    return "\n".join([f"{len(outcomes)} sources: {head}", *lines])


def write_job_summary(outcomes: list[Outcome]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    rows = ["| Source | Target | State | Detail |", "|---|---|---|---|"]
    for o in sorted(outcomes, key=lambda o: o.source):
        detail = o.detail.strip().splitlines()[-1] if o.state == "crash" else o.detail
        rows.append(f"| {o.source} | `{o.target}` | {o.state} | {detail.replace('|', '/')[:200]} |")
    with open(path, "a", encoding="utf-8") as fh:
        fh.write("### Live source checks\n\n" + "\n".join(rows) + "\n")


def crashes(outcomes: list[Outcome]) -> str:
    return "\n\n".join(f"{o.source} on {o.target}:\n{o.detail}" for o in outcomes if o.state == "crash")


# ---------------------------------------------------------------- live
@pytest.mark.live
async def test_every_keyless_source_reads_what_its_service_sends(monkeypatch: pytest.MonkeyPatch) -> None:
    use_samples(monkeypatch)
    settings = Settings(timeout=TIMEOUT)
    async with Net(settings, Limiter(16)) as net:
        ctx = Ctx(net=net, dns=resolver_for(net), settings=settings)
        outcomes = await ask_all(ctx, CASES)
    print("\n" + report(outcomes), flush=True)
    write_job_summary(outcomes)
    assert not crashes(outcomes), "Sources crashed on a live answer:\n\n" + crashes(outcomes)


# ---------------------------------------------------------------- offline, in the normal suite
def test_every_keyless_network_source_has_a_live_case() -> None:
    cased = [c.source for c in CASES]
    assert len(cased) == len(set(cased)), "a source is listed twice"
    assert set(cased) == keyless_network_sources()


def test_each_fixed_target_is_one_its_source_takes() -> None:
    for case in CASES:
        if case.entity is not None:
            assert REGISTRY[case.source].applies_to(case.entity), f"{case.source} does not take {case.entity.value}"
        else:
            assert case.pick is not None


def test_samples_are_spread_and_small() -> None:
    assert sample(list(range(100)), 4) == [0, 25, 50, 75]
    assert sample([1, 2], 20) == [1, 2]
    assert len(sample(footprint.WMN_SITES, SAMPLE_SITES)) == min(SAMPLE_SITES, len(footprint.WMN_SITES))


async def test_dead_services_are_reported_not_crashed(monkeypatch: pytest.MonkeyPatch) -> None:
    """The whole check against services that all fail: every source says so in a line."""
    use_samples(monkeypatch)
    monkeypatch.setattr(footprint, "WMN_SITES", footprint.WMN_SITES[:3])
    monkeypatch.setattr(net_subdomains, "wordlist", lambda name: ("www", "mail", "dev"))

    def down(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="unavailable")

    async with make_ctx(down, settings=Settings(timeout=2.0), resolver=FakeResolver()) as ctx:
        outcomes = await ask_all(ctx, CASES)
    text = report(outcomes)
    assert not crashes(outcomes), crashes(outcomes)
    assert len(text.splitlines()) == len(CASES) + 1
    by_source = {o.source: o for o in outcomes}
    assert by_source["litecoin"].state == "error" and "no target" in by_source["litecoin"].detail
    assert by_source["crtsh_certificate"].state == "error" and "no certificate" in by_source["crtsh_certificate"].detail


@pytest.mark.parametrize("item", ["x", None, 7])
async def test_odd_blocks_leave_no_target_not_a_dead_check(item: object) -> None:
    """A block whose outputs are not objects is reported for its coin; the other checks still run."""

    def odd(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/blocks/tip/hash"):
            return httpx.Response(200, text="a" * 64)
        if "/block/" in url and url.endswith("/txs"):
            return httpx.Response(200, json=[{"vout": [item]}])
        if url.rstrip("/").endswith("/doge/main"):
            return httpx.Response(200, json={"hash": "b" * 64})
        if "/doge/main/blocks/" in url:
            return httpx.Response(200, json={"txids": ["c" * 64]})
        if "/doge/main/txs/" in url:
            return httpx.Response(200, json={"outputs": [item]})
        return httpx.Response(503, text="unavailable")

    cases = [c for c in CASES if c.source in ("litecoin", "dogecoin")]
    async with make_ctx(odd, settings=Settings(timeout=2.0), resolver=FakeResolver()) as ctx:
        outcomes = await ask_all(ctx, cases)
    assert {o.source: o.state for o in outcomes} == {"litecoin": "error", "dogecoin": "error"}
    assert all("no target" in o.detail for o in outcomes)
