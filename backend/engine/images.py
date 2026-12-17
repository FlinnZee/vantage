"""Remote pictures (profile avatars) fetched by the engine on the app's behalf.

The webview never contacts third-party hosts itself: that would skip the proxy the user set,
send the real address to every site an avatar lives on, and need a CSP wide enough to cover
any host. Instead the app asks for /image?u=..., and the picture comes through the same
guarded client the lookups use.

Only raster formats are passed on, decided by the file's own magic bytes rather than the
Content-Type header, so an SVG or an HTML page labelled image/png is refused.
"""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx

from .net import FetchError, Net, blocked_url_reason, url_host

MAX_IMAGE_BYTES = 3 * 1024 * 1024
MAX_URL_LENGTH = 2048
CACHE_ITEMS = 300
CACHE_BYTES = 48 * 1024 * 1024


@dataclass(frozen=True)
class Picture:
    body: bytes
    media_type: str


class ImageError(Exception):
    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


def sniff(body: bytes) -> str | None:
    """The raster format a file really is, or None."""
    if body.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if body.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if body[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "image/webp"
    if body[4:8] == b"ftyp" and body[8:12] in (b"avif", b"avis"):
        return "image/avif"
    if body[:2] == b"BM" and len(body) > 26:
        return "image/bmp"
    if body[:4] == b"\x00\x00\x01\x00":
        return "image/x-icon"
    return None


def check_url(raw: str) -> httpx.URL:
    if not raw or len(raw) > MAX_URL_LENGTH:
        raise ImageError("Picture address is missing or too long.", 400)
    try:
        url = httpx.URL(raw)
    except (httpx.InvalidURL, ValueError):
        raise ImageError("Picture address is not a valid URL.", 400) from None
    host = url_host(url)
    if host is None:
        raise ImageError("Picture address is not a valid URL.", 400)
    if url.scheme != "https" or not host:
        raise ImageError("Only https picture addresses are fetched.", 400)
    if url.userinfo:
        raise ImageError("Picture addresses with credentials are refused.", 400)
    reason = blocked_url_reason(url)
    if reason:
        raise ImageError(f"Refused to fetch a picture from {host}: {reason}", 400)
    return url


Fetcher = Callable[[str], Awaitable[Picture]]


class PictureCache:
    """Small LRU of fetched pictures, with one fetch in flight per address."""

    def __init__(self, items: int = CACHE_ITEMS, max_bytes: int = CACHE_BYTES):
        self._items = items
        self._max_bytes = max_bytes
        self._bytes = 0
        self._store: OrderedDict[str, Picture] = OrderedDict()
        self._pending: dict[str, asyncio.Future[Picture]] = {}

    def __len__(self) -> int:
        return len(self._store)

    async def get(self, url: str, fetch: Fetcher) -> Picture:
        hit = self._store.get(url)
        if hit is not None:
            self._store.move_to_end(url)
            return hit
        task = self._pending.get(url)
        if task is None:
            task = asyncio.ensure_future(self._fill(url, fetch))
            self._pending[url] = task
            task.add_done_callback(lambda t, u=url: self._settle(u, t))
        # shielded: one caller going away must not cancel the fetch the others are waiting on
        return await asyncio.shield(task)

    async def _fill(self, url: str, fetch: Fetcher) -> Picture:
        pic = await fetch(url)
        self._put(url, pic)
        return pic

    def _settle(self, url: str, task: asyncio.Future[Picture]) -> None:
        self._pending.pop(url, None)
        if not task.cancelled():
            task.exception()  # marks it retrieved when every waiter has already left

    def _put(self, url: str, pic: Picture) -> None:
        if url in self._store:
            return
        self._store[url] = pic
        self._bytes += len(pic.body)
        while self._store and (len(self._store) > self._items or self._bytes > self._max_bytes):
            _, old = self._store.popitem(last=False)
            self._bytes -= len(old.body)


async def fetch_picture(net: Net, url: str) -> Picture:
    """Fetch through the engine's guarded client and vet what came back."""
    try:
        res = await net.get(
            url,
            headers={"Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5"},
            max_bytes=MAX_IMAGE_BYTES,
        )
    except FetchError as exc:
        raise ImageError(str(exc), 502) from None
    if res.blocked_redirect:
        raise ImageError(f"The picture's redirect was refused: {res.blocked_redirect}", 502)
    if not res.ok:
        raise ImageError(f"The picture host answered {res.status}.", 404)
    if res.truncated:
        raise ImageError("The picture is larger than 3 MB.", 413)
    kind = sniff(res.body)
    if kind is None:
        raise ImageError("That address did not return a picture Vantage can show.", 415)
    return Picture(body=res.body, media_type=kind)
