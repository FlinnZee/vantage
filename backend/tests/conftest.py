"""Shared test helpers. Every test runs offline: HTTP goes to httpx.MockTransport, DNS to FakeResolver."""
from __future__ import annotations

import contextlib
import json
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

BACKEND = Path(__file__).resolve().parent.parent
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from engine import geo_offline  # noqa: E402
from engine.net import Limiter, Net  # noqa: E402
from engine.registry import Ctx  # noqa: E402
from engine.resolver import DnsError  # noqa: E402
from engine.settings import Settings  # noqa: E402
from engine.types import Entity  # noqa: E402

Handler = Callable[[httpx.Request], Any]


class NoBundledDatabases(geo_offline.GeoDatabases):
    """Never looks in engine/data, even when an app under test adds it back with its own folders."""

    def set_folders(self, folders):  # type: ignore[no-untyped-def]
        super().set_folders([f for f in folders if Path(f).resolve() != geo_offline.BUNDLED_DIR.resolve()])


@pytest.fixture(autouse=True)
def no_ip_databases(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never read the DB-IP files a release build drops into engine/data: whether they are
    there must not change what a test sees (8.8.8.8 would be answered offline)."""
    monkeypatch.setattr(geo_offline, "DATABASES", NoBundledDatabases(folders=()))


class FakeResolver:
    """answers[(name, rtype)] is a list of records or an exception to raise."""

    def __init__(self, answers: dict[tuple[str, str], Any] | None = None):
        self.answers = answers or {}
        self.calls: list[tuple[str, str]] = []

    async def query(self, name: str, rtype: str) -> list[str]:
        self.calls.append((name, rtype))
        answer = self.answers.get((name, rtype), [])
        if isinstance(answer, BaseException):
            raise answer
        return list(answer)

    async def ptr(self, ip: str) -> list[str]:
        return await self.query(ip, "PTR")


def json_response(data: Any, status: int = 200, headers: dict[str, str] | None = None) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(data).encode(), headers={"content-type": "application/json", **(headers or {})})


def routes(table: dict[str, Any], default: Any = None) -> Handler:
    """A MockTransport handler from {"host/path": response or callable}. Unknown URLs answer 404."""

    def handler(request: httpx.Request) -> httpx.Response:
        key = f"{request.url.host}{request.url.path}"
        hit = table.get(key, default)
        if hit is None:
            return httpx.Response(404, text="not found")
        return hit(request) if callable(hit) else hit

    return handler


@contextlib.asynccontextmanager
async def make_ctx(
    handler: Handler,
    *,
    settings: Settings | None = None,
    resolver: FakeResolver | None = None,
) -> AsyncIterator[Ctx]:
    settings = settings or Settings(timeout=5.0)
    async with Net(settings, Limiter(16), transport=httpx.MockTransport(handler)) as net:
        yield Ctx(net=net, dns=resolver or FakeResolver(), settings=settings)


def ent(type_: str, value: str, **kw: Any) -> Entity:
    return Entity(type=type_, value=value, **kw)


def by_type(entities: list[Entity], type_: str) -> list[Entity]:
    return [e for e in entities if e.type == type_]


@pytest.fixture
def no_dns_error() -> type[DnsError]:
    return DnsError
