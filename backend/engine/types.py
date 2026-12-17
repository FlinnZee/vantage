"""Wire format — mirrors the frontend's Entity/Edge contract exactly."""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field, asdict
from typing import Any, Awaitable, Callable, Literal

EntityType = Literal[
    "seed", "email", "username", "domain", "ip", "phone",
    "person", "location", "breach", "crypto", "org", "account",
]
Severity = Literal["low", "medium", "high", "critical"]


def nid(prefix: str = "n") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


@dataclass
class Finding:
    label: str
    value: str
    severity: Severity
    source: str


@dataclass
class Entity:
    type: EntityType
    label: str
    value: str
    id: str = field(default_factory=lambda: nid("e"))
    source: str | None = None
    props: dict[str, str] = field(default_factory=dict)
    findings: list[Finding] = field(default_factory=list)
    seed: bool = False

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        if not d["props"]:
            d["props"] = {}
        if not d["findings"]:
            d.pop("findings")
        if d["source"] is None:
            d.pop("source")
        if not d["seed"]:
            d.pop("seed")
        return d


@dataclass
class Edge:
    source: str  # entity id
    target: str  # entity id
    id: str = field(default_factory=lambda: nid("l"))
    label: str | None = None

    def to_dict(self) -> dict[str, Any]:
        d = {"id": self.id, "source": self.source, "target": self.target}
        if self.label:
            d["label"] = self.label
        return d


@dataclass
class TransformResult:
    entities: list[Entity] = field(default_factory=list)
    edges: list[Edge] = field(default_factory=list)


# A transform turns one input entity into linked entities + edges.
TransformFn = Callable[["Entity", "Context"], Awaitable[TransformResult]]


@dataclass
class Transform:
    id: str
    source: str  # engine name shown in the UI
    accepts: set[str]
    run: TransformFn


@dataclass
class Context:
    """Shared per-run context handed to every transform."""
    http: Any = None  # an httpx.AsyncClient, injected by the dispatcher
