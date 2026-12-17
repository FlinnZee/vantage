"""Host, CORS and token checks, including the preflight a browser sends before the real request."""
import httpx
import pytest

from app import AppConfig, create_app

TOKEN = "s3cret-token"
PORT = 8765
BASE = f"http://127.0.0.1:{PORT}"
AUTH = {"X-Vantage-Token": TOKEN}


def client(dev_origins: bool = False) -> httpx.AsyncClient:
    app = create_app(AppConfig(token=TOKEN, port=PORT, dev_origins=dev_origins))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE)


async def status(method: str, path: str, *, dev_origins: bool = False, **kw) -> httpx.Response:
    async with client(dev_origins) as c:
        return await c.request(method, path, **kw)


async def preflight(origin: str, path: str = "/investigate", *, dev_origins: bool = False) -> httpx.Response:
    return await status(
        "OPTIONS",
        path,
        dev_origins=dev_origins,
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-vantage-token,content-type",
        },
    )


async def test_health_requires_the_token():
    assert (await status("GET", "/health")).status_code == 401
    assert (await status("GET", "/health", headers={"X-Vantage-Token": "wrong"})).status_code == 401
    assert (await status("GET", "/health", headers={"X-Vantage-Token": TOKEN + "x"})).status_code == 401
    r = await status("GET", "/health", headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True and body["version"] == "2.0.0" and body["transforms"] > 15


@pytest.mark.parametrize("path", ["/sources", "/settings", "/nope"])
async def test_every_path_requires_the_token(path):
    assert (await status("GET", path)).status_code == 401


async def test_post_and_put_require_the_token():
    assert (await status("POST", "/investigate", json={"value": "a@b.co"})).status_code == 401
    assert (await status("PUT", "/settings", json={"timeout": 5})).status_code == 401


@pytest.mark.parametrize("host", ["evil.example", f"evil.example:{PORT}", "127.0.0.1:9999", "127.0.0.1", f"0.0.0.0:{PORT}"])
async def test_foreign_host_header_is_refused(host):
    r = await status("GET", "/health", headers={**AUTH, "Host": host})
    assert r.status_code == 400


async def test_localhost_host_header_is_accepted():
    r = await status("GET", "/health", headers={**AUTH, "Host": f"localhost:{PORT}"})
    assert r.status_code == 200


@pytest.mark.parametrize("origin", ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"])
async def test_preflight_from_the_app_succeeds_without_a_token(origin):
    r = await preflight(origin)
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == origin
    allowed = r.headers["access-control-allow-headers"].lower()
    assert "x-vantage-token" in allowed and "content-type" in allowed


async def test_preflight_from_an_attacker_origin_fails():
    r = await preflight("https://evil.example")
    assert r.status_code == 400
    assert "access-control-allow-origin" not in r.headers


async def test_attacker_origin_cannot_read_responses():
    r = await status("GET", "/health", headers={**AUTH, "Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers
    r = await status("GET", "/health", headers={"Origin": "https://evil.example"})
    assert r.status_code == 401 and "access-control-allow-origin" not in r.headers


async def test_app_origin_can_read_a_401():
    r = await status("GET", "/health", headers={"Origin": "tauri://localhost"})
    assert r.status_code == 401
    assert r.headers["access-control-allow-origin"] == "tauri://localhost"


async def test_dev_origins_only_when_enabled():
    assert (await preflight("http://localhost:5123")).status_code == 400
    r = await preflight("http://localhost:5123", dev_origins=True)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "http://localhost:5123"
    assert (await preflight("http://127.0.0.1:5123", dev_origins=True)).status_code == 200


async def test_preflight_cannot_ask_for_other_methods():
    r = await status("OPTIONS", "/settings", headers={"Origin": "tauri://localhost", "Access-Control-Request-Method": "DELETE"})
    assert r.status_code == 400


async def test_oversized_body_is_refused():
    r = await status(
        "POST", "/investigate", content=b"x" * (70 * 1024), headers={**AUTH, "Content-Type": "application/json"}
    )
    assert r.status_code == 413


async def chunked(size: int):
    for _ in range(size // 1024):
        yield b"x" * 1024


@pytest.mark.parametrize("method, path", [("POST", "/investigate"), ("POST", "/expand"), ("PUT", "/settings")])
async def test_oversized_chunked_body_is_refused(method, path):
    # no Content-Length, so only counting what actually arrives can catch it
    r = await status(method, path, content=chunked(70 * 1024), headers={**AUTH, "Content-Type": "application/json"})
    assert "content-length" not in r.request.headers
    assert r.status_code == 413 and r.json() == {"detail": "Request body too large"}


async def test_small_chunked_body_is_accepted():
    async def body():
        yield b'{"timeout":'
        yield b" 12}"

    r = await status("PUT", "/settings", content=body(), headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 200 and r.json()["timeout"] == 12
