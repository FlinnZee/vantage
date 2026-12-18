"""Wire format. Mirrors src/engine/types.ts field for field; change both together."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal, get_args

from .ids import edge_id, entity_id, js_trim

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
    # 2.1. What each one's value and props hold is written down in CONTRACTS_2_1.md.
    "certificate",
    "asn",
    "hash",
    "transaction",
    "post",
    "paste",
    "snapshot",
    "file",
    "repo",
    "pgp_key",
]
ENTITY_TYPES: tuple[str, ...] = get_args(EntityType)

# Types a person can type into the search hub ("auto" lets the backend decide).
SEARCHABLE: tuple[str, ...] = (
    "email", "username", "name", "phone", "domain", "ip", "asn", "crypto", "hash", "discord"
)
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


# ---------------------------------------------------------------- value shapes
# How an AS number and a hash are written, shared by the search box and by every
# source that reports one, so the same network or digest always lands on one node.
# Mirrors asnValue() and hashAlgorithm() in src/lib/detect.ts.

ASN_MAX = 4_294_967_295  # 32-bit AS numbers (RFC 6793); AS0 is reserved (RFC 7607)
_ASN = re.compile(r"(?:AS|ASN)[ ]?([0-9]{1,10})", re.IGNORECASE)
_HEX = re.compile(r"[0-9a-fA-F]{32,64}")
HASH_LENGTHS: dict[int, str] = {32: "md5", 40: "sha1", 64: "sha256"}


def asn_value(raw: str | int, *, bare: bool = False) -> str | None:
    """The canonical form "AS64500", or None when raw is not an AS number.

    Takes "AS64500", "as64500", "AS 64500", "ASN64500" and the int 64500. A bare
    string of digits ("64500") only counts when bare=True, i.e. when the caller
    already knows it holds an AS number (a field called "asn" in an API answer).
    """
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        number = raw
    else:
        text = js_trim(str(raw))
        m = _ASN.fullmatch(text)
        if m:
            digits = m.group(1)
        elif bare and text.isascii() and text.isdigit() and len(text) <= 10:
            digits = text
        else:
            return None
        number = int(digits)
    return f"AS{number}" if 1 <= number <= ASN_MAX else None


def hash_algorithm(raw: str) -> str | None:
    """"md5", "sha1" or "sha256" for a hex digest of that length, else None.

    Only these three are searchable. Other hashes (a favicon's mmh3, a photo's
    perceptual hash) are still hash entities, with props["algorithm"] saying which.
    """
    text = js_trim(raw)
    if not _HEX.fullmatch(text):
        return None
    return HASH_LENGTHS.get(len(text))


# What props["algorithm"] of a hash entity holds.
HASH_ALGORITHMS: tuple[str, ...] = ("md5", "sha1", "sha256", "mmh3", "phash")


def digest_of(entity: Entity) -> str | None:
    """"md5", "sha1" or "sha256" when entity is a hash that file-hash services can look up, else None.

    The value's shape decides, unless a source said otherwise in props["algorithm"] (a
    perceptual hash is never a SHA-256, whatever its length). Sources that take hashes use
    it as their check: register(..., ["hash"], ..., when=is_digest).
    """
    if entity.type != "hash":
        return None
    shape = hash_algorithm(entity.value)
    stated = entity.props.get("algorithm", "").lower().replace("-", "")
    if shape and stated and stated != shape:
        return None
    return shape


def is_digest(entity: Entity) -> bool:
    return digest_of(entity) is not None


# ENS names (ada-quill.eth) are domain entities, but no DNS, RDAP, certificate, website or mail
# source can say anything about them: .eth is not in the DNS. The registry offers such an entity
# only to sources registered with takes_ens=True.
ENS_NAME = re.compile(r"(?:[a-z0-9_-]{1,63}\.){1,8}eth")


def ens_name(entity: Entity) -> str | None:
    """The ENS name a domain entity holds (lowercase), or None for an ordinary domain."""
    if entity.type != "domain":
        return None
    v = entity.value.strip().lower().rstrip(".")
    return v if len(v) <= 255 and ENS_NAME.fullmatch(v) else None
