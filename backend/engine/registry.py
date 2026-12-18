"""Transform registry and the small vocabulary transforms use to report back."""
from __future__ import annotations

import asyncio
import collections
import contextlib
import dataclasses
import functools
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import quote, quote_plus

from . import credentials
from .types import ENS_NAME, ENTITY_TYPES, Edge, Entity, Finding, GeoPoint, TimePoint, ens_name

if TYPE_CHECKING:
    from .net import Net
    from .resolver import Resolver
    from .settings import Settings


class SourceError(Exception):
    """The source could not answer. The message is shown next to the source."""


class SourceLimited(SourceError):
    """The source is rate limiting this machine."""


class SourceSkipped(SourceError):
    """The source does not apply to this input after all (e.g. a proxy blocks it)."""


# What a keyed source reports, as state "skipped", when its key has not been saved.
NEEDS_KEY = "Needs an API key. Add it in Settings > API keys."
# Stands in for a key wherever one would otherwise end up in a message or a result.
KEY_MASK = "[API key]"


class RunKeys:
    """The API keys one run has read. A run has one Ctx, and with it one RunKeys, so each key is
    read from the store once per run however many entities its sources take.

    A store that fails (a locked keyring the person did not unlock) is not asked again in the
    same run, for any key: every keyed source that run is skipped with the store's reason.
    """

    def __init__(self) -> None:
        self._read: dict[str, tuple[str | None, str | None]] = {}  # name -> (value, why it cannot be used)
        self._locks: dict[str, asyncio.Lock] = {}
        self._failure: str | None = None

    def __repr__(self) -> str:  # never the values
        return f"RunKeys({len(self._read)} read)"

    async def get(self, name: str) -> str:
        """The key for name, or SourceSkipped with the reason there is none."""
        if name not in self._read:
            lock = self._locks.setdefault(name, asyncio.Lock())
            async with lock:
                if name not in self._read:
                    self._read[name] = await self._load(name)
        value, problem = self._read[name]
        if value is None:
            raise SourceSkipped(problem or NEEDS_KEY)
        return value

    async def _load(self, name: str) -> tuple[str | None, str | None]:
        if self._failure is not None:
            return None, self._failure
        try:
            value = await asyncio.to_thread(credentials.read_key, name)
        except credentials.UnknownKey as exc:  # this name only; the store itself is fine
            return None, str(exc)
        except credentials.CredentialError as exc:
            self._failure = str(exc)
            return None, self._failure
        return (value, None) if value else (None, NEEDS_KEY)


class RunSlots:
    """A run's parallel slots. A source coming back from Ctx.idle() gets the next free slot ahead
    of sources that have not started yet: otherwise it would queue behind all of them and its
    rate-gate turn, already reserved, would pass while it waits."""

    def __init__(self, n: int):
        self.size = max(1, n)
        self.free = self.size
        self._back: collections.deque[asyncio.Future[None]] = collections.deque()
        self._new: collections.deque[asyncio.Future[None]] = collections.deque()

    async def acquire(self, back: bool = False) -> None:
        # a free slot means nobody is queued: release() hands slots straight to waiters
        if self.free:
            self.free -= 1
            return
        waiter: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        queue = self._back if back else self._new
        queue.append(waiter)
        try:
            await waiter
        except asyncio.CancelledError:
            if waiter.done() and not waiter.cancelled():
                self.release()  # handed over just as it was stopped: pass it on
            else:
                with contextlib.suppress(ValueError):
                    queue.remove(waiter)
            raise

    def release(self) -> None:
        for queue in (self._back, self._new):
            while queue:
                waiter = queue.popleft()
                if not waiter.done():
                    waiter.set_result(None)
                    return
        self.free += 1


class RunSlot:
    """One of a run's parallel slots, held by a source while it runs."""

    def __init__(self, slots: RunSlots):
        self._slots = slots
        self.held = False

    async def take(self, back: bool = False) -> None:
        await self._slots.acquire(back)
        self.held = True

    def give(self) -> None:
        if self.held:
            self.held = False
            self._slots.release()

    @contextlib.asynccontextmanager
    async def idle(self) -> AsyncIterator[None]:
        if not self.held:
            yield
            return
        self.give()
        cancelled = False
        try:
            yield
        except asyncio.CancelledError:
            # the source is being stopped: it will not need the slot again
            cancelled = True
            raise
        finally:
            if not cancelled:
                await self.take(back=True)


@dataclass
class Ctx:
    """What a transform gets besides its input entity. The engine makes one per run."""

    net: "Net"
    dns: "Resolver"
    settings: "Settings"
    # The saved API key, for a source registered with needs_key and only while it
    # runs; None for every other source. Never put it in a result or a message.
    key: str | None = field(default=None, repr=False)
    # The keys this run has read (see RunKeys); copies made with dataclasses.replace share it.
    keys: RunKeys = field(default_factory=RunKeys, repr=False, compare=False)
    # The run slot the source holds while it runs (the runner sets it on a copy per source).
    slot: RunSlot | None = field(default=None, repr=False, compare=False)

    def idle(self) -> AbstractAsyncContextManager[None]:
        """Give the run slot back while waiting for something other than the network (a
        service's rate gate), so the run's other sources are not held up. The slot is taken
        again afterwards, ahead of sources still waiting to start, but that can still take
        until one of them finishes: decide anything that can fail at once (a refusal) before
        going idle, and check timing again afterwards. Does nothing outside a run slot."""
        return self.slot.idle() if self.slot is not None else contextlib.nullcontext()


@dataclass
class Result:
    entities: list[Entity] = field(default_factory=list)
    edges: list[Edge] = field(default_factory=list)
    # shown next to the source without failing it, e.g. "7 of 68 sites could not be checked"
    note: str | None = None

    def link(self, parent: Entity | str, child: Entity, label: str | None = None) -> Entity:
        """Add child and an edge parent -> child. Returns child for chaining."""
        self.entities.append(child)
        parent_id = parent if isinstance(parent, str) else parent.id
        if parent_id != child.id:
            self.edges.append(Edge(parent_id, child.id, label))
        return child

    def annotate(
        self,
        target: Entity,
        *,
        findings: Iterable[Finding] = (),
        props: dict[str, Any] | None = None,
        times: Iterable[TimePoint] = (),
        geo: GeoPoint | None = None,
        avatar: str | None = None,
        url: str | None = None,
    ) -> Entity:
        """Report extra facts about an entity that already exists (usually the input).

        The engine merges it into the existing node instead of adding a new one.
        """
        note = Entity(
            type=target.type,
            value=target.value,
            label=target.label,
            id=target.id,
            props=dict(props or {}),
            findings=list(findings),
            times=list(times),
            geo=geo,
            avatar=avatar,
            url=url,
        )
        self.entities.append(note)
        return note


TransformFn = Callable[[Entity, Ctx], Awaitable[Result]]


@dataclass(frozen=True)
class Transform:
    id: str
    name: str
    accepts: frozenset[str]
    description: str
    network: bool
    run: TransformFn
    # extra check on the entity, for transforms that only handle some values of a type
    when: Callable[[Entity], bool] | None = None
    # how long the transform may take, as a multiple of the request timeout
    budget: float = 4.0
    # the credentials.KEYS name of the API key this source needs, or None for keyless sources
    needs_key: str | None = None
    # True for techniques that touch the target itself beyond ordinary public lookups
    # (subdomain brute force, probing its hosts); these start switched off in settings
    active: bool = False
    # True for a source that spends paid API credits on each lookup; it starts switched off
    paid: bool = False
    # True for a heavy source that only runs on the entity the person asked about (the search
    # or the expanded entity), never on entities a run finds on the way
    root_only: bool = False
    # True for a source that can look up ENS names (ada-quill.eth). Every other source taking
    # domains is never offered one: .eth is not in the DNS.
    takes_ens: bool = False

    def __post_init__(self) -> None:
        # a copy made with dataclasses.replace() arrives with run already wrapped: wrap the
        # source's own function again only when the key changed, and unwrap it when it went
        wrapped_for = getattr(self.run, "_vantage_key", None)
        if wrapped_for == self.needs_key:
            return
        inner = getattr(self.run, "_vantage_inner", self.run)
        object.__setattr__(self, "run", keyed(inner, self.needs_key) if self.needs_key else inner)

    def applies_to(self, entity: Entity) -> bool:
        if entity.type not in self.accepts or self.refuses_ens(entity):
            return False
        return self.when is None or bool(self.when(entity))

    def refuses_ens(self, entity: Entity) -> bool:
        """entity is an ENS name, or an address at one, that this source has no way to look up:
        such names are not on the DNS, and asking about them would only send them out."""
        if self.takes_ens:
            return False
        if ens_name(entity) is not None:
            return True
        return self.network and entity.type == "email" and _at_ens_name(entity.value)

    def info(self, enabled: bool) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "accepts": sorted(self.accepts),
            "description": self.description,
            "network": self.network,
            "enabled": enabled,
            "needs_key": self.needs_key,
            "active": self.active,
            "paid": self.paid,
            "takes_ens": self.takes_ens,
            # the chains a crypto source answers for (from its is_chain check), None for any
            "chains": sorted(getattr(self.when, "chains", ())) or None,
        }


def _at_ens_name(address: str) -> bool:
    domain = address.rpartition("@")[2].strip().lower().rstrip(".")
    return len(domain) <= 255 and ENS_NAME.fullmatch(domain) is not None


# What the run reports for a source the person picked that cannot take the ENS name.
ENS_SKIP = "ENS names are not on the DNS, so this source has nothing to look up. The ENS source reads them."


# ---------------------------------------------------------------- keyed sources
def keyed(fn: TransformFn, key_name: str) -> TransformFn:
    """Wrap a keyed source's run function so the key is read from the credential store
    (once per run, through ctx.keys) just before it runs and handed over as ctx.key.

    Without a saved key the source never runs: it reports state "skipped" with NEEDS_KEY.
    (A run normally leaves such a source out from the start; see keys_missing.) The key is
    masked out of anything the source returns or raises, so a key sent in a query string
    cannot reach the board, the activity log or the engine's own log.
    """

    @functools.wraps(fn)
    async def run(entity: Entity, ctx: Ctx) -> Result:
        keys = getattr(ctx, "keys", None)
        key = await (keys if isinstance(keys, RunKeys) else RunKeys()).get(key_name)
        try:
            result = await fn(entity, dataclasses.replace(ctx, key=key))
        except Exception as exc:
            if _mentions(exc, key):
                kind = type(exc) if isinstance(exc, SourceError) else SourceError
                raise kind(masked(str(exc), key_forms(key))) from None
            raise
        return mask_key(result, key) if result is not None else Result()

    run._vantage_key = key_name  # type: ignore[attr-defined]
    run._vantage_inner = fn  # type: ignore[attr-defined]
    return run


def key_forms(key: str) -> tuple[str, ...]:
    """key as it can appear in text: as is, and URL-encoded the ways a query string or a
    service echoing the request URL writes it (with upper- or lowercase hex)."""
    if not key:
        return ()
    forms = [key]
    for encoded in (quote(key, safe=""), quote_plus(key, safe=""), quote(key)):
        forms += [encoded, _lower_hex(encoded)]
    # longest first, so a form that contains another is replaced whole
    return tuple(sorted(dict.fromkeys(forms), key=len, reverse=True))


def _lower_hex(text: str) -> str:
    return re.sub(r"%[0-9A-F]{2}", lambda m: m.group(0).lower(), text)


def masked(text: str, forms: tuple[str, ...]) -> str:
    for form in forms:
        if form in text:
            text = text.replace(form, KEY_MASK)
    return text


def _holds(text: str, forms: tuple[str, ...]) -> bool:
    return any(form in text for form in forms)


def _mentions(exc: BaseException, key: str) -> bool:
    """Does key, in any of its forms, appear in exc or in the chain a traceback of it would print?"""
    forms = key_forms(key)
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if _holds(str(cur), forms) or any(_holds(repr(a), forms) for a in cur.args):
            return True
        cur = cur.__cause__ if cur.__cause__ is not None else (None if cur.__suppress_context__ else cur.__context__)
    return False


def mask_key(result: Result, key: str) -> Result:
    """result with every copy of key (as is or URL-encoded, see key_forms), in every text
    field, replaced by KEY_MASK.

    An entity whose value or id holds the key is dropped, with every edge to or from it (its
    id is how the board knows it, so it cannot be rewritten). credentials.MIN_KEY keeps keys
    long enough that this never touches ordinary text.
    """
    if not key:
        return result
    forms = key_forms(key)

    def scrub(v: Any) -> Any:
        if isinstance(v, str):
            return masked(v, forms)
        if isinstance(v, list):
            return [scrub(x) for x in v]
        if isinstance(v, tuple):
            return tuple(scrub(x) for x in v)
        if isinstance(v, dict):
            return {scrub(k): scrub(x) for k, x in v.items()}
        if dataclasses.is_dataclass(v) and not isinstance(v, type):
            return dataclasses.replace(v, **{f.name: scrub(getattr(v, f.name)) for f in dataclasses.fields(v) if f.init})
        return v

    kept: list[Entity] = []
    dropped: set[str] = set()
    for e in result.entities:
        if _holds(e.value, forms) or _holds(e.id, forms):
            dropped.add(e.id)
            continue
        for f in dataclasses.fields(e):
            if f.name not in ("type", "value", "id"):
                setattr(e, f.name, scrub(getattr(e, f.name)))
        kept.append(e)
    result.entities = kept
    result.edges = [
        Edge(ed.source, ed.target, scrub(ed.label))
        for ed in result.edges
        if ed.source not in dropped and ed.target not in dropped and not _holds(ed.source, forms) and not _holds(ed.target, forms)
    ]
    result.note = scrub(result.note)
    return result


def keys_missing(transforms: Iterable[Transform]) -> dict[str, str]:
    """For setting up a run: the keyed sources among transforms that cannot run, by id, with the
    reason each reports (NEEDS_KEY, or the store's own sentence when it could not be asked).

    The run leaves them out, so they are never scheduled for any entity, and says so once for
    the entity the person asked about. Blocking (it may ask the store about keys it has not
    seen yet): call it with asyncio.to_thread.
    """
    keyed_sources = [t for t in transforms if t.needs_key]
    if not keyed_sources:
        return {}
    states = credentials.key_states(t.needs_key for t in keyed_sources if t.needs_key)
    out: dict[str, str] = {}
    for t in keyed_sources:
        state = states.get(t.needs_key or "")
        if state is True:
            continue
        out[t.id] = state if isinstance(state, str) else NEEDS_KEY
    return out


REGISTRY: dict[str, Transform] = {}


def register(
    id: str,
    name: str,
    accepts: Iterable[str],
    description: str,
    *,
    network: bool = True,
    when: Callable[[Entity], bool] | None = None,
    budget: float = 4.0,
    needs_key: str | None = None,
    active: bool = False,
    paid: bool = False,
    root_only: bool = False,
    takes_ens: bool = False,
) -> Callable[[TransformFn], TransformFn]:
    """Add a source to REGISTRY. The decorated function is returned unwrapped, so tests can
    call it directly (a keyed one with dataclasses.replace(ctx, key="...")).

    needs_key: the name of a key in credentials.KEYS (or one added with credentials.define_key).
    active: True for techniques that touch the target beyond normal public lookups.
    paid: True when each lookup spends paid API credits. Starts switched off, like active.
    root_only: True to run only on the entity the person searched or expanded.
    takes_ens: True for a source that handles ENS names (domains ending in .eth).
    """
    accepted = frozenset(accepts)
    unknown = sorted(accepted - set(ENTITY_TYPES))
    if unknown:
        raise ValueError(f"transform {id!r} accepts unknown entity type {unknown[0]!r}")
    if needs_key is not None and needs_key not in credentials.KEYS:
        raise ValueError(
            f"transform {id!r} needs key {needs_key!r}, which is not in credentials.KEYS; "
            "add it with credentials.define_key() first"
        )

    def deco(fn: TransformFn) -> TransformFn:
        if id in REGISTRY:
            raise ValueError(f"transform {id!r} registered twice")
        REGISTRY[id] = Transform(
            id=id,
            name=name,
            accepts=accepted,
            description=description,
            network=network,
            run=fn,
            when=when,
            budget=budget,
            needs_key=needs_key,
            active=active,
            paid=paid,
            root_only=root_only,
            takes_ens=takes_ens,
        )
        return fn

    return deco


def applicable(entity: Entity, transforms: Iterable[Transform] | None = None) -> list[Transform]:
    pool = REGISTRY.values() if transforms is None else transforms
    return [t for t in pool if t.applies_to(entity)]
