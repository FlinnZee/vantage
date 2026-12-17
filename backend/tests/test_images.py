"""/image: avatars come through the engine, raster only, vetted by magic bytes, cached once."""
import asyncio

import httpx
import pytest

from app import AppConfig, create_app
from engine.images import PictureCache, Picture, sniff

TOKEN = "t0ken"
BASE = "http://127.0.0.1:8765"
AUTH = {"X-Vantage-Token": TOKEN}

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'


def client(handler, tmp_path) -> httpx.AsyncClient:
    app = create_app(
        AppConfig(token=TOKEN, port=8765, data_dir=tmp_path),
        transforms=[],
        transport=httpx.MockTransport(handler),
    )
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH)


@pytest.mark.parametrize(
    "body,kind",
    [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (b"GIF89a" + b"\x00" * 10, "image/gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"\x00\x00\x00\x1cftypavif\x00\x00", "image/avif"),
        (SVG, None),
        (b"<!doctype html><title>x</title>", None),
        (b"", None),
    ],
)
def test_sniff_trusts_bytes_not_labels(body, kind):
    assert sniff(body) == kind


async def test_picture_is_served_with_its_real_type(tmp_path):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        # a wrong label must not matter: the bytes decide
        return httpx.Response(200, content=PNG, headers={"content-type": "text/html"})

    async with client(handler, tmp_path) as c:
        r = await c.get("/image", params={"u": "https://avatars.example.org/u/1.png"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.content == PNG
    assert seen == ["https://avatars.example.org/u/1.png"]


async def test_svg_and_html_are_refused(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        body = SVG if request.url.path.endswith(".svg") else b"<html></html>"
        return httpx.Response(200, content=body, headers={"content-type": "image/png"})

    async with client(handler, tmp_path) as c:
        svg = await c.get("/image", params={"u": "https://cdn.example.org/a.svg"})
        html = await c.get("/image", params={"u": "https://cdn.example.org/a.png"})
    assert svg.status_code == 415
    assert html.status_code == 415
    assert "picture" in svg.json()["detail"]


@pytest.mark.parametrize(
    "url",
    [
        "",
        "http://cdn.example.org/a.png",
        "file:///etc/passwd",
        "https://127.0.0.1/a.png",
        "https://localhost/a.png",
        "https://10.0.0.2/a.png",
        "https://[::1]/a.png",
        "https://user:pass@cdn.example.org/a.png",
        "https://cdn.example.org/" + "a" * 3000,
        # not valid IDNA: httpx raises when it decodes the host
        "https://xn--localhost/a.png",
        "https://[64:ff9b::a00:1]/a.png",
    ],
)
async def test_unsafe_addresses_never_reach_the_network(url, tmp_path):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url)
        return httpx.Response(200, content=PNG)

    async with client(handler, tmp_path) as c:
        r = await c.get("/image", params={"u": url})
    assert r.status_code == 400
    assert calls == []


async def test_upstream_errors_and_oversize(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/missing.png":
            return httpx.Response(404, text="nope")
        return httpx.Response(200, content=PNG + b"\x00" * (4 * 1024 * 1024))

    async with client(handler, tmp_path) as c:
        missing = await c.get("/image", params={"u": "https://cdn.example.org/missing.png"})
        huge = await c.get("/image", params={"u": "https://cdn.example.org/huge.png"})
    assert missing.status_code == 404
    assert huge.status_code == 413


async def test_redirect_to_a_private_address_is_refused(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "https://192.168.1.1/admin.png"})

    async with client(handler, tmp_path) as c:
        r = await c.get("/image", params={"u": "https://cdn.example.org/a.png"})
    assert r.status_code == 502


async def test_redirect_to_an_invalid_host_name_is_refused(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "https://xn--localhost/a.png"})

    async with client(handler, tmp_path) as c:
        r = await c.get("/image", params={"u": "https://cdn.example.org/a.png"})
    assert r.status_code == 502
    assert "redirect" in r.json()["detail"]


async def test_token_is_required(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=PNG)

    app = create_app(AppConfig(token=TOKEN, port=8765, data_dir=tmp_path), transforms=[], transport=httpx.MockTransport(handler))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as c:
        r = await c.get("/image", params={"u": "https://cdn.example.org/a.png"})
    assert r.status_code == 401


async def test_one_fetch_per_address_even_when_asked_at_once():
    cache = PictureCache()
    calls = 0

    async def fetch(url: str) -> Picture:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)
        return Picture(PNG, "image/png")

    got = await asyncio.gather(*(cache.get("https://a.example/x.png", fetch) for _ in range(20)))
    assert calls == 1
    assert all(p.body == PNG for p in got)
    await cache.get("https://a.example/x.png", fetch)
    assert calls == 1


async def test_failures_are_not_cached():
    cache = PictureCache()
    calls = 0

    async def fetch(url: str) -> Picture:
        nonlocal calls
        calls += 1
        raise RuntimeError("boom")

    for _ in range(2):
        with pytest.raises(RuntimeError):
            await cache.get("https://a.example/x.png", fetch)
    assert calls == 2


async def test_cache_evicts_by_count_and_bytes():
    cache = PictureCache(items=3, max_bytes=10_000)

    async def fetch(url: str) -> Picture:
        return Picture(b"x" * 4000, "image/png")

    for i in range(5):
        await cache.get(f"https://a.example/{i}.png", fetch)
    # 10 000 bytes hold two 4 000-byte pictures
    assert len(cache) == 2
