"""Favicon hash: the MurmurHash3 of the site's icon as Shodan computes it, with a Shodan search
link that finds other servers showing the same icon (often the same product, panel or owner)."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import time
from urllib.parse import quote, urljoin

from .. import blocking
from ..hosts import is_domain
from ..net import Fetched, FetchError
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from ._util import html_tags, tag_attrs, time_allowed
from .domain import require_domain
from .net_common import favicon_hash, homepage, lands_on_site

MAX_ICON = 200 * 1024
ICON_ACCEPT = "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5"
MAX_DECLARED = 3  # icons the page names, tried after /favicon.ico
BUDGET = 4.0  # the source's budget, as a multiple of the request timeout


def icon_links(page: str, base: str) -> list[str]:
    """Icon addresses declared in the page's <link rel="icon"> tags, in page order."""
    out: list[str] = []
    for tag in html_tags(page[:300_000], "link"):
        attrs = tag_attrs(tag)
        rel = attrs.get("rel", "").lower().split()
        href = attrs.get("href", "").strip()
        if href and "icon" in rel:
            url = href if href.startswith("data:") else urljoin(base, href)
            if url not in out:
                out.append(url)
    return out


def data_uri(url: str) -> bytes | None:
    """The bytes of a base64 data: URI icon."""
    head, sep, payload = url.partition(",")
    if not sep or ";base64" not in head.lower():
        return None
    try:
        return base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError):
        return None


def usable_icon(res: Fetched) -> bytes | None:
    """The icon's bytes, unless the answer is an error page, empty, or cut off."""
    if not res.ok or res.truncated or not res.body:
        return None
    head = res.body[:256].lstrip().lower()
    if res.is_html or head.startswith((b"<!doctype html", b"<html")):
        return None
    return res.body


def favicon_entity(domain: str, body: bytes, where: str, value: int) -> Entity:
    """The hash node for an icon; value is favicon_hash(body)."""
    return Entity(
        type="hash",
        value=str(value),
        label=f"favicon of {domain}",
        props={
            "algorithm": "mmh3",
            "of": "favicon",
            "found_at": where if not where.startswith("data:") else "embedded in the page",
            "size": f"{len(body):,} bytes",
            "md5": hashlib.md5(body).hexdigest(),  # what Censys searches favicons by
        },
        confidence="confirmed",
        method="MurmurHash3 of the site's favicon (Shodan's method)",
        url=f"https://www.shodan.io/search?query={quote(f'http.favicon.hash:{value}', safe='')}",
    )


async def _icon(ctx: Ctx, url: str, failures: list[FetchError]) -> bytes | None:
    if url.startswith("data:"):
        return data_uri(url)
    try:
        res = await ctx.net.get(url, headers={"Accept": ICON_ACCEPT}, max_bytes=MAX_ICON)
    except FetchError as exc:
        failures.append(exc)
        return None
    return usable_icon(res)


async def _within(deadline: float, task: asyncio.Future) -> object:
    """task's answer, or None when it is not in by deadline (it keeps running only if shared)."""
    try:
        return await asyncio.wait_for(asyncio.shield(task), timeout=max(0.1, deadline - time.monotonic()))
    except asyncio.TimeoutError:
        return None


@register(
    "favicon",
    "Favicon hash",
    {"domain"},
    "Hash of the site's icon, with a Shodan search for other servers that show the same one",
    when=lambda e: is_domain(e.value.strip().rstrip(".")),
    budget=BUDGET,
)
async def favicon(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    deadline = time.monotonic() + time_allowed(ctx, BUDGET) * 0.85 - 1.0
    failures: list[FetchError] = []
    home_failed: list[FetchError] = []

    async def page() -> Fetched | None:
        try:
            return await homepage(ctx, domain)
        except FetchError as exc:
            home_failed.append(exc)
            return None

    # /favicon.ico and the home page (which names the other icons) at the same time; the icons
    # it names one after another, each only for the time left, so a slow answer costs no more
    ico = f"https://{domain}/favicon.ico"
    tasks = [asyncio.ensure_future(_icon(ctx, ico, failures)), asyncio.ensure_future(page())]
    declared: list[str] = []
    try:
        body = await _within(deadline, tasks[0])
        if isinstance(body, bytes):
            return await _found(entity, ctx, domain, body, ico)
        home = await _within(deadline, tasks[1])
        if isinstance(home, Fetched) and home.ok and home.is_html and lands_on_site(home, domain):
            declared = [u for u in icon_links(home.text(), home.url) if u != ico][:MAX_DECLARED]
        for url in declared:
            if time.monotonic() >= deadline:
                break
            tasks.append(asyncio.ensure_future(_icon(ctx, url, failures)))
            body = await _within(deadline, tasks[-1])
            if isinstance(body, bytes):
                return await _found(entity, ctx, domain, body, url)
    finally:
        for task in tasks:
            task.cancel()
    if time.monotonic() >= deadline:
        return Result(note="Stopped looking for the icon to stay within the time limit")
    tried = 1 + sum(1 for url in declared if not url.startswith("data:"))
    if home_failed and len(failures) >= tried:  # the site could not be reached at all
        raise SourceError(str(home_failed[0]))
    return Result()


async def _found(entity: Entity, ctx: Ctx, domain: str, body: bytes, url: str) -> Result:
    # pure Python MurmurHash3 takes a few dozen milliseconds on a large icon: off the loop
    value = await blocking.run_blocking(favicon_hash, body, timeout=max(10.0, ctx.settings.timeout))
    out = Result()
    out.link(entity, favicon_entity(domain, body, url, value), "favicon")
    return out
