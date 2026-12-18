"""The run engine: fan an entity out across its transforms, pivot breadth first, stream events.

Events follow RunEvent in src/engine/types.ts. A run never executes the same
(source, entity) pair twice, never adds more than max_entities new entities,
and only auto-pivots on entities that are both useful and trustworthy:
emails, domains, IPs and crypto addresses unless marked unverified, and
usernames/accounts only when confirmed. Names and people are never pivoted
automatically; a person has to ask for that.
"""
from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import logging
import time
import uuid
from collections import Counter
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import Any

from .net import BadResponse, FetchError
from .registry import Ctx, Result, RunSlot, RunSlots, SourceError, SourceLimited, SourceSkipped, Transform
from .resolver import DnsError
from .types import CONFIDENCE_RANK, Edge, Entity

log = logging.getLogger("vantage.runner")

PIVOT_TYPES = frozenset({"email", "domain", "ip", "crypto"})
CONFIRMED_ONLY_TYPES = frozenset({"username", "account"})
# how many entities may be expanded at each hop away from the root
FRONTIER_CAPS: dict[int, int] = {1: 20, 2: 8}
PARALLEL_TRANSFORMS = 6
MIN_BUDGET = 15.0

_END = object()


@dataclass(frozen=True)
class RunConfig:
    depth: int = 1
    max_entities: int = 500
    timeout: float = 10.0
    disabled: frozenset[str] = frozenset()
    only: frozenset[str] | None = None
    frontier_caps: dict[int, int] = field(default_factory=lambda: dict(FRONTIER_CAPS))
    parallel: int = PARALLEL_TRANSFORMS


@dataclass
class _Outcome:
    transform: Transform
    entity: Entity
    result: Result | None
    state: str
    ms: int
    error: str | None = None


def pivotable(entity: Entity) -> bool:
    """May the engine expand this entity without being asked to?"""
    if entity.confidence == "unverified":
        return False
    if entity.type in PIVOT_TYPES:
        return True
    if entity.type in CONFIRMED_ONLY_TYPES:
        return entity.confidence == "confirmed"
    return False


def merge_into(prev: Entity, nxt: Entity) -> bool:
    """Fold nxt into prev the way src/store/merge.ts does. Returns True when prev changed."""
    before = prev.to_dict()
    for name in nxt.sources or ([nxt.source] if nxt.source else []):
        if name and name not in prev.sources:
            prev.sources.append(name)
    if prev.label == prev.value and nxt.label != nxt.value:
        prev.label = nxt.label
    prev.props = {**nxt.props, **prev.props}
    seen = {(f.label, f.value) for f in prev.findings}
    for f in nxt.findings:
        if (f.label, f.value) not in seen:
            seen.add((f.label, f.value))
            prev.findings.append(f)
    seen_t = {(t.label, t.at) for t in prev.times}
    for t in nxt.times:
        if (t.label, t.at) not in seen_t:
            seen_t.add((t.label, t.at))
            prev.times.append(t)
    if nxt.confidence and (
        prev.confidence is None or CONFIDENCE_RANK[nxt.confidence] > CONFIDENCE_RANK[prev.confidence]
    ):
        prev.confidence = nxt.confidence
        prev.method = nxt.method or prev.method
    elif not prev.method and nxt.method:
        prev.method = nxt.method
    prev.geo = prev.geo or nxt.geo
    prev.avatar = prev.avatar or nxt.avatar
    prev.url = prev.url or nxt.url
    return prev.to_dict() != before


class Run:
    """One streaming investigation. Use stream(); closing it cancels everything still running."""

    def __init__(
        self,
        root: Entity,
        transforms: list[Transform],
        config: RunConfig,
        ctx_factory: Callable[[], AbstractAsyncContextManager[Ctx]],
        *,
        aliases: dict[str, str] | None = None,
    ):
        self.id = uuid.uuid4().hex[:12]
        self.root = root
        self.config = config
        self._transforms = [t for t in transforms if config.only is None or t.id in config.only]
        self._ctx_factory = ctx_factory
        self._aliases = dict(aliases or {})
        self._queue: asyncio.Queue[Any] = asyncio.Queue()
        self._entities: dict[str, Entity] = {root.id: root}
        self._edges: set[str] = set()
        self._ran: set[tuple[str, str]] = set()
        self._expanded: set[str] = set()
        self._per_hop: Counter[int] = Counter()
        self._pending: set[asyncio.Task[_Outcome]] = set()
        self._sources_used: set[str] = set()
        self._added = 0
        self._truncated = False
        self._task: asyncio.Task[None] | None = None
        self._cancelled = False
        self._slots: RunSlots | None = None
        self._ctx: Ctx | None = None
        self._started = 0.0
        if root.depth is None:
            root.depth = 0
        if root.source:
            root.sources = [root.source]

    # ------------------------------------------------------------ public
    async def stream(self) -> AsyncIterator[dict[str, Any]]:
        self._task = asyncio.ensure_future(self._execute())
        try:
            while True:
                ev = await self._queue.get()
                if ev is _END:
                    return
                yield ev
        finally:
            self.cancel()

    async def next_event(self, timeout: float | None = None) -> dict[str, Any] | None:
        """Pull one event; None once the run has finished. Raises TimeoutError when idle."""
        if self._task is None:
            self._task = asyncio.ensure_future(self._execute())
        ev = await asyncio.wait_for(self._queue.get(), timeout) if timeout else await self._queue.get()
        if ev is _END:
            self._queue.put_nowait(_END)  # keep answering None
            return None
        return ev

    def cancel(self) -> None:
        # Closing the HTTP stream reaches here twice (the response's generator and
        # the run's own stream both clean up). A second cancel arriving while the
        # run is draining its lookups would cut the drain short, so act once.
        if self._cancelled:
            return
        self._cancelled = True
        for t in list(self._pending):
            t.cancel()
        if self._task is not None and not self._task.done():
            self._task.cancel()

    @property
    def pending(self) -> int:
        return len(self._pending)

    # ------------------------------------------------------------ engine
    async def _execute(self) -> None:
        self._started = time.monotonic()
        self._slots = RunSlots(self.config.parallel)
        try:
            plan = self._root_plan()
            self._emit(
                {
                    "event": "start",
                    "run_id": self.id,
                    "seed": self.root.to_dict(),
                    "plan": [self._plan_item(t, self.root) for t in plan],
                }
            )
            async with self._ctx_factory() as ctx:
                self._ctx = ctx
                try:
                    self._expand(self.root, plan=plan)
                    while self._pending:
                        done, _ = await asyncio.wait(self._pending, return_when=asyncio.FIRST_COMPLETED)
                        for task in done:
                            self._pending.discard(task)
                            self._absorb(task.result())
                finally:
                    await self._drain()
            self._emit(
                {
                    "event": "done",
                    "entities": self._added,
                    "findings": sum(len(e.findings) for e in self._entities.values()),
                    "sources": len(self._sources_used),
                    "ms": self._elapsed_ms(),
                    "truncated": self._truncated,
                }
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("run %s failed", self.id)
            self._emit({"event": "error", "message": "The lookup engine hit an unexpected error and stopped this run."})
        finally:
            self._queue.put_nowait(_END)

    async def _drain(self) -> None:
        if not self._pending:
            return
        # Forget them before waiting: if this wait is itself interrupted, every
        # lookup has still been told to stop and none is left counted as running.
        tasks = list(self._pending)
        self._pending.clear()
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def _root_plan(self) -> list[Transform]:
        return [t for t in self._transforms if t.applies_to(self.root)]

    def _plan_item(self, t: Transform, e: Entity) -> dict[str, Any]:
        return {"source_id": t.id, "name": t.name, "entity_id": e.id, "depth": e.depth or 0}

    def _hop(self, e: Entity) -> int:
        return (e.depth or 0) - (self.root.depth or 0)

    def _expand(self, entity: Entity, plan: list[Transform] | None = None) -> None:
        if entity.id in self._expanded or self._truncated:
            return
        hop = self._hop(entity)
        if hop >= self.config.depth:
            return
        if hop > 0:
            if not pivotable(entity):
                return
            if self._per_hop[hop] >= self.config.frontier_caps.get(hop, 0):
                return
        if plan is not None:
            candidates = plan
        else:
            # a root_only source runs on the entity the person asked about, never on what a run finds
            candidates = [t for t in self._transforms if t.applies_to(entity) and not (hop > 0 and t.root_only)]
        runnable = [t for t in candidates if (t.id, entity.id) not in self._ran]
        if not runnable:
            return
        self._expanded.add(entity.id)
        if hop > 0:
            self._per_hop[hop] += 1
        for t in runnable:
            self._ran.add((t.id, entity.id))
            if t.id in self.config.disabled:
                # only worth telling the person about for the entity they asked about
                if hop == 0:
                    self._emit_source(t, entity, "skipped", error="Turned off in settings")
                continue
            if hop > 0:
                self._emit_source(t, entity, "queued")
            task = asyncio.ensure_future(self._invoke(t, entity))
            self._pending.add(task)

    async def _invoke(self, t: Transform, entity: Entity) -> _Outcome:
        assert self._slots is not None and self._ctx is not None
        # the source can give its slot back while it waits on a rate gate (Ctx.idle)
        slot = RunSlot(self._slots)
        await slot.take()
        try:
            self._emit_source(t, entity, "running")
            started = time.monotonic()
            budget = max(MIN_BUDGET, t.budget * self.config.timeout)
            ctx = dataclasses.replace(self._ctx, slot=slot)

            def outcome(result: Result | None, state: str, error: str | None = None) -> _Outcome:
                ms = int((time.monotonic() - started) * 1000)
                return _Outcome(t, entity, result, state, ms, error)

            try:
                result = await asyncio.wait_for(t.run(entity, ctx), timeout=budget)
            except SourceLimited as exc:
                return outcome(None, "limited", str(exc) or "Rate limited, try again later")
            except SourceSkipped as exc:
                return outcome(None, "skipped", str(exc) or None)
            except SourceError as exc:
                return outcome(None, "error", str(exc) or "The source did not answer")
            except asyncio.TimeoutError:
                return outcome(None, "error", f"Gave up after {int(budget)} seconds")
            except FetchError as exc:
                return outcome(None, "error", str(exc))
            except (BadResponse, DnsError) as exc:
                return outcome(None, "error", str(exc))
            except Exception as exc:
                log.exception("transform %s failed on %s", t.id, entity.id)
                return outcome(None, "error", f"Unexpected error ({exc.__class__.__name__})")
            return outcome(result if result is not None else Result(), "done")
        finally:
            slot.give()

    def _absorb(self, o: _Outcome) -> None:
        self._sources_used.add(o.transform.id)
        if o.result is None:
            self._emit_source(o.transform, o.entity, o.state, ms=o.ms, error=o.error, count=0)
            return
        reported, fresh_or_changed = self._take_entities(o)
        edges = self._take_edges(o.result.edges)
        if reported or edges:
            self._emit(
                {
                    "event": "batch",
                    "source_id": o.transform.id,
                    "name": o.transform.name,
                    "parent": o.entity.id,
                    "depth": (o.entity.depth or 0) + 1,
                    "entities": [e.to_dict() for e in reported],
                    "edges": [ed.to_dict() for ed in edges],
                }
            )
        state = "done" if reported else "empty"
        self._emit_source(o.transform, o.entity, state, ms=o.ms, count=len(reported), error=o.result.note)
        for e in fresh_or_changed:
            self._expand(e)

    def _canonical(self, entity_id: str) -> str:
        return self._aliases.get(entity_id, entity_id)

    def _take_entities(self, o: _Outcome) -> tuple[list[Entity], list[Entity]]:
        assert o.result is not None
        name = o.transform.name
        child_depth = (o.entity.depth or 0) + 1
        reported: dict[str, Entity] = {}
        touched: list[Entity] = []
        for raw in o.result.entities:
            raw.id = self._canonical(raw.id)
            if not raw.source:
                raw.source = name
            if not raw.sources:
                raw.sources = [raw.source]
            existing = self._entities.get(raw.id)
            if existing is not None:
                if merge_into(existing, raw) or raw.id != o.entity.id:
                    reported[existing.id] = existing
                touched.append(existing)
                continue
            if self._added >= self.config.max_entities:
                self._truncated = True
                continue
            raw.depth = child_depth
            raw.seed = False
            self._entities[raw.id] = raw
            self._added += 1
            reported[raw.id] = raw
            touched.append(raw)
        return list(reported.values()), touched

    def _take_edges(self, edges: list[Edge]) -> list[Edge]:
        out: list[Edge] = []
        for ed in edges:
            src, dst = self._canonical(ed.source), self._canonical(ed.target)
            if src == dst or src not in self._entities or dst not in self._entities:
                continue
            edge = Edge(src, dst, ed.label)
            if edge.id in self._edges:
                continue
            self._edges.add(edge.id)
            out.append(edge)
        return out

    # ------------------------------------------------------------ events
    def _emit(self, ev: dict[str, Any]) -> None:
        self._queue.put_nowait(ev)

    def _emit_source(
        self,
        t: Transform,
        e: Entity,
        state: str,
        *,
        count: int | None = None,
        ms: int | None = None,
        error: str | None = None,
    ) -> None:
        ev: dict[str, Any] = {
            "event": "source",
            "source_id": t.id,
            "name": t.name,
            "entity_id": e.id,
            "depth": e.depth or 0,
            "state": state,
        }
        if count is not None:
            ev["count"] = count
        if ms is not None:
            ev["ms"] = ms
        if error:
            ev["error"] = error
        self._emit(ev)

    def _elapsed_ms(self) -> int:
        return int((time.monotonic() - self._started) * 1000)


@contextlib.asynccontextmanager
async def static_ctx(ctx: Ctx) -> AsyncIterator[Ctx]:
    """For tests and local-only runs: a context that needs no setup."""
    yield ctx
