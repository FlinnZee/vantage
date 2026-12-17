"""The HTTP API end to end, with fake sources: SSE framing, validation, /expand and settings."""
import json

import httpx
import pytest

from app import AppConfig, create_app
from engine.registry import Ctx, Result, Transform
from engine.types import Entity

TOKEN = "t0ken"
BASE = "http://127.0.0.1:8765"
AUTH = {"X-Vantage-Token": TOKEN}


async def fake_email(entity: Entity, ctx: Ctx) -> Result:
    out = Result()
    out.link(entity, Entity(type="username", value="alice", confidence="unverified", method="local part"), "handle")
    out.link(entity, Entity(type="domain", value="example.com", confidence="confirmed", method="domain of the address"), "domain")
    out.annotate(entity, props={"checked": "yes"})
    return out


async def fake_domain(entity: Entity, ctx: Ctx) -> Result:
    out = Result()
    out.link(entity, Entity(type="ip", value="203.0.113.5", confidence="confirmed"), "resolves to")
    return out


async def fake_user(entity: Entity, ctx: Ctx) -> Result:
    return Result()


FAKES = [
    Transform("mailer", "Mailer", frozenset({"email"}), "fake email source", True, fake_email),
    Transform("dommer", "Dommer", frozenset({"domain"}), "fake domain source", True, fake_domain),
    Transform("userer", "Userer", frozenset({"username"}), "fake username source", False, fake_user),
]


def client(tmp_path=None) -> httpx.AsyncClient:
    app = create_app(AppConfig(token=TOKEN, port=8765, data_dir=tmp_path), transforms=FAKES)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH)


def frames(text: str) -> list[dict]:
    assert text.endswith("\n\n")
    chunks = text.split("\n\n")[:-1]
    out = []
    for chunk in chunks:
        assert chunk.startswith("data: ") and "\n" not in chunk
        out.append(json.loads(chunk[len("data: ") :]))
    return out


async def test_full_run_is_framed_as_sse():
    async with client() as c:
        r = await c.post("/investigate", json={"value": " Alice@Example.com ", "kind": "auto", "depth": 2})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache"
    events = frames(r.text)
    kinds = [e["event"] for e in events]
    assert kinds[0] == "start" and kinds[-1] == "done" and "error" not in kinds

    start = events[0]
    assert start["seed"] == {
        "id": "email:alice@example.com",
        "type": "email",
        "label": "alice@example.com",
        "value": "alice@example.com",
        "source": "input",
        "sources": ["input"],
        "depth": 0,
        "seed": True,
    }
    assert start["plan"] == [{"source_id": "mailer", "name": "Mailer", "entity_id": "email:alice@example.com", "depth": 0}]
    assert isinstance(start["run_id"], str) and start["run_id"]

    batches = [e for e in events if e["event"] == "batch"]
    first = batches[0]
    assert first["source_id"] == "mailer" and first["parent"] == "email:alice@example.com" and first["depth"] == 1
    ids = {e["id"] for e in first["entities"]}
    assert {"username:alice", "domain:example.com", "email:alice@example.com"} <= ids
    # depth 2 pivots on the confirmed domain, not on the unverified username
    pivot = [b for b in batches if b["source_id"] == "dommer"]
    assert pivot and pivot[0]["parent"] == "domain:example.com" and pivot[0]["depth"] == 2
    assert not any(e["event"] == "source" and e["entity_id"] == "username:alice" for e in events)

    queued = [e for e in events if e["event"] == "source" and e["source_id"] == "dommer"]
    assert [e["state"] for e in queued] == ["queued", "running", "done"]
    done = events[-1]
    assert done["entities"] == 3 and done["sources"] == 2 and done["truncated"] is False
    assert isinstance(done["ms"], int)


async def test_explicit_kind_is_used_for_the_seed_type():
    async with client() as c:
        r = await c.post("/investigate", json={"value": "example.io", "kind": "domain"})
    start = frames(r.text)[0]
    assert start["seed"]["type"] == "domain" and start["seed"]["id"] == "domain:example.io"


@pytest.mark.parametrize(
    "body, message",
    [
        ({"value": "not-an-email", "kind": "email"}, "That does not look like an email address."),
        ({"value": "a" * 300, "kind": "auto"}, "That is longer than any identifier Vantage can look up."),
        ({"value": "x@y.co", "kind": "carrier-pigeon"}, "Unknown kind: carrier-pigeon"),
        ({"value": "x@y.co", "sources": ["nope"]}, "Unknown source: nope"),
        ({"value": "   "}, "Type something to search for."),
    ],
)
async def test_bad_input_is_a_422_before_streaming(body, message):
    async with client() as c:
        r = await c.post("/investigate", json=body)
    assert r.status_code == 422
    assert r.headers["content-type"] == "application/json"
    assert r.json() == {"detail": message}


@pytest.mark.parametrize("body", [{"value": "x@y.co", "depth": 4}, {"value": "x@y.co", "depth": 0}, {"value": 5}, {}])
async def test_schema_errors_are_422(body):
    async with client() as c:
        r = await c.post("/investigate", json=body)
    assert r.status_code == 422 and isinstance(r.json()["detail"], str)


async def test_sources_restrict_the_run():
    async with client() as c:
        r = await c.post("/investigate", json={"value": "alice@example.com", "depth": 2, "sources": ["dommer"]})
    events = frames(r.text)
    assert events[0]["plan"] == []
    assert events[-1]["event"] == "done" and events[-1]["entities"] == 0


async def test_expand_echoes_the_entity_and_keeps_its_id():
    entity = {"id": "domain:example.com", "type": "domain", "value": "example.com", "label": "example.com", "depth": 1}
    async with client() as c:
        r = await c.post("/expand", json={"entity": entity, "depth": 1})
    events = frames(r.text)
    start = events[0]
    assert start["seed"]["id"] == "domain:example.com"
    assert start["seed"].get("seed") is None and start["seed"]["depth"] == 1
    batch = next(e for e in events if e["event"] == "batch")
    assert batch["parent"] == "domain:example.com" and batch["depth"] == 2
    assert batch["entities"][0]["depth"] == 2


async def test_expand_validates_searchable_values():
    async with client() as c:
        r = await c.post("/expand", json={"entity": {"type": "domain", "value": "evil.example/x@127.0.0.1"}, "depth": 1})
        assert r.status_code == 422
        r = await c.post("/expand", json={"entity": {"type": "planet", "value": "mars"}, "depth": 1})
        assert r.status_code == 422 and r.json()["detail"] == "Unknown entity type: planet"
        # non-searchable types are accepted; with no source for them the run is simply empty
        r = await c.post("/expand", json={"entity": {"type": "org", "value": "Example Net"}, "depth": 1})
        assert r.status_code == 200 and frames(r.text)[-1]["event"] == "done"


async def test_settings_roundtrip_and_sources(tmp_path):
    async with client(tmp_path) as c:
        r = await c.get("/settings")
        assert r.status_code == 200 and r.json()["concurrency"] == 16
        r = await c.put("/settings", json={"timeout": 12, "disabled_sources": ["dommer"]})
        assert r.status_code == 200
        assert r.json()["timeout"] == 12 and r.json()["disabled_sources"] == ["dommer"]
        r = await c.put("/settings", json={"concurrency": 0})
        assert r.status_code == 422 and "Concurrency" in r.json()["detail"]
        r = await c.put("/settings", content=b"[1,2]", headers={"Content-Type": "application/json"})
        assert r.status_code == 422
        r = await c.get("/sources")
        sources = {s["id"]: s for s in r.json()["sources"]}
        assert sources["dommer"]["enabled"] is False and sources["mailer"]["enabled"] is True
        assert sources["userer"] == {
            "id": "userer",
            "name": "Userer",
            "accepts": ["username"],
            "description": "fake username source",
            "network": False,
            "enabled": True,
        }
        r = await c.post("/investigate", json={"value": "alice@example.com", "depth": 2})
    events = frames(r.text)
    skipped = [e for e in events if e["event"] == "source" and e["source_id"] == "dommer"]
    assert skipped == []  # disabled sources are only reported for the entity that was asked about
    assert json.loads((tmp_path / "settings.json").read_text())["timeout"] == 12


async def test_real_registry_is_served():
    app = create_app(AppConfig(token=TOKEN, port=8765))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH) as c:
        sources = (await c.get("/sources")).json()["sources"]
        health = (await c.get("/health")).json()
    ids = [s["id"] for s in sources]
    assert health["transforms"] == len(ids) == len(set(ids))
    for expected in (
        "footprint", "github", "github_emails", "email", "gravatar", "xposedornot", "disposable", "mail_security",
        "dns", "crtsh", "hackertarget", "web", "wayback", "rdap", "ip_geo", "internetdb", "rdns", "tor_exit",
        "phone", "crypto", "discord", "name_permutations",
    ):
        assert expected in ids
    local = {s["id"] for s in sources if not s["network"]}
    assert local == {"disposable", "phone", "discord", "name_permutations"}


async def test_settings_that_cannot_be_written_are_a_500_and_not_applied(tmp_path):
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("x")
    async with client(blocker) as c:
        r = await c.put("/settings", json={"timeout": 20})
        assert r.status_code == 500 and r.json()["detail"].startswith("Settings could not be saved")
        assert (await c.get("/settings")).json()["timeout"] == 10


async def test_expand_accepts_deep_board_entities():
    entity = {"id": "domain:example.com", "type": "domain", "value": "example.com", "depth": 250}
    async with client() as c:
        r = await c.post("/expand", json={"entity": entity, "depth": 1})
    assert r.status_code == 200 and frames(r.text)[0]["seed"]["depth"] == 250
