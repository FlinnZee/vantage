"""Outbound HTTP for every transform.

All lookups go through Net.get() (or Net.post() for the few JSON-RPC services), which is
where the safety rules live:
- https only, never to loopback/private/link-local addresses (checked on every
  hop, again by a request hook as a backstop, and once more on the address a
  name actually resolves to when connecting directly)
- redirects are followed by hand, at most three hops, each one checked
- bodies are streamed and cut at MAX_BODY, whatever the server sends; gzip and
  deflate are inflated here with the same cap, so a compression bomb never
  grows past it in memory
- a hard deadline per request on top of httpx's own timeouts
- a process-wide cap on simultaneous requests plus a per-host cap, so one run
  (or a site list of 80 profiles) cannot flood a single service
"""
from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import logging
import re
import socket
import urllib.request
import weakref
import zlib
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

import httpcore
import httpx

from . import blocking
from .hosts import is_public_ip, registrable_domain, within
from .settings import Settings

log = logging.getLogger("vantage.net")

MAX_BODY = 512 * 1024
# what Net.post() sends at most; a JSON-RPC call is a few hundred bytes
MAX_POST_BODY = 64 * 1024
MAX_REDIRECTS = 3
PER_HOST = 4
REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
# Only what _Inflater can decode with a size cap. Set explicitly so installing
# brotli or zstandard later does not quietly make httpx advertise more.
ACCEPT_ENCODING = "gzip, deflate"

_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")
_NUMERIC_HOST = re.compile(r"[0-9a-fA-Fx.]{1,64}")


class FetchError(Exception):
    """A request that produced no usable response. kind is timeout/network/proxy/tls/blocked."""

    def __init__(self, message: str, kind: str = "network"):
        super().__init__(message)
        self.kind = kind


class BadResponse(Exception):
    """A response arrived but its body could not be used (too large, not JSON...)."""


# ---------------------------------------------------------------- address rules
def ip_literal(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """The address a host string stands for when it is an IP literal in any notation."""
    h = host.strip("[]")
    try:
        return ipaddress.ip_address(h)
    except ValueError:
        pass
    # 2130706433, 0x7f.1 and friends are accepted by inet_aton and so by most resolvers
    if _NUMERIC_HOST.fullmatch(h):
        try:
            return ipaddress.IPv4Address(socket.inet_aton(h))
        except (OSError, ValueError):
            return None
    return None


def blocked_host_reason(host: str) -> str | None:
    h = host.lower().rstrip(".")
    if not h:
        return "no host"
    if h == "localhost" or h.endswith(_BLOCKED_SUFFIXES):
        return "local network name"
    if "%" in h:
        return "scoped address"
    ip = ip_literal(h)
    if ip is not None and not is_public_ip(ip):
        return "private or local address"
    return None


def url_host(url: httpx.URL) -> str | None:
    """url.host, or None when the host is not valid IDNA.

    httpx decodes an xn-- host on first use and idna raises UnicodeError (a
    ValueError) for invalid ones, so a link or redirect such as
    https://xn--localhost/ would otherwise raise from a plain url.host.
    """
    try:
        return url.host
    except ValueError:
        return None


def shown_host(url: httpx.URL) -> str:
    """The host for a message, in its raw ASCII form when it cannot be decoded."""
    host = url_host(url)
    return host if host is not None else url.raw_host.decode("ascii", errors="replace")


def blocked_url_reason(url: httpx.URL) -> str | None:
    if url.scheme != "https":
        return "not https"
    host = url_host(url)
    if host is None:
        return "malformed host name"
    return blocked_host_reason(host)


RedirectPolicy = Callable[[httpx.URL, httpx.URL], "str | None"]


def public_https(origin: httpx.URL, nxt: httpx.URL) -> str | None:
    """Default rule for redirects: anywhere public, https only."""
    return blocked_url_reason(nxt)


def same_site(base_host: str) -> RedirectPolicy:
    """Redirects may only stay on base_host's registrable domain (www.x.com -> x.com is fine)."""
    suffix = registrable_domain(base_host)

    def policy(origin: httpx.URL, nxt: httpx.URL) -> str | None:
        reason = blocked_url_reason(nxt)
        if reason:
            return reason
        if ip_literal(nxt.host) is not None:
            return "redirect to an IP address"
        if not within(nxt.host, suffix):
            return "redirect to another site"
        return None

    return policy


async def _request_guard(request: httpx.Request) -> None:
    reason = blocked_url_reason(request.url)
    if reason:
        raise FetchError(f"refused to contact {shown_host(request.url)}: {reason}", kind="blocked")


# ---------------------------------------------------------------- resolved-address guard
Resolve = Callable[[str, int], Awaitable[list[str]]]


async def _getaddrinfo(host: str, port: int) -> list[str]:
    infos = await blocking.run_blocking(socket.getaddrinfo, host, port, 0, socket.SOCK_STREAM, timeout=10.0)
    out: list[str] = []
    for info in infos:
        address = str(info[4][0]).split("%", 1)[0]  # drop an IPv6 zone id
        if address not in out:
            out.append(address)
    return out


def _public_only(addresses: Iterable[str]) -> list[str]:
    keep = []
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            continue
        if is_public_ip(ip):
            keep.append(address)
    return keep


class PublicOnlyBackend(httpcore.AsyncNetworkBackend):
    """Direct connections go only to public addresses, checked after resolution.

    The URL checks only see host names, and a public-looking name can still
    resolve to 127.0.0.1 or a LAN address (on purpose, or by DNS rebinding
    between a check and the connect). So the name is resolved here, anything
    that is not public is dropped, and the connection is made to the checked
    address itself. TLS still uses the original name for SNI and verification.
    """

    def __init__(self, inner: httpcore.AsyncNetworkBackend | None = None, resolve: Resolve | None = None):
        self._inner = inner or httpcore.AnyIOBackend()
        self._resolve = resolve or _getaddrinfo

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        try:
            resolved = await self._resolve(host, port)
        except (OSError, asyncio.TimeoutError):
            raise httpcore.ConnectError(f"could not resolve {host}") from None
        addresses = _public_only(resolved)
        if not addresses:
            raise FetchError(f"refused to contact {host}: it resolves to a private or local address", kind="blocked")
        last: Exception | None = None
        for address in addresses[:3]:
            try:
                return await self._inner.connect_tcp(
                    address, port, timeout=timeout, local_address=local_address, socket_options=socket_options
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
                last = exc
        assert last is not None
        raise last

    async def connect_unix_socket(
        self, path: str, timeout: float | None = None, socket_options: Iterable[Any] | None = None
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError("unix sockets are never used for lookups")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


def direct_transport(limits: httpx.Limits) -> httpx.AsyncHTTPTransport:
    """httpx's normal transport with PublicOnlyBackend underneath.

    httpx has no public switch for the network backend, so it is swapped on the
    pool it builds. tests/test_net.py checks this still takes effect, so a
    dependency upgrade that moves the attribute fails loudly instead of quietly
    dropping the check.
    """
    transport = httpx.AsyncHTTPTransport(limits=limits)
    pool = getattr(transport, "_pool", None)
    if pool is not None and hasattr(pool, "_network_backend"):
        pool._network_backend = PublicOnlyBackend()
    else:
        log.warning("could not install the resolved-address check; only host names are checked")
    return transport


def env_proxy_configured() -> bool:
    """True when the system (environment or OS settings) routes https through a proxy.

    httpx honours that on its own. The proxy then does the name resolution, so
    the resolved-address check cannot apply and is not installed.
    """
    proxies = urllib.request.getproxies()
    return bool(proxies.get("https") or proxies.get("all"))


# ---------------------------------------------------------------- concurrency
class Limiter:
    """A global slot plus a per-host slot for each request."""

    def __init__(self, total: int, per_host: int = PER_HOST):
        self.total = total
        self._global = asyncio.Semaphore(total)
        self._per_host = per_host
        self._hosts: dict[str, list[Any]] = {}  # host -> [semaphore, users]

    @contextlib.asynccontextmanager
    async def slot(self, host: str) -> AsyncIterator[None]:
        entry = self._hosts.get(host)
        if entry is None:
            entry = self._hosts[host] = [asyncio.Semaphore(self._per_host), 0]
        entry[1] += 1
        try:
            # host first, then global: a request waiting on a busy host must not
            # sit on one of the global slots meanwhile
            async with entry[0]:
                async with self._global:
                    yield
        finally:
            entry[1] -= 1
            if entry[1] == 0 and self._hosts.get(host) is entry:
                del self._hosts[host]


class LimiterHub:
    """One Limiter per event loop and concurrency setting, shared by every run."""

    def __init__(self) -> None:
        self._loop: weakref.ref[asyncio.AbstractEventLoop] | None = None
        self._limiter: Limiter | None = None

    def get(self, total: int) -> Limiter:
        loop = asyncio.get_running_loop()
        current = self._loop() if self._loop else None
        if self._limiter is None or current is not loop or self._limiter.total != total:
            self._loop = weakref.ref(loop)
            self._limiter = Limiter(total)
        return self._limiter


# ---------------------------------------------------------------- body decoding
class UnreadableEncoding(Exception):
    """The server compressed the body in a way that cannot be decoded within the size cap."""


class _Inflater:
    """gzip/deflate decoding that never produces more output than it is asked for.

    httpx's own decoders inflate each network chunk in full before handing it
    over, so one 64 KB chunk of a compression bomb becomes tens of megabytes
    before any size check can run.
    """

    def __init__(self, coding: str):
        self._deflate = coding == "deflate"
        self._z = zlib.decompressobj(zlib.MAX_WBITS if self._deflate else zlib.MAX_WBITS | 16)
        self._started = False

    def feed(self, data: bytes, limit: int) -> bytes:
        """Inflate data, returning at most limit (>= 1) bytes."""
        try:
            out = self._z.decompress(data, limit)
        except zlib.error:
            if not self._deflate or self._started:
                raise UnreadableEncoding("the compressed body is corrupt") from None
            # "deflate" is supposed to carry a zlib header, but some servers send raw deflate
            self._deflate = False
            self._z = zlib.decompressobj(-zlib.MAX_WBITS)
            return self.feed(data, limit)
        if data:
            self._started = True
        return out


def _inflater(content_encoding: str) -> _Inflater | None:
    # As in httpx, labels that are not a known coding ("utf-8", "none" and other
    # server misconfigurations) are ignored rather than fatal.
    labels = (label.strip().lower() for label in content_encoding.split(","))
    codings = [label for label in labels if label in ("gzip", "x-gzip", "deflate")]
    if not codings:
        return None
    if len(codings) > 1:
        raise UnreadableEncoding(f"layered content encoding {content_encoding!r}")
    return _Inflater(codings[0])


async def read_capped(response: httpx.Response, max_bytes: int) -> tuple[bytes, bool]:
    """(body, truncated): the decoded body, never more than max_bytes of it, inflating as it goes."""
    if response.is_stream_consumed:
        # httpx has already read and decoded it (responses built in memory, as in tests)
        data = response.content
        return data[:max_bytes], len(data) > max_bytes
    inflater = _inflater(response.headers.get("content-encoding", ""))
    body = bytearray()
    async for chunk in response.aiter_raw():
        room = max_bytes - len(body)
        # one byte more than fits is enough to know the body is too long
        body += inflater.feed(chunk, room + 1) if inflater else chunk[: room + 1]
        if len(body) > max_bytes:
            del body[max_bytes:]
            return bytes(body), True
    return bytes(body), False


# ---------------------------------------------------------------- responses
@dataclass
class Fetched:
    url: str
    status: int
    headers: httpx.Headers
    body: bytes = b""
    truncated: bool = False
    redirects: list[str] = field(default_factory=list)
    blocked_redirect: str | None = None

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300

    @property
    def content_type(self) -> str:
        return self.headers.get("content-type", "").lower()

    @property
    def is_html(self) -> bool:
        return "html" in self.content_type

    def text(self) -> str:
        charset = "utf-8"
        match = re.search(r"charset=([\w.-]{1,40})", self.content_type)
        if match:
            charset = match.group(1)
        try:
            return self.body.decode(charset, errors="replace")
        except (LookupError, UnicodeError):
            # an unknown label, or a codec such as idna that cannot decode with errors="replace"
            return self.body.decode("utf-8", errors="replace")

    def json(self) -> Any:
        if self.truncated:
            raise BadResponse("response was larger than the size limit")
        try:
            return json.loads(self.body)
        except ValueError:
            raise BadResponse("response was not valid JSON") from None


# ---------------------------------------------------------------- client
def checked_url(url: str, params: dict[str, Any] | None = None) -> httpx.URL:
    """url as httpx.URL with params added to any query it already has, or FetchError when it is
    malformed or may not be contacted."""
    try:
        # httpx.URL(url, params=None) would drop the query that is already in url
        target = httpx.URL(url) if not params else httpx.URL(url).copy_merge_params(params)
    except (httpx.InvalidURL, ValueError, UnicodeError):
        raise FetchError("the address is malformed", kind="blocked") from None
    reason = blocked_url_reason(target)
    if reason:
        raise FetchError(f"refused to contact {shown_host(target)}: {reason}", kind="blocked")
    return target


def json_body(value: Any) -> bytes:
    """value as a compact JSON request body, or FetchError when it is not JSON or too large."""
    try:
        body = json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError):
        raise FetchError("the request body is not JSON", kind="blocked") from None
    if len(body) > MAX_POST_BODY:
        raise FetchError("the request body is too large", kind="blocked")
    return body


class Net:
    """One per run. Wraps a configured httpx client; use as an async context manager."""

    def __init__(
        self,
        settings: Settings,
        limiter: Limiter,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.settings = settings
        self._limiter = limiter
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        # Without a proxy of its own, httpx picks up the system's (environment or
        # OS settings). A system proxy hides the user's address just the same, so
        # it has to count here too.
        self._proxied = bool(settings.proxy) or (transport is None and env_proxy_configured())

    @property
    def proxied(self) -> bool:
        """True when requests go through a proxy. Anything that does not use this
        client (a raw socket, plain DNS) would then reach the target from the real
        address, so callers skip it or send it through here instead."""
        return self._proxied

    @property
    def deadline(self) -> float:
        # connect + headers + a capped body can legitimately take a bit over one timeout
        return self.settings.timeout * 1.5 + 1.0

    async def __aenter__(self) -> "Net":
        s = self.settings
        limits = httpx.Limits(max_connections=64, max_keepalive_connections=16, keepalive_expiry=15.0)
        kwargs: dict[str, Any] = {}
        if self._transport is not None:
            kwargs["transport"] = self._transport
        elif s.proxy:
            # an explicit proxy wins over anything set in the environment
            kwargs["proxy"] = s.proxy
            kwargs["trust_env"] = False
        elif not self._proxied:
            # the same answer proxied gives, so the two can never disagree
            kwargs["transport"] = direct_transport(limits)
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(s.timeout, connect=min(s.timeout, 10.0)),
            follow_redirects=False,
            headers={
                "User-Agent": s.user_agent,
                "Accept": "*/*",
                "Accept-Encoding": ACCEPT_ENCODING,
                "Accept-Language": "en-US,en;q=0.9",
            },
            event_hooks={"request": [_request_guard]},
            limits=limits,
            **kwargs,
        )
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def get(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        policy: RedirectPolicy | None = public_https,
        max_bytes: int = MAX_BODY,
    ) -> Fetched:
        """GET with the safety rules above. policy=None means do not follow redirects."""
        target = checked_url(url, params)
        async with self._limiter.slot(target.host):
            try:
                return await asyncio.wait_for(
                    self._follow(target, headers or {}, policy, max_bytes), timeout=self.deadline
                )
            except asyncio.TimeoutError:
                raise FetchError(f"{target.host} did not answer in time", kind="timeout") from None

    async def post(
        self,
        url: str,
        *,
        json: Any,
        headers: dict[str, str] | None = None,
        max_bytes: int = MAX_BODY,
    ) -> Fetched:
        """POST json as the body, with the same rules as get(): host checks, proxy, deadline and
        size cap. A redirect is never followed (a POST must not be replayed somewhere else); it
        comes back as the response."""
        target = checked_url(url)
        body = json_body(json)
        sent = {k: v for k, v in (headers or {}).items() if k.lower() != "content-type"}
        sent["Content-Type"] = "application/json"
        async with self._limiter.slot(target.host):
            try:
                return await asyncio.wait_for(
                    self._once(target, sent, max_bytes, method="POST", content=body), timeout=self.deadline
                )
            except asyncio.TimeoutError:
                raise FetchError(f"{target.host} did not answer in time", kind="timeout") from None

    async def get_json(self, url: str, **kwargs: Any) -> tuple[Fetched, Any]:
        """GET and parse JSON. Returns (response, None) when the status is not 2xx."""
        headers = {"Accept": "application/json", **kwargs.pop("headers", {})}
        res = await self.get(url, headers=headers, **kwargs)
        if not res.ok:
            return res, None
        return res, res.json()

    async def _follow(
        self,
        target: httpx.URL,
        headers: dict[str, str],
        policy: RedirectPolicy | None,
        max_bytes: int,
    ) -> Fetched:
        current = target
        hops: list[str] = []
        while True:
            res = await self._once(current, headers, max_bytes)
            location = res.headers.get("location")
            if res.status not in REDIRECT_CODES or not location or policy is None:
                res.redirects = hops
                return res
            try:
                nxt = current.join(location)
            except (httpx.InvalidURL, ValueError):
                res.blocked_redirect = "malformed redirect"
                res.redirects = hops
                return res
            if len(hops) >= MAX_REDIRECTS:
                res.blocked_redirect = "too many redirects"
                res.redirects = hops
                return res
            blocked = policy(target, nxt)
            if blocked:
                res.blocked_redirect = blocked
                res.redirects = hops
                return res
            hops.append(str(nxt))
            current = nxt

    async def _once(
        self,
        url: httpx.URL,
        headers: dict[str, str],
        max_bytes: int,
        *,
        method: str = "GET",
        content: bytes | None = None,
    ) -> Fetched:
        assert self._client is not None, "Net used outside 'async with'"
        try:
            async with self._client.stream(method, url, headers=headers, content=content) as r:
                res = Fetched(url=str(r.url), status=r.status_code, headers=r.headers)
                if r.status_code in REDIRECT_CODES:
                    return res
                res.body, res.truncated = await read_capped(r, max_bytes)
                return res
        except FetchError:
            raise
        except UnreadableEncoding as exc:
            raise FetchError(f"{url.host} sent a body Vantage could not decode ({exc})", kind="network") from None
        except httpx.TimeoutException:
            raise FetchError(f"{url.host} did not answer in time", kind="timeout") from None
        except httpx.ProxyError as exc:
            raise FetchError(f"the proxy refused the request ({exc})", kind="proxy") from None
        except httpx.ConnectError as exc:
            text = str(exc)
            if "CERTIFICATE_VERIFY_FAILED" in text or "SSL" in text:
                raise FetchError(f"TLS failure talking to {url.host}: {_short(text)}", kind="tls") from None
            raise FetchError(f"could not connect to {url.host}", kind="network") from None
        except httpx.HTTPError as exc:
            raise FetchError(f"network error talking to {url.host}: {_short(str(exc))}", kind="network") from None
        except UnicodeError:
            # httpx prepares the next request for every redirect even when it is
            # not following it, and decoding an invalid xn-- host in the Location
            # raises idna's errors, which are UnicodeError
            raise FetchError(f"{url.host} sent a malformed redirect", kind="blocked") from None


def _short(text: str, limit: int = 160) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def iter_json_array_prefix(text: str, limit: int = 100_000) -> list[Any]:
    """Objects from the start of a JSON array, even when the array was cut off midway.

    Used for crt.sh, whose answers for big domains run to many megabytes: the
    capped prefix still holds thousands of complete records worth keeping.
    """
    decoder = json.JSONDecoder()
    out: list[Any] = []
    i = text.find("[")
    if i < 0:
        return out
    i += 1
    n = len(text)
    while len(out) < limit:
        while i < n and text[i] in " \t\r\n,":
            i += 1
        if i >= n or text[i] == "]":
            break
        try:
            obj, i = decoder.raw_decode(text, i)
        except ValueError:
            break
        out.append(obj)
    return out
