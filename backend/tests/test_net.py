import asyncio
import gzip
import tracemalloc
import zlib

import httpcore
import httpx
import pytest

import engine.net as net_module
from engine.hosts import public_ip
from engine.net import (
    MAX_BODY,
    BadResponse,
    Fetched,
    FetchError,
    Limiter,
    Net,
    PublicOnlyBackend,
    blocked_host_reason,
    direct_transport,
    same_site,
)
from engine.resolver import DohResolver, SystemResolver, resolver_for
from engine.settings import Settings


def net(handler, *, limiter: Limiter | None = None, cls=Net) -> Net:
    return cls(Settings(timeout=5.0), limiter or Limiter(16), transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    "host",
    [
        "127.0.0.1",
        "localhost",
        "LOCALHOST.",
        "printer.local",
        "app.localhost",
        "10.0.0.1",
        "192.168.1.10",
        "169.254.169.254",
        "0x7f.1",
        "2130706433",
        "0177.0.0.1",
        "[::1]",
        "::ffff:127.0.0.1",
        "0.0.0.0",
        "fd00::1",
        "224.0.0.1",
        # IPv4 carried in IPv6: a NAT64 gateway delivers these to 10.0.0.1 or 127.0.0.1
        "64:ff9b::a00:1",
        "[64:ff9b::7f00:1]",
        "64:ff9b:1::a00:1",
        "::ffff:0:a00:1",
        "::127.0.0.1",
        "::808:808",
        "2002:a00:1::",
        "2002:808:808::",
    ],
)
def test_private_and_local_hosts_are_blocked(host):
    assert blocked_host_reason(host) is not None


@pytest.mark.parametrize(
    "host", ["example.com", "api.github.com", "8.8.8.8", "2606:4700:4700::1111", "64:ff9b::808:808", "::ffff:8.8.8.8"]
)
def test_public_hosts_are_allowed(host):
    assert blocked_host_reason(host) is None


def test_ipv4_in_ipv6_is_judged_as_ipv4():
    assert str(public_ip("64:ff9b::808:808")) == "8.8.8.8"
    assert public_ip("64:ff9b::a00:1") is None
    assert public_ip("::ffff:0:808:808") is None


async def test_nat64_answers_for_private_addresses_are_refused_after_resolution():
    async def resolve(host, port):
        return ["64:ff9b::a00:1", "64:ff9b::7f00:1"]

    with pytest.raises(FetchError) as err:
        await PublicOnlyBackend(RecordingBackend(), resolve=resolve).connect_tcp("dns64.example", 443)
    assert err.value.kind == "blocked"


async def test_plain_http_and_private_targets_are_refused():
    seen = []

    def handler(request):
        seen.append(str(request.url))
        return httpx.Response(200)

    async with net(handler) as n:
        for url in ("http://example.com/", "https://127.0.0.1/", "https://169.254.169.254/latest/meta-data", "https://localhost:8765/health"):
            with pytest.raises(FetchError) as err:
                await n.get(url)
            assert err.value.kind == "blocked"
    assert seen == []


def redirecting(chain: dict[str, str], final=None):
    seen = []

    def handler(request):
        seen.append(str(request.url))
        target = chain.get(str(request.url))
        if target:
            return httpx.Response(302, headers={"location": target})
        return final or httpx.Response(200, text="ok")

    return handler, seen


async def test_redirect_to_http_is_not_followed():
    handler, seen = redirecting({"https://a.example/": "http://a.example/x"})
    async with net(handler) as n:
        res = await n.get("https://a.example/")
    assert res.status == 302 and res.blocked_redirect == "not https"
    assert seen == ["https://a.example/"]


async def test_redirect_to_metadata_address_is_not_followed():
    handler, seen = redirecting({"https://a.example/": "https://169.254.169.254/latest/meta-data/"})
    async with net(handler) as n:
        res = await n.get("https://a.example/")
    assert res.blocked_redirect
    assert seen == ["https://a.example/"]


async def test_at_most_three_redirects():
    chain = {f"https://a.example/{i}": f"https://a.example/{i + 1}" for i in range(10)}
    handler, seen = redirecting(chain)
    async with net(handler) as n:
        res = await n.get("https://a.example/0")
    assert res.blocked_redirect == "too many redirects"
    assert len(seen) == 4  # the request plus three hops
    assert res.redirects == ["https://a.example/1", "https://a.example/2", "https://a.example/3"]


async def test_same_site_policy():
    handler, seen = redirecting(
        {
            "https://github.com/a": "https://www.github.com/a",
            "https://www.github.com/a": "https://github.com/a/",
        }
    )
    async with net(handler) as n:
        res = await n.get("https://github.com/a", policy=same_site("github.com"))
    assert res.ok and res.url == "https://github.com/a/"

    for target, reason in (
        ("https://evil.example/a", "redirect to another site"),
        ("https://github.com.evil.example/a", "redirect to another site"),
        ("https://1.2.3.4/a", "redirect to an IP address"),
        ("http://github.com/a", "not https"),
    ):
        handler, seen = redirecting({"https://github.com/a": target})
        async with net(handler) as n:
            res = await n.get("https://github.com/a", policy=same_site("github.com"))
        assert res.blocked_redirect == reason
        assert seen == ["https://github.com/a"]


async def test_bodies_are_capped():
    big = b"x" * (MAX_BODY * 4)
    chunk = 64 * 1024
    responses = (
        lambda r: httpx.Response(200, content=big),
        lambda r: httpx.Response(200, stream=Wire(*(big[i : i + chunk] for i in range(0, len(big), chunk)))),
    )
    for respond in responses:
        async with net(respond) as n:
            res = await n.get("https://big.example/")
        assert res.truncated and len(res.body) == MAX_BODY
        with pytest.raises(BadResponse):
            res.json()


async def test_body_exactly_at_the_cap_is_whole():
    async with net(lambda r: httpx.Response(200, stream=Wire(b"y" * (MAX_BODY - 10), b"y" * 10))) as n:
        res = await n.get("https://exact.example/")
    assert not res.truncated and len(res.body) == MAX_BODY


class Wire(httpx.AsyncByteStream):
    """A body that arrives over the "network" in chunks, so httpx has not read or decoded it up front."""

    def __init__(self, *chunks: bytes):
        self.chunks = chunks

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk


def encoded(body: bytes, coding: str) -> httpx.Response:
    return httpx.Response(200, stream=Wire(body), headers={"content-encoding": coding, "content-type": "text/plain"})


def raw_deflate(data: bytes) -> bytes:
    packer = zlib.compressobj(wbits=-zlib.MAX_WBITS)
    return packer.compress(data) + packer.flush()


@pytest.mark.parametrize(
    "coding, pack",
    [
        ("gzip", gzip.compress),
        ("x-gzip", gzip.compress),
        ("deflate", zlib.compress),
        # without the zlib header, which some servers still label "deflate"
        ("deflate", raw_deflate),
        ("identity", bytes),
    ],
)
async def test_compressed_bodies_are_decoded(coding, pack):
    text = b"hello vantage " * 100
    packed = pack(text)
    async with net(lambda r: encoded(packed, coding)) as n:
        res = await n.get("https://z.example/")
    assert res.body == text and not res.truncated


async def test_compression_bomb_is_capped_while_inflating():
    bomb = gzip.compress(b"\0" * (32 * 1024 * 1024), compresslevel=9)
    assert len(bomb) < 64 * 1024  # small enough to arrive as one network chunk
    async with net(lambda r: encoded(bomb, "gzip")) as n:
        tracemalloc.start()
        try:
            res = await n.get("https://bomb.example/")
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
    assert res.truncated and len(res.body) == MAX_BODY
    # inflating the whole chunk at once would need the full 32 MB
    assert peak < 8 * 1024 * 1024


async def test_broken_or_layered_encodings_are_errors():
    for response in (encoded(b"not gzip at all", "gzip"), encoded(gzip.compress(gzip.compress(b"x")), "gzip, gzip")):
        async with net(lambda r, response=response: response) as n:
            with pytest.raises(FetchError):
                await n.get("https://odd.example/")


async def test_unknown_encoding_labels_are_ignored_like_httpx_does():
    async with net(lambda r: encoded(b"plain text", "utf-8")) as n:
        res = await n.get("https://misconfigured.example/")
    assert res.body == b"plain text"


async def test_only_decodable_encodings_are_advertised():
    seen = []

    def handler(request):
        seen.append(request.headers.get("accept-encoding"))
        return httpx.Response(200)

    async with net(handler) as n:
        await n.get("https://enc.example/")
    assert seen == ["gzip, deflate"]


class QuickNet(Net):
    deadline = 0.2


async def test_overall_deadline():
    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200)

    async with net(slow, cls=QuickNet) as n:
        with pytest.raises(FetchError) as err:
            await n.get("https://slow.example/")
    assert err.value.kind == "timeout"


async def test_per_host_and_global_limits():
    active: dict[str, int] = {}
    peak: dict[str, int] = {}
    total = {"now": 0, "peak": 0}

    async def handler(request):
        host = request.url.host
        active[host] = active.get(host, 0) + 1
        total["now"] += 1
        peak[host] = max(peak.get(host, 0), active[host])
        total["peak"] = max(total["peak"], total["now"])
        await asyncio.sleep(0.02)
        active[host] -= 1
        total["now"] -= 1
        return httpx.Response(200)

    async with net(handler, limiter=Limiter(6)) as n:
        await asyncio.gather(*(n.get(f"https://h{i % 3}.example/{i}") for i in range(30)))
    assert max(peak.values()) <= 4
    assert total["peak"] <= 6


class RecordingBackend(httpcore.AsyncNetworkBackend):
    def __init__(self):
        self.addresses = []

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.addresses.append(host)
        return object()

    async def sleep(self, seconds):
        pass


async def test_resolved_private_addresses_are_refused():
    async def resolve(host, port):
        return ["127.0.0.1", "10.1.2.3"]

    backend = PublicOnlyBackend(RecordingBackend(), resolve=resolve)
    with pytest.raises(FetchError) as err:
        await backend.connect_tcp("rebind.example", 443)
    assert err.value.kind == "blocked"


async def test_connects_to_the_checked_public_address():
    async def resolve(host, port):
        return ["10.0.0.5", "93.184.216.34"]

    inner = RecordingBackend()
    await PublicOnlyBackend(inner, resolve=resolve).connect_tcp("mixed.example", 443)
    assert inner.addresses == ["93.184.216.34"]


def test_direct_transport_installs_the_address_check():
    transport = direct_transport(httpx.Limits())
    assert isinstance(transport._pool._network_backend, PublicOnlyBackend)


async def test_proxy_setting_is_used_and_skips_the_address_check():
    s = Settings(proxy="socks5://127.0.0.1:9050")
    async with Net(s, Limiter(4)) as n:
        assert n.proxied
        pools = [t for t in n._client._mounts.values() if t is not None]  # noqa: SLF001
        assert pools, "the proxy should be mounted"


async def test_a_system_proxy_counts_as_proxied(monkeypatch):
    """httpx uses a system proxy on its own, so the raw TLS probe and plain DNS must stand down for it too."""
    monkeypatch.setattr(net_module, "env_proxy_configured", lambda: True)
    async with Net(Settings(timeout=5.0), Limiter(4)) as n:
        assert n.proxied
        assert isinstance(resolver_for(n), DohResolver)

    monkeypatch.setattr(net_module, "env_proxy_configured", lambda: False)
    async with Net(Settings(timeout=5.0), Limiter(4)) as n:
        assert not n.proxied
        assert isinstance(resolver_for(n), SystemResolver)
        assert isinstance(n._client._transport._pool._network_backend, PublicOnlyBackend)  # noqa: SLF001


@pytest.mark.parametrize("charset", ["idna", "undefined", "base64", "no-such-codec"])
def test_unusable_charset_labels_fall_back_to_utf8(charset):
    res = Fetched(
        url="https://odd.example/",
        status=200,
        headers=httpx.Headers({"content-type": f"text/html; charset={charset}"}),
        body="<title>café</title>".encode(),
    )
    assert res.text() == "<title>café</title>"


async def test_invalid_idna_hosts_are_refused_not_raised():
    """httpx decodes xn-- hosts lazily and idna raises; a hostile link or redirect must not escape as a crash."""
    handler, seen = redirecting(
        {
            "https://a.example/": "https://xn--localhost/a.png",
            "https://b.example/": "//xn--localhost/a.png",
        }
    )
    async with net(handler) as n:
        for start in ("https://a.example/", "https://b.example/"):
            with pytest.raises(FetchError) as err:
                await n.get(start)
            assert err.value.kind == "blocked"
        with pytest.raises(FetchError) as err:
            await n.get("https://xn--localhost/x")
        assert err.value.kind == "blocked" and "xn--localhost" in str(err.value)
    assert seen == ["https://a.example/", "https://b.example/"]


def test_scoped_addresses_are_never_public():
    assert public_ip("2606:4700::1111") is not None
    assert public_ip("2606:4700::1111%x?y#z") is None
    assert blocked_host_reason("2606:4700::1111%eth0") == "scoped address"


async def test_rebinding_is_refused_through_the_real_client_stack():
    """The resolved-address check raises deep inside httpcore; the caller must still see a "blocked" FetchError."""
    resolved = []

    async def resolve(host, port):
        resolved.append(host)
        return ["127.0.0.1"]

    transport = direct_transport(httpx.Limits())
    transport._pool._network_backend = PublicOnlyBackend(RecordingBackend(), resolve=resolve)  # noqa: SLF001
    async with Net(Settings(timeout=5.0), Limiter(4), transport=transport) as n:
        with pytest.raises(FetchError) as err:
            await n.get("https://rebind.example/")
    assert err.value.kind == "blocked" and resolved == ["rebind.example"]


@pytest.mark.parametrize("url", ["https://exa\x00mple.com/", "https://\u2488.example/"])
async def test_a_malformed_address_is_a_fetch_error(url):
    transport = httpx.MockTransport(lambda request: httpx.Response(200))
    async with Net(Settings(timeout=5.0), Limiter(4), transport=transport) as net:
        with pytest.raises(FetchError) as caught:
            await net.get(url)
    assert caught.value.kind == "blocked"


# ---------------------------------------------------------------- query strings and POST
async def test_a_query_already_in_the_url_is_kept():
    seen: list[str] = []

    def handler(request):
        seen.append(str(request.url))
        return httpx.Response(200)

    async with net(handler) as n:
        await n.get("https://avatars.example/a.png?s=200&gravatarproxy=n")
        await n.get("https://avatars.example/b.png?x-expires=1&x-signature=a%2Bb%3D")
        await n.get("https://api.example/v1?fields=all", params={"key": "abc"})
        await n.get("https://api.example/v2", params={"q": "daniel hart"})
    assert seen == [
        "https://avatars.example/a.png?s=200&gravatarproxy=n",
        "https://avatars.example/b.png?x-expires=1&x-signature=a%2Bb%3D",
        "https://api.example/v1?fields=all&key=abc",
        "https://api.example/v2?q=daniel+hart",
    ]


async def test_post_sends_a_json_body_and_reads_the_answer():
    seen: list[httpx.Request] = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": 5})

    async with net(handler) as n:
        res = await n.post(
            "https://rpc.example/?api=1",
            json={"jsonrpc": "2.0", "id": 1, "method": "getBalance", "params": ["daniel-hart"]},
            headers={"Accept": "application/json", "content-type": "text/plain"},
        )
    assert res.ok and res.json()["result"] == 5
    (request,) = seen
    assert request.method == "POST" and str(request.url) == "https://rpc.example/?api=1"
    assert request.headers["content-type"] == "application/json"
    assert request.headers["accept"] == "application/json"
    assert request.content == b'{"jsonrpc":"2.0","id":1,"method":"getBalance","params":["daniel-hart"]}'


@pytest.mark.parametrize(
    "url",
    ["http://rpc.example/", "https://127.0.0.1/", "https://localhost/", "https://10.0.0.1/", "https://[::1]/", "https://exa\x00mple.com/"],
)
async def test_post_has_the_same_address_rules_as_get(url):
    calls: list[httpx.Request] = []
    async with net(lambda r: calls.append(r) or httpx.Response(200)) as n:
        with pytest.raises(FetchError) as err:
            await n.post(url, json={})
    assert err.value.kind == "blocked" and calls == []


async def test_post_never_follows_a_redirect():
    calls: list[str] = []

    def handler(request):
        calls.append(f"{request.method} {request.url}")
        return httpx.Response(307, headers={"location": "https://elsewhere.example/"})

    async with net(handler) as n:
        res = await n.post("https://rpc.example/", json={"a": 1})
    assert res.status == 307 and res.redirects == [] and res.body == b""
    assert calls == ["POST https://rpc.example/"]


async def test_post_bodies_must_be_json_and_small():
    calls: list[httpx.Request] = []
    async with net(lambda r: calls.append(r) or httpx.Response(200)) as n:
        for body in ({"a": object()}, {"a": float("nan")}, {"a": "x" * (net_module.MAX_POST_BODY + 1)}):
            with pytest.raises(FetchError) as err:
                await n.post("https://rpc.example/", json=body)
            assert err.value.kind == "blocked"
    assert calls == []


async def test_post_answers_are_capped_and_have_a_deadline():
    big = b"x" * (MAX_BODY * 2)
    async with net(lambda r: httpx.Response(200, stream=Wire(big))) as n:
        res = await n.post("https://rpc.example/", json={})
    assert res.truncated and len(res.body) == MAX_BODY

    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200)

    async with net(slow, cls=QuickNet) as n:
        with pytest.raises(FetchError) as err:
            await n.post("https://rpc.example/", json={})
    assert err.value.kind == "timeout"


async def test_post_shares_the_per_host_limit():
    active = {"now": 0, "peak": 0}

    async def handler(request):
        active["now"] += 1
        active["peak"] = max(active["peak"], active["now"])
        await asyncio.sleep(0.02)
        active["now"] -= 1
        return httpx.Response(200)

    async with net(handler) as n:
        await asyncio.gather(*(n.post("https://rpc.example/", json={"i": i}) for i in range(12)))
    assert active["peak"] <= net_module.PER_HOST


async def test_post_checks_the_resolved_address():
    resolved = []

    async def resolve(host, port):
        resolved.append(host)
        return ["127.0.0.1"]

    transport = direct_transport(httpx.Limits())
    transport._pool._network_backend = PublicOnlyBackend(RecordingBackend(), resolve=resolve)  # noqa: SLF001
    async with Net(Settings(timeout=5.0), Limiter(4), transport=transport) as n:
        with pytest.raises(FetchError) as err:
            await n.post("https://rebind.example/", json={})
    assert err.value.kind == "blocked" and resolved == ["rebind.example"]


async def test_post_goes_through_the_proxy_setting():
    """The proxy the person set carries POST requests too: a local stand-in proxy sees the
    CONNECT for the RPC host, and refusing it fails the request as a proxy error."""
    lines: list[bytes] = []

    async def proxy(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        lines.append(await reader.readline())
        writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(proxy, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        async with Net(Settings(timeout=5.0, proxy=f"http://127.0.0.1:{port}"), Limiter(4)) as n:
            with pytest.raises(FetchError) as err:
                await n.post("https://rpc.example/", json={})
    finally:
        server.close()
        await server.wait_closed()
    assert lines and lines[0].startswith(b"CONNECT rpc.example:443 ")
    assert err.value.kind == "proxy"
