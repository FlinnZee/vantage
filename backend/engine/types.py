"""Wire format. Mirrors src/engine/types.ts field for field; change both together."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, get_args

from .ids import edge_id, entity_id

EntityType = Literal[
    "email",
    "username",
    "name",
    "person",
    "phone",
    "domain",
    "url",
    "ip",
    "service",
    "org",
    "location",
    "account",
    "breach",
    "crypto",
    "wallet",
    "discord",
    "image",
]
ENTITY_TYPES: tuple[str, ...] = get_args(EntityType)

# Types a person can type into the search hub ("auto" lets the backend decide).
SEARCHABLE: tuple[str, ...] = ("email", "username", "name", "phone", "domain", "ip", "crypto", "discord")
INPUT_KINDS: tuple[str, ...] = ("auto", *SEARCHABLE)

Severity = Literal["info", "low", "medium", "high", "critical"]
SEVERITY_RANK: dict[str, int] = {"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}

# confirmed: an API or a page marker proves it
# likely: strong signal, e.g. HTTP 200 on a profile URL that did not redirect away
# unverified: a guess worth checking (derived usernames, name permutations)
Confidence = Literal["confirmed", "likely", "unverified"]
CONFIDENCE_RANK: dict[str, int] = {"unverified": 0, "likely": 1, "confirmed": 2}

SourceState = Literal["queued", "running", "done", "empty", "error", "skipped", "limited"]
GeoPrecision = Literal["exact", "city", "region", "country"]


@dataclass(frozen=True)
class Finding:
    label: str
    value: str
    severity: Severity
    source: str

    def to_dict(self) -> dict[str, Any]:
        return {"label": self.label, "value": self.value, "severity": self.severity, "source": self.source}


@dataclass(frozen=True)
class GeoPoint:
    lat: float
    lon: float
    label: str | None = None
    precision: GeoPrecision | None = None

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"lat": self.lat, "lon": self.lon}
        if self.label:
            d["label"] = self.label
        if self.precision:
            d["precision"] = self.precision
        return d


@dataclass(frozen=True)
class TimePoint:
    label: str
    at: str  # ISO 8601 date or datetime

    def to_dict(self) -> dict[str, Any]:
        return {"label": self.label, "at": self.at}


@dataclass
class Entity:
    type: str
    value: str
    label: str = ""
    id: str = ""
    source: str | None = None
    sources: list[str] = field(default_factory=list)
    props: dict[str, str] = field(default_factory=dict)
    findings: list[Finding] = field(default_factory=list)
    confidence: Confidence | None = None
    method: str | None = None
    geo: GeoPoint | None = None
    times: list[TimePoint] = field(default_factory=list)
    avatar: str | None = None
    url: str | None = None
    depth: int | None = None
    seed: bool = False

    def __post_init__(self) -> None:
        if self.type not in ENTITY_TYPES:
            raise ValueError(f"unknown entity type {self.type!r}")
        if not self.label:
            self.label = self.value
        if not self.id:
            self.id = entity_id(self.type, self.value)
        self.props = clean_props(self.props)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"id": self.id, "type": self.type, "label": self.label, "value": self.value}
        if self.source:
            d["source"] = self.source
        if self.sources:
            d["sources"] = list(self.sources)
        if self.props:
            d["props"] = dict(self.props)
        if self.findings:
            d["findings"] = [f.to_dict() for f in self.findings]
        if self.confidence:
            d["confidence"] = self.confidence
        if self.method:
            d["method"] = self.method
        if self.geo:
            d["geo"] = self.geo.to_dict()
        if self.times:
            d["times"] = [t.to_dict() for t in self.times]
        if self.avatar:
            d["avatar"] = self.avatar
        if self.url:
            d["url"] = self.url
        if self.depth is not None:
            d["depth"] = self.depth
        if self.seed:
            d["seed"] = True
        return d


@dataclass(frozen=True)
class Edge:
    source: str
    target: str
    label: str | None = None

    @property
    def id(self) -> str:
        return edge_id(self.source, self.target)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"id": self.id, "source": self.source, "target": self.target}
        if self.label:
            d["label"] = self.label
        return d


def clean_props(props: dict[str, Any]) -> dict[str, str]:
    """Props are string to string on the wire; drop empty values rather than show blanks."""
    out: dict[str, str] = {}
    for key, value in props.items():
        if value is None:
            continue
        text = str(value).strip()
        if text:
            out[str(key)] = text
    return out
