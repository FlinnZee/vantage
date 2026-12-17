"""Glue between the HTTP layer and the run engine: settings, the shared limiter, run creation."""
from __future__ import annotations

import contextlib
import time
from collections.abc import AsyncIterator, Callable, Iterable
from typing import Any

import httpx

from . import release
from .images import Picture, PictureCache, check_url, fetch_picture
from .net import LimiterHub, Net
from .registry import REGISTRY, Ctx, Transform
from .resolver import Resolver, resolver_for
from .runner import Run, RunConfig
from .settings import Settings, SettingsStore
from .types import Entity

ResolverFactory = Callable[[Net], Resolver]


class UnknownSource(ValueError):
    pass


class Engine:
    def __init__(
        self,
        store: SettingsStore,
        transforms: Iterable[Transform] | None = None,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        resolver_factory: ResolverFactory | None = None,
    ):
        self.store = store
        self.transforms: list[Transform] = list(REGISTRY.values() if transforms is None else transforms)
        self._ids = {t.id for t in self.transforms}
        self._transport = transport
        self._resolver_factory = resolver_factory or resolver_for
        self._limiters = LimiterHub()
        self._pictures = PictureCache()
        self._release: tuple[float, dict[str, Any]] | None = None  # (when, answer)

    @property
    def settings(self) -> Settings:
        return self.store.current

    def sources(self) -> list[dict]:
        disabled = set(self.settings.disabled_sources)
        return [t.info(enabled=t.id not in disabled) for t in self.transforms]

    def check_sources(self, ids: list[str] | None) -> frozenset[str] | None:
        """The requested source ids as a set; None (all sources) for a missing or empty list."""
        if not ids:
            return None
        unknown = [i for i in ids if i not in self._ids]
        if unknown:
            raise UnknownSource(f"Unknown source: {unknown[0]}")
        return frozenset(ids)

    def new_run(
        self,
        root: Entity,
        depth: int,
        only: frozenset[str] | None = None,
        aliases: dict[str, str] | None = None,
    ) -> Run:
        settings = self.settings  # one snapshot for the whole run
        config = RunConfig(
            depth=depth,
            max_entities=settings.max_entities,
            timeout=settings.timeout,
            disabled=frozenset(settings.disabled_sources),
            only=only,
        )
        return Run(root, self.transforms, config, lambda: self._context(settings), aliases=aliases)

    async def picture(self, raw_url: str) -> Picture:
        """A remote avatar, fetched under the current settings (proxy, user agent, timeout)."""
        url = str(check_url(raw_url))
        settings = self.settings

        async def fetch(target: str) -> Picture:
            limiter = self._limiters.get(settings.concurrency)
            async with Net(settings, limiter, transport=self._transport) as net:
                return await fetch_picture(net, target)

        return await self._pictures.get(url, fetch)

    async def latest_release(self, fresh: bool = False) -> dict[str, Any]:
        """The latest published release, under the current settings; a good answer is reused for a while
        unless a fresh one is asked for (the "Check now" button)."""
        cached = self._release
        if not fresh and cached is not None and time.monotonic() - cached[0] < release.CACHE_SECONDS:
            return cached[1]
        settings = self.settings
        limiter = self._limiters.get(settings.concurrency)
        async with Net(settings, limiter, transport=self._transport) as net:
            info = await release.latest_release(net)
        self._release = (time.monotonic(), info)
        return info

    @contextlib.asynccontextmanager
    async def _context(self, settings: Settings) -> AsyncIterator[Ctx]:
        limiter = self._limiters.get(settings.concurrency)
        async with Net(settings, limiter, transport=self._transport) as net:
            yield Ctx(net=net, dns=self._resolver_factory(net), settings=settings)
