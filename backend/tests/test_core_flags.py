"""Registry and runner flags: root_only, paid, takes_ens and Ctx.idle()."""
from __future__ import annotations

import asyncio
import contextlib
import json
import random
import time

import httpx
import pytest
from conftest import FakeResolver, make_ctx
from test_credentials import MemoryKeyring

import engine.transforms  # noqa: F401  registers every source
from app import AppConfig, create_app
from engine import credentials, runner
from engine.net import Limiter, Net
from engine.registry import ENS_SKIP, REGISTRY, Ctx, Result, RunSlot, RunSlots, Transform
from engine.resolver import DnsError
from engine.runner import Run, RunConfig, static_ctx
from engine.settings import Settings
from engine.transforms.keyed import _common
from engine.types import Entity, ens_name

TOKEN = "t0ken"
AUTH = {"X-Vantage-Token": TOKEN}
CTX = Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]


def frames(text: str) -> list[dict]:
    return [json.loads(chunk[len("data: ") :]) for chunk in text.split("\n\n") if chunk]


async def events_of(run: Run) -> list[dict]:
    return [ev async for ev in run.stream()]


# ---------------------------------------------------------------- root_only
def test_whatsmyname_runs_on_the_root_only():
    assert REGISTRY["whatsmyname"].root_only
    assert not REGISTRY["footprint"].root_only


async def test_a_root_only_source_runs_once_in_a_depth_2_run():
    calls: list[str] = []

    async def finder(entity: Entity, ctx: Ctx) -> Result:
        out = Result()
        if entity.value == "daniel-hart":
            for handle in ("daniel-hart-dev", "danielhart"):
                out.link(entity, Entity(type="username", value=handle, confidence="confirmed"), "also uses")
        return out

    async def heavy(entity: Entity, ctx: Ctx) -> Result:
        calls.append(entity.value)
        return Result()

    transforms = [
        Transform("finder", "Finder", frozenset({"username"}), "finds handles", False, finder),
        Transform("heavy", "Heavy", frozenset({"username"}), "many sites", False, heavy, root_only=True),
    ]
    root = Entity(type="username", value="daniel-hart", seed=True)
    events = await events_of(Run(root, transforms, RunConfig(depth=2), lambda: static_ctx(CTX)))

    assert calls == ["daniel-hart"]
    finder_ran = {e["entity_id"] for e in events if e["event"] == "source" and e["source_id"] == "finder" and e["state"] in ("done", "empty")}
    assert finder_ran == {"username:daniel-hart", "username:daniel-hart-dev", "username:danielhart"}
    assert not [e for e in events if e["event"] == "source" and e["source_id"] == "heavy" and e["entity_id"] != root.id]


async def test_a_root_only_source_runs_on_an_expanded_entity_deep_in_the_board():
    calls: list[str] = []

    async def heavy(entity: Entity, ctx: Ctx) -> Result:
        calls.append(entity.value)
        return Result()

    t = Transform("heavy", "Heavy", frozenset({"username"}), "many sites", False, heavy, root_only=True)
    root = Entity(type="username", value="danielhart", depth=3)
    await events_of(Run(root, [t], RunConfig(depth=1), lambda: static_ctx(CTX)))
    assert calls == ["danielhart"]


# ---------------------------------------------------------------- paid
async def fake_history(entity: Entity, ctx: Ctx) -> Result:
    return Result()


PAID = [
    Transform("history", "History", frozenset({"domain"}), "past records", True, fake_history, paid=True),
    Transform("plain", "Plain", frozenset({"domain"}), "a free lookup", True, fake_history),
]


def client(tmp_path, transforms=PAID, **kw) -> httpx.AsyncClient:
    app = create_app(AppConfig(token=TOKEN, port=8765, data_dir=tmp_path), transforms=transforms, **kw)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765", headers=AUTH)


def test_whoisxml_history_is_paid():
    assert REGISTRY["whoisxml_history"].paid
    assert [t.id for t in REGISTRY.values() if t.paid] == ["whoisxml_history"]


async def test_a_paid_source_starts_off_and_the_choice_sticks(tmp_path):
    async with client(tmp_path) as c:
        sources = {s["id"]: s for s in (await c.get("/sources")).json()["sources"]}
        assert sources["history"]["paid"] is True and sources["history"]["enabled"] is False
        assert sources["plain"]["paid"] is False and sources["plain"]["enabled"] is True
        r = await c.put("/settings", json={"disabled_sources": []})
        assert r.status_code == 200
    stored = json.loads((tmp_path / "settings.json").read_text())
    assert stored["active_seen"] == ["history"] and stored["disabled_sources"] == []

    # a restart keeps the person's choice
    async with client(tmp_path) as c:
        sources = {s["id"]: s for s in (await c.get("/sources")).json()["sources"]}
        assert sources["history"]["enabled"] is True


async def test_a_paid_source_that_is_off_is_reported_as_turned_off(tmp_path):
    async with client(tmp_path) as c:
        r = await c.post("/investigate", json={"value": "example.com", "kind": "domain"})
    states = {(e["source_id"], e["state"], e.get("error")) for e in frames(r.text) if e["event"] == "source"}
    assert ("history", "skipped", "Turned off in settings") in states


def test_paid_is_in_every_sources_entry():
    t = REGISTRY["whoisxml_history"]
    assert t.info(False)["paid"] is True
    assert REGISTRY["dns"].info(True)["paid"] is False


# ---------------------------------------------------------------- ENS names
def test_ens_names_are_recognised():
    assert ens_name(Entity(type="domain", value="daniel-hart.eth")) == "daniel-hart.eth"
    assert ens_name(Entity(type="domain", value="Pay.Daniel-Hart.ETH.")) == "pay.daniel-hart.eth"
    assert ens_name(Entity(type="domain", value="example.com")) is None
    assert ens_name(Entity(type="username", value="daniel-hart.eth")) is None


def test_only_ens_sources_are_offered_an_ens_name():
    name = Entity(type="domain", value="daniel-hart.eth")
    takers = [t.id for t in REGISTRY.values() if t.applies_to(name)]
    assert takers == ["ens"]
    domain = Entity(type="domain", value="example.com")
    assert "dns" in [t.id for t in REGISTRY.values() if t.applies_to(domain)]
    assert not REGISTRY["ens"].applies_to(domain)


async def ens_run(tmp_path, path: str, body: dict) -> tuple[list[dict], list[str], dict]:
    """Events of one run through the app, the hosts and DNS names it asked, and /sources."""
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        return httpx.Response(404)

    class NoDns(FakeResolver):
        async def query(self, name: str, rtype: str) -> list[str]:
            hosts.append(f"dns:{name}")
            raise DnsError("no answer")

    credentials.use_backend(MemoryKeyring())
    try:
        app = create_app(
            AppConfig(token=TOKEN, port=8765, data_dir=tmp_path),
            transport=httpx.MockTransport(handler),
            resolver_factory=lambda net: NoDns(),
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765", headers=AUTH) as c:
            r = await c.post(path, json=body)
            sources = {s["id"]: s for s in (await c.get("/sources")).json()["sources"]}
    finally:
        credentials.reset_backend()
    return frames(r.text), hosts, sources


async def test_a_search_for_an_ens_name_only_asks_ens(tmp_path):
    """daniel-hart.eth: no DNS, RDAP, crt.sh, website or mail source is planned, nothing but the
    ENS services is asked, and no SPF or DMARC finding appears."""
    events, hosts, _ = await ens_run(tmp_path, "/investigate", {"value": "daniel-hart.eth", "kind": "auto", "depth": 1})
    start = events[0]
    assert start["seed"]["type"] == "domain"
    assert [p["source_id"] for p in start["plan"]] == ["ens"]
    planned = {e["source_id"] for e in events if e["event"] == "source"}
    assert planned == {"ens"}
    assert set(hosts) <= {"enstate.rs", "api.ensdata.net"}
    labels = {f["label"] for e in events if e["event"] == "batch" for ent in e["entities"] for f in ent.get("findings", [])}
    assert not {"No SPF record", "No DMARC record"} & labels


async def test_an_address_at_an_ens_name_is_not_sent_anywhere(tmp_path):
    events, hosts, _ = await ens_run(tmp_path, "/investigate", {"value": "daniel@daniel-hart.eth", "kind": "auto", "depth": 1})
    assert events[0]["seed"]["type"] == "email"
    planned = {p["source_id"] for p in events[0]["plan"]}
    assert all(not REGISTRY[i].network for i in planned), planned
    assert hosts == []
    # the same address at an ordinary domain still goes to the mail and breach sources
    ordinary = Entity(type="email", value="daniel@example.com", seed=True)
    assert REGISTRY["mail_security"].applies_to(ordinary)
    assert not REGISTRY["mail_security"].applies_to(Entity(type="email", value="daniel@daniel-hart.eth", seed=True))


async def test_a_source_picked_for_an_ens_name_says_why_it_did_not_run(tmp_path):
    entity = {"type": "domain", "value": "pay.daniel-hart.eth", "confidence": "confirmed", "seed": True}
    events, hosts, sources = await ens_run(tmp_path, "/expand", {"entity": entity, "sources": ["dns"], "depth": 1})
    assert [p["source_id"] for p in events[0]["plan"]] == ["dns"]
    skipped = [e for e in events if e["event"] == "source" and e["source_id"] == "dns"]
    assert [(e["state"], e["error"]) for e in skipped] == [("skipped", ENS_SKIP)]
    assert hosts == []
    # and the picker can tell beforehand
    assert sources["ens"]["takes_ens"] is True and sources["dns"]["takes_ens"] is False


# ---------------------------------------------------------------- Ctx.idle()
async def test_idle_does_nothing_outside_a_run_slot():
    async with CTX.idle():
        pass


async def test_idle_gives_the_slot_back_and_takes_it_again():
    slots = RunSlots(1)
    slot = RunSlot(slots)
    await slot.take()
    assert slots.free == 0
    async with Ctx(net=None, dns=None, settings=Settings(), slot=slot).idle():  # type: ignore[arg-type]
        assert slots.free == 1 and not slot.held
    assert slots.free == 0 and slot.held
    slot.give()
    assert slots.free == 1


async def test_a_source_back_from_idle_goes_ahead_of_sources_not_started():
    slots = RunSlots(1)
    order: list[str] = []
    gated = RunSlot(slots)
    await gated.take()

    async def new(name: str) -> None:
        slot = RunSlot(slots)
        await slot.take()
        order.append(name)
        await asyncio.sleep(0.01)
        slot.give()

    first = asyncio.ensure_future(new("first"))
    await asyncio.sleep(0)
    async with Ctx(net=None, dns=None, settings=Settings(), slot=gated).idle():  # type: ignore[arg-type]
        await asyncio.sleep(0.005)  # "first" runs meanwhile
        later = [asyncio.ensure_future(new(n)) for n in ("second", "third")]
        await asyncio.sleep(0)
    order.append("gated")
    gated.give()
    await asyncio.gather(first, *later)
    assert order == ["first", "gated", "second", "third"]
    assert slots.free == 1


async def test_a_slot_handed_to_a_stopped_source_goes_to_the_next():
    slots = RunSlots(1)
    holder = RunSlot(slots)
    await holder.take()
    stopped = asyncio.ensure_future(RunSlot(slots).take(back=True))
    waiting = RunSlot(slots)
    after = asyncio.ensure_future(waiting.take())
    await asyncio.sleep(0)
    holder.give()  # handed to "stopped", which is cancelled before it runs again
    stopped.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await stopped
    await asyncio.wait_for(after, 1)
    assert waiting.held
    waiting.give()
    assert slots.free == 1


async def test_a_source_stopped_while_waiting_to_start_leaves_no_trace():
    slots = RunSlots(1)
    holder = RunSlot(slots)
    await holder.take()
    queued = asyncio.ensure_future(RunSlot(slots).take())
    await asyncio.sleep(0)
    queued.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await queued
    holder.give()
    assert slots.free == 1
    again = RunSlot(slots)
    await asyncio.wait_for(again.take(), 1)


async def test_a_source_stopped_while_idle_leaves_the_slots_as_they_were():
    slots = RunSlots(2)
    slot = RunSlot(slots)
    await slot.take()

    async def waits() -> None:
        async with Ctx(net=None, dns=None, settings=Settings(), slot=slot).idle():  # type: ignore[arg-type]
            await asyncio.sleep(10)

    task = asyncio.ensure_future(waits())
    await asyncio.sleep(0.01)
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    slot.give()  # what the runner does when the source ends
    assert slots.free == 2


GATED = _common.Service("gatetest", "Gate test", per=1, window=1.0, rate="one lookup a second")


def timing_sources(started: dict[str, float], t0: list[float]) -> list[Transform]:
    async def gated(entity: Entity, ctx: Ctx) -> Result:
        lookup = _common.Lookup(ctx, GATED, budget=4.0, requests=2)
        await lookup.get("https://gate.example/one")
        await lookup.get("https://gate.example/two")  # waits about 1 s for its turn
        return Result()

    def keyless(name: str):
        async def run(entity: Entity, ctx: Ctx) -> Result:
            started[name] = time.monotonic() - t0[0]
            await ctx.net.get(f"https://{name}.example/")
            return Result()

        return run

    return [
        Transform("gated", "Gated", frozenset({"domain"}), "waits on a rate gate", True, gated),
        *[Transform(n, n, frozenset({"domain"}), "keyless", True, keyless(n)) for n in ("first", "second", "third")],
    ]


async def run_timed(parallel: int) -> dict[str, float]:
    started: dict[str, float] = {}
    t0 = [0.0]
    settings = Settings(timeout=5.0)

    @contextlib.asynccontextmanager
    async def factory():
        async with Net(settings, Limiter(16), transport=httpx.MockTransport(lambda r: httpx.Response(200, json={}))) as net:
            yield Ctx(net=net, dns=FakeResolver(), settings=settings)

    root = Entity(type="domain", value="example.com", seed=True)
    run = Run(root, timing_sources(started, t0), RunConfig(depth=1, parallel=parallel), factory)
    t0[0] = time.monotonic()
    events = await events_of(run)
    assert [e for e in events if e["event"] == "source" and e["state"] == "error"] == []
    return started


async def test_keyless_sources_are_not_held_up_by_a_source_waiting_on_its_gate():
    started = await run_timed(parallel=1)
    # with one slot, the keyless sources only get it while the gated one waits for its turn
    assert set(started) == {"first", "second", "third"}
    assert max(started.values()) < 0.5, started


async def test_without_idle_the_gate_would_hold_the_slot(monkeypatch):
    monkeypatch.setattr(Ctx, "idle", lambda self: contextlib.nullcontext())
    started = await run_timed(parallel=1)
    assert min(started.values()) >= 0.8, started


async def test_the_gate_wait_still_counts_against_the_source(monkeypatch):
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(200, json={})

    async with make_ctx(handler) as ctx:
        lookup = _common.Lookup(ctx, GATED, budget=4.0, requests=2)
        t = time.monotonic()
        await lookup.get("https://gate.example/one")
        await lookup.get("https://gate.example/two")
        assert time.monotonic() - t >= 0.8
    assert len(calls) == 2


def busy_run(svc: _common.Service, sent: list[float], busy: float, timeout: float = 5.0, requests: int = 2) -> Run:
    """A depth-2 run on example.com: one source finds three subdomains, a gated source makes
    `requests` requests for every domain, and four keyless sources keep both slots busy for `busy` seconds
    each (in pairs, so two slots come free at the same moment)."""

    async def fan(entity: Entity, ctx: Ctx) -> Result:
        out = Result()
        if entity.seed:
            for i in range(3):
                out.link(entity, Entity(type="domain", value=f"s{i}.example.com", confidence="confirmed"), "subdomain")
        return out

    async def gated(entity: Entity, ctx: Ctx) -> Result:
        lookup = _common.Lookup(ctx, svc, budget=4.0, requests=requests)
        for i in range(requests):
            await lookup.get(f"https://gate.example/{i}")
        return Result()

    async def slow(entity: Entity, ctx: Ctx) -> Result:
        await asyncio.sleep(busy)
        return Result()

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(time.monotonic())
        return httpx.Response(200, json={})

    settings = Settings(timeout=timeout)

    @contextlib.asynccontextmanager
    async def factory():
        async with Net(settings, Limiter(16), transport=httpx.MockTransport(answer)) as net:
            yield Ctx(net=net, dns=FakeResolver(), settings=settings)

    pool = [
        Transform("fan", "Fan", frozenset({"domain"}), "finds subdomains", True, fan),
        Transform("gated", "Gated", frozenset({"domain"}), "waits on a rate gate", True, gated, budget=4.0),
        *[Transform(f"slow{i}", f"Slow {i}", frozenset({"domain"}), "keyless", True, slow, budget=4.0) for i in range(4)],
    ]
    root = Entity(type="domain", value="example.com", seed=True)
    return Run(root, pool, RunConfig(depth=2, timeout=timeout, parallel=2), factory)


def gated_outcomes(events: list[dict]) -> list[tuple[str, int, str | None]]:
    return [
        (e["state"], e.get("ms") or 0, e.get("error"))
        for e in events
        if e["event"] == "source" and e["source_id"] == "gated" and e["state"] not in ("queued", "running")
    ]


async def test_the_gate_keeps_its_spacing_while_the_slots_are_busy():
    svc = _common.Service("spacing", "Spacing test", per=1, window=0.3, rate="one lookup every 0.3 seconds")
    sent: list[float] = []
    events = await events_of(busy_run(svc, sent, busy=0.25))
    assert [state for state, _, _ in gated_outcomes(events)] == ["empty"] * 4
    assert len(sent) == 8
    gaps = [b - a for a, b in zip(sent, sent[1:])]
    assert min(gaps) >= 0.29, gaps


async def test_a_lookup_the_gate_refuses_says_so_at_once():
    svc = _common.Service("refusing", "Refusing test", per=1, window=100.0, rate="one lookup every 100 seconds")
    sent: list[float] = []
    events = await events_of(busy_run(svc, sent, busy=0.4, requests=1))
    outcomes = gated_outcomes(events)
    assert [state for state, _, _ in outcomes].count("empty") == 1
    refused = [o for o in outcomes if o[0] == "limited"]
    assert len(refused) == 3
    assert all(ms < 100 for _, ms, _ in refused), refused
    assert all("Try again in 2 minutes" in (error or "") for _, _, error in refused), refused


async def test_a_lookup_that_got_its_turn_is_not_starved_of_a_slot(monkeypatch):
    # one-second budgets: a lookup that queued behind every source not yet started after its
    # gate wait timed out with its turn in hand
    monkeypatch.setattr(runner, "MIN_BUDGET", 0.1)
    monkeypatch.setattr(_common, "MIN_BUDGET", 0.1)
    monkeypatch.setattr(Net, "deadline", property(lambda self: 0.1))
    svc = _common.Service("budget", "Budget test", per=1, window=1.0, rate="one lookup a second")
    sent: list[float] = []
    events = await events_of(busy_run(svc, sent, busy=0.15, timeout=0.25, requests=1))
    outcomes = gated_outcomes(events)
    assert [o for o in outcomes if o[0] == "error"] == []
    assert [state for state, _, _ in outcomes].count("empty") >= 2, outcomes


@pytest.mark.parametrize("seed", range(8))
async def test_slots_always_come_back_and_never_overflow(seed, monkeypatch):
    rng = random.Random(seed)
    monkeypatch.setattr(runner, "MIN_BUDGET", 0.05)
    running = {"now": 0, "max": 0}

    def maker(i: int) -> Transform:
        async def run(entity: Entity, ctx: Ctx) -> Result:
            running["now"] += 1
            running["max"] = max(running["max"], running["now"])
            try:
                out = Result()
                if not entity.depth or (entity.depth < 2 and rng.random() < 0.5):
                    for j in range(3):
                        value = f"h{i}-{j}-{rng.randrange(10**6)}.example.com"
                        out.link(entity, Entity(type="domain", value=value, confidence="confirmed"), "x")
                for _ in range(rng.randint(0, 3)):
                    running["now"] -= 1
                    try:
                        async with ctx.idle():
                            await asyncio.sleep(rng.random() * 0.03)
                    finally:
                        running["now"] += 1
                    await asyncio.sleep(rng.random() * 0.01)
                if rng.random() < 0.1:
                    raise RuntimeError("boom")
                return out
            finally:
                running["now"] -= 1

        return Transform(f"t{i}", f"T{i}", frozenset({"domain"}), "d", False, run, budget=rng.choice([0.002, 0.004, 1.0]))

    config = RunConfig(depth=3, timeout=10.0, parallel=2, frontier_caps={1: 10, 2: 10, 3: 10})
    run = Run(Entity(type="domain", value="example.com", seed=True), [maker(i) for i in range(5)], config, lambda: static_ctx(CTX))
    cancel_at = rng.choice([None, 0.05, 0.15])
    t0 = time.monotonic()

    async def consume() -> None:
        async for _ in run.stream():
            if cancel_at and time.monotonic() - t0 > cancel_at:
                run.cancel()
                break

    await asyncio.wait_for(consume(), timeout=30)
    for _ in range(50):
        if run._task is None or run._task.done():  # noqa: SLF001
            break
        await asyncio.sleep(0.02)
    slots = run._slots  # noqa: SLF001
    assert slots is not None and slots.free == 2
    assert running["max"] <= 2


@pytest.mark.parametrize("source_id", ["hunter_verify"])
def test_keyed_sources_that_reach_the_target_are_active(source_id):
    assert REGISTRY[source_id].active
