"""Transform registry + input-type detection."""
from __future__ import annotations

import re

from .types import Transform, TransformFn

REGISTRY: list[Transform] = []


def register(id: str, source: str, accepts: set[str]):
    def deco(fn: TransformFn) -> TransformFn:
        REGISTRY.append(Transform(id=id, source=source, accepts=accepts, run=fn))
        return fn
    return deco


def applicable(entity_type: str) -> list[Transform]:
    return [t for t in REGISTRY if entity_type in t.accepts]


_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_IP = re.compile(r"^(?:\d{1,3}\.){3}\d{1,3}$")
_PHONE = re.compile(r"^\+?\d[\d\s().-]{6,}$")
_CRYPTO = re.compile(r"^(0x[a-fA-F0-9]{40}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[a-z0-9]{20,})$")
_DOMAIN = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$", re.I)


def detect_kind(value: str) -> str:
    v = value.strip()
    if _EMAIL.match(v):
        return "email"
    if _IP.match(v):
        return "ip"
    if _PHONE.match(v):
        return "phone"
    if _CRYPTO.match(v):
        return "crypto"
    if _DOMAIN.match(v):
        return "domain"
    return "username"
