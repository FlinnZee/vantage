"""/release: the update check goes through the engine's guarded client, not the webview."""
import httpx
import pytest

from app import AppConfig, create_app
from engine import release

TOKEN = "t0ken"
BASE = "http://127.0.0.1:8765"
AUTH = {"X-Vantage-Token": TOKEN}
LATEST = "https://api.github.com/repos/FlinnZee/vantage/releases/latest"

RELEASE = {
    "tag_name": "v2.0.1",
    "html_url": "https://github.com/FlinnZee/vantage/releases/tag/v2.0.1",
    "body": "Fixes.",
    "published_at": "2026-12-01T10:00:00Z",
}


def client(handler, tmp_path) -> httpx.AsyncClient:
    app = create_app(
        AppConfig(token=TOKEN, port=8765, data_dir=tmp_path),
        transforms=[],
        transport=httpx.MockTransport(handler),
    )
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH)


def answering(response: httpx.Response | Exception, seen: list[httpx.Request]):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if isinstance(response, Exception):
            raise response
        return response

    return handler


async def test_latest_release_comes_through_the_engine(tmp_path):
    seen: list[httpx.Request] = []
    async with client(answering(httpx.Response(200, json=RELEASE), seen), tmp_path) as c:
        await c.put("/settings", json={"user_agent": "Investigator/1.0"})
        r = await c.get("/release")
    assert r.status_code == 200
    assert r.json() == {
        "version": "2.0.1",
        "tag": "v2.0.1",
        "url": "https://github.com/FlinnZee/vantage/releases/tag/v2.0.1",
        "notes": "Fixes.",
        "published_at": "2026-12-01T10:00:00Z",
    }
    assert [str(req.url) for req in seen] == [LATEST]
    # the user's settings apply, as for every lookup
    assert seen[0].headers["user-agent"] == "Investigator/1.0"


async def test_a_good_answer_is_reused(tmp_path, monkeypatch):
    seen: list[httpx.Request] = []
    async with client(answering(httpx.Response(200, json=RELEASE), seen), tmp_path) as c:
        first = await c.get("/release")
        second = await c.get("/release")
        assert len(seen) == 1 and first.json() == second.json()
        monkeypatch.setattr(release, "CACHE_SECONDS", 0.0)
        await c.get("/release")
    assert len(seen) == 2


@pytest.mark.parametrize(
    "html_url",
    [
        "https://github.com/someone/else/releases/tag/v2.0.1",
        "https://github.com/FlinnZee/vantage-fake/releases/tag/v2.0.1",
        "https://github.com/FlinnZee/vantage/releases",
        "https://github.com/FlinnZee/vantage/releases/../../../evil/repo",
        "https://github.com/FlinnZee/vantage/releases/%2e%2e/%2e%2e/evil",
        "https://github.com/FlinnZee/vantage/releases/..\\..\\..\\evil\\repo",
        "javascript:alert(1)",
        None,
    ],
)
async def test_the_link_only_leads_to_this_projects_releases(html_url, tmp_path):
    body = {**RELEASE, "html_url": html_url}
    async with client(answering(httpx.Response(200, json=body), []), tmp_path) as c:
        r = await c.get("/release")
    assert r.json()["url"] == "https://github.com/FlinnZee/vantage/releases"


async def test_missing_fields_are_null(tmp_path):
    async with client(answering(httpx.Response(200, json={"tag_name": "2.1.0"}), []), tmp_path) as c:
        r = await c.get("/release")
    assert r.json() == {
        "version": "2.1.0",
        "tag": "2.1.0",
        "url": "https://github.com/FlinnZee/vantage/releases",
        "notes": None,
        "published_at": None,
    }


async def test_no_release_yet_is_404_and_not_cached(tmp_path):
    seen: list[httpx.Request] = []
    async with client(answering(httpx.Response(404, json={"message": "Not Found"}), seen), tmp_path) as c:
        r = await c.get("/release")
        await c.get("/release")
    assert r.status_code == 404
    assert r.json() == {"detail": "No release has been published yet."}
    assert len(seen) == 2


@pytest.mark.parametrize("status", [403, 429])
async def test_rate_limiting_is_429(status, tmp_path):
    limited = httpx.Response(status, headers={"x-ratelimit-remaining": "0"}, json={"message": "API rate limit exceeded"})
    async with client(answering(limited, []), tmp_path) as c:
        r = await c.get("/release")
    assert r.status_code == 429
    assert r.json() == {"detail": "GitHub is limiting requests from this network. Try again in an hour."}


@pytest.mark.parametrize(
    "failure",
    [
        httpx.ConnectError("connection refused"),
        httpx.ProxyError("407 Proxy Authentication Required"),
        httpx.ReadTimeout("timed out"),
        httpx.Response(500, text="oops"),
        httpx.Response(200, text="<html>captive portal</html>"),
        httpx.Response(200, json={"message": "no tag"}),
        httpx.Response(302, headers={"location": "https://evil.example/latest"}),
    ],
)
async def test_failures_are_502_with_a_sentence(failure, tmp_path):
    seen: list[httpx.Request] = []
    async with client(answering(failure, seen), tmp_path) as c:
        r = await c.get("/release")
        assert r.status_code == 502
        detail = r.json()["detail"]
        assert detail.endswith(".") and "GitHub" in detail
        # a failure is not remembered: the next check asks again
        await c.get("/release")
    assert len(seen) == 2


async def test_token_is_required(tmp_path):
    seen: list[httpx.Request] = []
    app = create_app(
        AppConfig(token=TOKEN, port=8765, data_dir=tmp_path),
        transforms=[],
        transport=httpx.MockTransport(answering(httpx.Response(200, json=RELEASE), seen)),
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as c:
        r = await c.get("/release")
    assert r.status_code == 401
    assert seen == []


async def test_a_normal_release_link_is_kept(tmp_path):
    link = "https://github.com/FlinnZee/vantage/releases/tag/v2.0.1"
    async with client(answering(httpx.Response(200, json={**RELEASE, "html_url": link}), []), tmp_path) as c:
        r = await c.get("/release")
    assert r.json()["url"] == link


async def test_check_now_asks_github_again(tmp_path):
    seen: list[httpx.Request] = []
    async with client(answering(httpx.Response(200, json=RELEASE), seen), tmp_path) as c:
        await c.get("/release")
        await c.get("/release")
        await c.get("/release", params={"fresh": "true"})
    assert len(seen) == 2


async def test_a_dead_proxy_is_named_as_the_problem(tmp_path):
    async with client(answering(httpx.ConnectError("refused"), []), tmp_path) as c:
        saved = await c.put("/settings", json={"proxy": "socks5h://127.0.0.1:9"})
        assert saved.status_code == 200
        r = await c.get("/release")
    assert r.status_code == 502
    assert "proxy" in r.json()["detail"]


async def test_without_a_proxy_the_connection_is_blamed(tmp_path):
    async with client(answering(httpx.ConnectError("refused"), []), tmp_path) as c:
        r = await c.get("/release")
    assert r.status_code == 502
    assert "proxy" not in r.json()["detail"]
