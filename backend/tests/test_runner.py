"""The depth engine, driven by fake transforms so every case is deterministic."""
import asyncio
from collections import Counter

from app import sse
from engine.registry import Ctx, Result, SourceError, SourceLimited, Transform
from engine.runner import Run, RunConfig, static_ctx
from engine.settings import Settings
from engine.types import Entity

CTX = Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]


class Fakes:
    """A tiny world: what each fake transform returns, and how often each ran on what."""

    def __init__(self):
        self.calls: Counter[tuple[str, str]] = Counter()
        self.cancelled: list[str] = []

    def transform(self, id_: str, accepts: set[str], produce, *, delay: float = 0.0) -> Transform:
        async def run(entity: Entity, ctx: Ctx) -> Result:
            self.calls[(id_, entity.id)] += 1
            try:
                if delay:
                    await asyncio.sleep(delay)
            except asyncio.CancelledError:
                self.cancelled.append(id_)
                raise
            out = Result()
            for child in produce(entity):
                out.link(entity, child, "found")
            return out

        return Transform(id=id_, name=id_.title(), accepts=frozenset(accepts), description="", network=False, run=run)

    def ran(self, id_: str) -> int:
        return sum(n for (t, _), n in self.calls.items() if t == id_)


def E(type_, value, **kw) -> Entity:
    return Entity(type=type_, value=value, **kw)


def seed(type_="username", value="probe") -> Entity:
    return Entity(type=type_, value=value, seed=True, depth=0)


async def collect(run: Run) -> list[dict]:
    return [ev async for ev in run.stream()]


def make_run(root, transforms, **config) -> Run:
    return Run(root, transforms, RunConfig(**config), lambda: static_ctx(CTX))


def world(f: Fakes) -> list[Transform]:
    return [
        f.transform(
            "user",
            {"username"},
            lambda e: [
                E("email", "probe@example.com", confidence="confirmed"),
                E("domain", "example.com", confidence="confirmed"),
                E("username", "guess", confidence="unverified"),
                E("username", "proven", confidence="confirmed"),
                E("username", "maybe", confidence="likely"),
                E("name", "Pro Be", confidence="confirmed"),
            ],
        ),
        f.transform("mail", {"email"}, lambda e: [E("ip", "203.0.113.9", confidence="confirmed")]),
        f.transform("dom", {"domain"}, lambda e: [E("ip", "203.0.113.9", confidence="confirmed")]),
        f.transform("ipx", {"ip"}, lambda e: [E("org", "Example Net")]),
        f.transform("names", {"name"}, lambda e: [E("username", "x")]),
    ]


async def test_depth_one_only_touches_the_seed():
    f = Fakes()
    events = await collect(make_run(seed(), world(f), depth=1))
    assert set(f.calls) == {("user", "username:probe")}
    assert events[0]["event"] == "start" and events[-1]["event"] == "done"
    assert events[-1]["entities"] == 6


async def test_depth_two_pivots_only_trustworthy_entities():
    f = Fakes()
    await collect(make_run(seed(), world(f), depth=2))
    ran_on = {entity for (_, entity) in f.calls}
    assert "email:probe@example.com" in ran_on and "domain:example.com" in ran_on
    assert "username:proven" in ran_on
    assert "username:guess" not in ran_on  # unverified
    assert "username:maybe" not in ran_on  # usernames need confirmed
    assert "name:pro be" not in ran_on  # names are never auto-pivoted
    assert f.ran("ipx") == 0  # the ip is two hops away


async def test_depth_three_reaches_further_and_never_repeats_a_pair():
    f = Fakes()
    await collect(make_run(seed(), world(f), depth=3))
    # the same ip arrives from both the email and the domain, but is expanded once
    assert f.calls[("ipx", "ip:203.0.113.9")] == 1
    assert all(n == 1 for n in f.calls.values())


async def test_frontier_caps():
    f = Fakes()
    many = f.transform("fan", {"username"}, lambda e: [E("domain", f"d{i}.example.com") for i in range(30)])
    sub = f.transform("sub", {"domain"}, lambda e: [E("email", f"m{i}@{e.value}") for i in range(3)])
    leaf = f.transform("leaf", {"email"}, lambda e: [])
    await collect(make_run(seed(), [many, sub, leaf], depth=3))
    assert f.ran("sub") == 20  # hop 1 cap
    assert f.ran("leaf") == 8  # hop 2 cap


async def test_entity_cap_truncates():
    f = Fakes()
    many = f.transform("fan", {"username"}, lambda e: [E("domain", f"d{i}.example.com") for i in range(80)])
    events = await collect(make_run(seed(), [many], depth=1, max_entities=50))
    done = events[-1]
    assert done["entities"] == 50 and done["truncated"] is True
    batch = next(ev for ev in events if ev["event"] == "batch")
    assert len(batch["entities"]) == 50 and len(batch["edges"]) == 50


async def test_event_shapes_and_states():
    f = Fakes()

    async def boom(entity, ctx):
        raise SourceError("nope")

    async def slow_down(entity, ctx):
        raise SourceLimited("later")

    async def noted(entity, ctx):
        return Result(note="3 of 9 sites could not be checked")

    ts = [
        f.transform("ok", {"username"}, lambda e: [E("email", "a@b.co")]),
        Transform("bad", "Bad", frozenset({"username"}), "", False, boom),
        Transform("lim", "Lim", frozenset({"username"}), "", False, slow_down),
        Transform("note", "Note", frozenset({"username"}), "", False, noted),
        f.transform("off", {"username"}, lambda e: []),
    ]
    events = await collect(make_run(seed(), ts, depth=1, disabled=frozenset({"off"})))
    start = events[0]
    assert start["seed"]["id"] == "username:probe" and start["seed"]["seed"] is True and start["seed"]["depth"] == 0
    assert [p["source_id"] for p in start["plan"]] == ["ok", "bad", "lim", "note", "off"]
    final = {ev["source_id"]: ev for ev in events if ev["event"] == "source" and ev["state"] not in ("queued", "running")}
    assert final["ok"]["state"] == "done" and final["ok"]["count"] == 1 and "ms" in final["ok"]
    assert final["bad"]["state"] == "error" and final["bad"]["error"] == "nope"
    assert final["lim"]["state"] == "limited"
    assert final["note"]["state"] == "empty" and final["note"]["error"] == "3 of 9 sites could not be checked"
    assert final["off"]["state"] == "skipped"
    assert f.ran("off") == 0
    batch = next(ev for ev in events if ev["event"] == "batch")
    assert batch["parent"] == "username:probe" and batch["depth"] == 1
    child = batch["entities"][0]
    assert child["id"] == "email:a@b.co" and child["depth"] == 1 and child["source"] == "Ok"
    assert batch["edges"][0] == {"id": "username:probe>email:a@b.co", "source": "username:probe", "target": "email:a@b.co", "label": "found"}


async def test_only_restricts_sources():
    f = Fakes()
    ts = world(f)
    await collect(make_run(seed(), ts, depth=2, only=frozenset({"user"})))
    assert set(t for t, _ in f.calls) == {"user"}


async def test_closing_the_stream_cancels_running_transforms():
    f = Fakes()
    slow = f.transform("slow", {"username"}, lambda e: [], delay=30)
    run = make_run(seed(), [slow], depth=1)
    stream = run.stream()
    seen = []
    async for ev in stream:
        seen.append(ev)
        if ev["event"] == "source" and ev["state"] == "running":
            break
    await stream.aclose()
    await asyncio.sleep(0.05)
    assert f.cancelled == ["slow"]
    assert run.pending == 0


async def test_annotations_merge_into_the_root():
    async def annotate(entity, ctx):
        out = Result()
        out.annotate(entity, props={"k": "v"})
        return out

    ts = [Transform("ann", "Ann", frozenset({"username"}), "", False, annotate)]
    events = await collect(make_run(seed(), ts, depth=1))
    batch = next(ev for ev in events if ev["event"] == "batch")
    assert batch["entities"][0]["id"] == "username:probe" and batch["entities"][0]["props"] == {"k": "v"}
    assert batch["edges"] == []
    assert events[-1]["entities"] == 0


async def test_alias_keeps_the_board_id():
    f = Fakes()
    t = f.transform("user", {"username"}, lambda e: [E("email", "a@b.co")])
    root = Entity(type="username", value="probe", id="username:Probe-from-board", depth=2)
    run = Run(root, [t], RunConfig(depth=1), lambda: static_ctx(CTX), aliases={"username:probe": root.id})
    events = await collect(run)
    batch = next(ev for ev in events if ev["event"] == "batch")
    assert batch["parent"] == "username:Probe-from-board" and batch["depth"] == 3
    assert batch["edges"][0]["source"] == "username:Probe-from-board"


async def test_closing_the_http_stream_cancels_the_run():
    f = Fakes()
    slow = f.transform("slow", {"username"}, lambda e: [], delay=30)
    run = make_run(seed(), [slow], depth=1)
    frames = sse(run)
    async for frame in frames:
        if '"state":"running"' in frame:
            break
    await frames.aclose()
    await asyncio.sleep(0.05)
    assert f.cancelled == ["slow"] and run.pending == 0
