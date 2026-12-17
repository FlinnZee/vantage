"""Transform registry and the small vocabulary transforms use to report back."""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from .types import Edge, Entity, Finding, GeoPoint, TimePoint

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


@dataclass
class Ctx:
    """What a transform gets besides its input entity."""

    net: "Net"
    dns: "Resolver"
    settings: "Settings"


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

    def applies_to(self, entity: Entity) -> bool:
        if entity.type not in self.accepts:
            return False
        return self.when is None or bool(self.when(entity))

    def info(self, enabled: bool) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "accepts": sorted(self.accepts),
            "description": self.description,
            "network": self.network,
            "enabled": enabled,
        }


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
) -> Callable[[TransformFn], TransformFn]:
    def deco(fn: TransformFn) -> TransformFn:
        if id in REGISTRY:
            raise ValueError(f"transform {id!r} registered twice")
        REGISTRY[id] = Transform(
            id=id,
            name=name,
            accepts=frozenset(accepts),
            description=description,
            network=network,
            run=fn,
            when=when,
            budget=budget,
        )
        return fn

    return deco


def applicable(entity: Entity, transforms: Iterable[Transform] | None = None) -> list[Transform]:
    pool = REGISTRY.values() if transforms is None else transforms
    return [t for t in pool if t.applies_to(entity)]
