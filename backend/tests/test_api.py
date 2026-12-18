"""The HTTP API end to end, with fake sources: SSE framing, validation, /expand, settings and API keys."""
import json
import re
from pathlib import Path

import httpx
import pytest
from keyring.errors import KeyringLocked
from test_credentials import SECRET, MemoryKeyring

import engine.transforms
from app import AppConfig, create_app
from engine import credentials
from engine.detect import detect_kind
from engine.registry import NEEDS_KEY, Ctx, Result, Transform
from engine.types import ENTITY_TYPES, SEARCHABLE, Entity, is_digest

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


def client(tmp_path=None, transforms=FAKES, headers=AUTH) -> httpx.AsyncClient:
    app = create_app(AppConfig(token=TOKEN, port=8765, data_dir=tmp_path), transforms=transforms)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=headers)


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
        r = await c.post("/investigate", json={"value": " Nadia@Example.com ", "kind": "auto", "depth": 2})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache"
    events = frames(r.text)
    kinds = [e["event"] for e in events]
    assert kinds[0] == "start" and kinds[-1] == "done" and "error" not in kinds

    start = events[0]
    assert start["seed"] == {
        "id": "email:nadia@example.com",
        "type": "email",
        "label": "nadia@example.com",
        "value": "nadia@example.com",
        "source": "input",
        "sources": ["input"],
        "depth": 0,
        "seed": True,
    }
    assert start["plan"] == [{"source_id": "mailer", "name": "Mailer", "entity_id": "email:nadia@example.com", "depth": 0}]
    assert isinstance(start["run_id"], str) and start["run_id"]

    batches = [e for e in events if e["event"] == "batch"]
    first = batches[0]
    assert first["source_id"] == "mailer" and first["parent"] == "email:nadia@example.com" and first["depth"] == 1
    ids = {e["id"] for e in first["entities"]}
    assert {"username:alice", "domain:example.com", "email:nadia@example.com"} <= ids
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
        r = await c.post("/investigate", json={"value": "nadia@example.com", "depth": 2, "sources": ["dommer"]})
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
            "needs_key": None,
            "active": False,
            "paid": False,
            "takes_ens": False,
            "chains": None,
        }
        r = await c.post("/investigate", json={"value": "nadia@example.com", "depth": 2})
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
    # module discovery keeps 2.0's sources in 2.0's order (others may join in between)
    assert [i for i in ids if i in V20_ORDER] == list(V20_ORDER)
    assert engine.transforms.UNLOADED == (), "a folder of sources needs an __init__.py"
    for s in sources:
        assert s["needs_key"] is None or s["needs_key"] in credentials.KEYS
        assert isinstance(s["active"], bool) and isinstance(s["paid"], bool)
        assert set(s["accepts"]) <= set(ENTITY_TYPES)
    for expected in (
        "footprint", "github", "github_emails", "email", "gravatar", "xposedornot", "disposable", "mail_security",
        "dns", "crtsh", "hackertarget", "web", "wayback", "rdap", "ip_geo", "internetdb", "rdns", "tor_exit",
        "phone", "crypto", "discord", "name_permutations",
    ):
        assert expected in ids
    # 2.0's offline sources are still offline; newer ones may join them
    local = {s["id"] for s in sources if not s["network"]}
    assert {"disposable", "phone", "discord", "name_permutations"} <= local


V20_ORDER = (
    "footprint", "github", "github_emails", "email", "gravatar", "xposedornot", "disposable", "mail_security",
    "dns", "crtsh", "hackertarget", "web", "wayback", "rdap", "ip_geo", "internetdb", "rdns", "tor_exit",
    "phone", "crypto", "discord", "name_permutations",
)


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


# ---------------------------------------------------------------- 2.1: types and input kinds
def test_entity_types_match_the_ui():
    ts = (Path(__file__).resolve().parents[2] / "src" / "engine" / "types.ts").read_text(encoding="utf-8")
    block = re.search(r"export const ENTITY_TYPES = \[(.*?)\] as const;", ts, re.S)
    assert block, "ENTITY_TYPES not found in src/engine/types.ts"
    assert tuple(re.findall(r'"([a-z_]+)"', block.group(1))) == ENTITY_TYPES
    searchable = re.search(r"export const SEARCHABLE: EntityType\[\] = \[(.*?)\];", ts, re.S)
    assert searchable and tuple(re.findall(r'"([a-z_]+)"', searchable.group(1))) == SEARCHABLE
    for t in ("certificate", "asn", "hash", "transaction", "post", "paste", "snapshot", "file", "repo", "pgp_key"):
        assert Entity(type=t, value="x").id == f"{t}:x"


@pytest.mark.parametrize(
    "value, kind, seed_type, seed_value",
    [
        ("AS64500", "auto", "asn", "AS64500"),
        (" AS 64500 ", "auto", "asn", "AS64500"),
        ("ASN 64500", "auto", "asn", "AS64500"),
        ("as64500", "asn", "asn", "AS64500"),
        ("64500", "asn", "asn", "AS64500"),
        # on its own, an AS number needs the capital AS or ASN: these stay usernames
        ("as2020", "auto", "username", "as2020"),
        ("asn1", "auto", "username", "asn1"),
        ("As64500", "auto", "username", "As64500"),
        ("AS0064500", "asn", "asn", "AS64500"),
        ("AS4200000000", "auto", "asn", "AS4200000000"),
        ("D41D8CD98F00B204E9800998ECF8427E", "auto", "hash", "d41d8cd98f00b204e9800998ecf8427e"),
        ("da39a3ee5e6b4b0d3255bfef95601890afd80709", "auto", "hash", "da39a3ee5e6b4b0d3255bfef95601890afd80709"),
        ("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "hash", "hash",
         "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
        # a 32-character hex string that would also pass as a legacy Bitcoin address reads as a hash
        ("1a2b3c4d5e6f7a8b9c1d2e3f4a5b6c7d", "auto", "hash", "1a2b3c4d5e6f7a8b9c1d2e3f4a5b6c7d"),
        ("daniel-hart", "auto", "username", "daniel-hart"),
        ("abc123", "auto", "username", "abc123"),
    ],
)
async def test_asn_and_hash_are_searchable(value, kind, seed_type, seed_value):
    async with client() as c:
        r = await c.post("/investigate", json={"value": value, "kind": kind})
    assert r.status_code == 200, r.text
    seed = frames(r.text)[0]["seed"]
    assert seed["type"] == seed_type and seed["value"] == seed_value
    assert seed["id"] == f"{seed_type}:{seed_value.lower()}"
    assert detect_kind(value) == seed_type or kind != "auto"


@pytest.mark.parametrize(
    "body, message",
    [
        ({"value": "AS0", "kind": "asn"}, "That is not an AS number. It looks like AS64500."),
        ({"value": "AS4294967296", "kind": "asn"}, "That is not an AS number. It looks like AS64500."),
        ({"value": "Example Net", "kind": "asn"}, "That is not an AS number. It looks like AS64500."),
        ({"value": "abc", "kind": "hash"},
         "A hash here is an MD5, SHA-1 or SHA-256 digest: 32, 40 or 64 hex characters."),
        ({"value": "g" * 32, "kind": "hash"},
         "A hash here is an MD5, SHA-1 or SHA-256 digest: 32, 40 or 64 hex characters."),
        ({"value": "  ", "kind": "asn"}, "Type something to search for."),
    ],
)
async def test_bad_asn_and_hash_input_is_a_422(body, message):
    async with client() as c:
        r = await c.post("/investigate", json=body)
    assert r.status_code == 422 and r.json() == {"detail": message}


async def test_expand_takes_the_new_types():
    async with client() as c:
        r = await c.post("/expand", json={"entity": {"type": "asn", "value": "as64500"}, "depth": 1})
        assert r.status_code == 200 and frames(r.text)[0]["seed"]["value"] == "AS64500"
        r = await c.post("/expand", json={"entity": {"type": "asn", "value": "nope"}, "depth": 1})
        assert r.status_code == 422
        for t, v in [("certificate", "3a1f"), ("repo", "https://example.org/daniel-hart/notes"), ("pgp_key", "ABCD1234")]:
            r = await c.post("/expand", json={"entity": {"type": t, "value": v}, "depth": 1})
            assert r.status_code == 200 and frames(r.text)[0]["seed"]["type"] == t


@pytest.mark.parametrize(
    "value, expected",
    [
        ("D41D8CD98F00B204E9800998ECF8427E", "d41d8cd98f00b204e9800998ecf8427e"),
        ("-1234567890", "-1234567890"),  # a favicon's mmh3
        ("8F373714ACFCF4D0", "8f373714acfcf4d0"),  # a photo's perceptual hash
    ],
)
async def test_any_hash_on_the_board_can_be_expanded(value, expected):
    seen = []

    async def lookup(entity: Entity, ctx: Ctx) -> Result:
        seen.append(entity.value)
        return Result()

    hashes = [Transform("hashlookup", "Hash lookup", frozenset({"hash"}), "file hashes", True, lookup, when=is_digest)]
    async with client(transforms=hashes) as c:
        r = await c.post("/expand", json={"entity": {"id": f"hash:{expected}", "type": "hash", "value": value}, "depth": 1})
        assert r.status_code == 200, r.text
        events = frames(r.text)
        assert events[0]["seed"]["value"] == expected and events[-1]["event"] == "done"
        # only a file digest goes to a source that looks hashes up
        assert seen == ([expected] if len(expected) == 32 else [])
        r = await c.post("/expand", json={"entity": {"type": "hash", "value": "  "}, "depth": 1})
        assert r.status_code == 422 and r.json() == {"detail": "The entity has no value."}


# ---------------------------------------------------------------- 2.1: keyed and active sources
class Calls:
    def __init__(self):
        self.keys: list[str | None] = []

    async def keyed(self, entity: Entity, ctx: Ctx) -> Result:
        self.keys.append(ctx.key)
        out = Result()
        out.link(entity, Entity(type="asn", value="AS64500", confidence="confirmed", method="test API"), "announced by")
        return out


def keyed_fakes(calls: Calls) -> list[Transform]:
    return [
        *FAKES,
        Transform("shodanish", "Shodanish", frozenset({"email"}), "needs a key", True, calls.keyed, needs_key="shodan"),
        Transform("hunterish", "Hunterish", frozenset({"domain"}), "needs a key", True, fake_user, needs_key="hunter"),
        Transform("brute", "Brute", frozenset({"domain"}), "touches the target", True, fake_user, active=True),
    ]


@pytest.fixture
def ring():
    backend = MemoryKeyring()
    credentials.use_backend(backend, "the test store")
    yield backend
    credentials.reset_backend()


async def test_keys_api_sets_and_clears_without_ever_returning_a_value(ring):
    calls = Calls()
    async with client(transforms=keyed_fakes(calls)) as c:
        r = await c.get("/keys")
        assert r.status_code == 200
        body = r.json()
        assert body["store"] == {"available": True, "name": "the test store", "message": None}
        assert [(k["name"], k["set"]) for k in body["keys"]] == [("shodan", False), ("hunter", False)]
        assert body["keys"][0]["sources"] == [{"id": "shodanish", "name": "Shodanish"}]
        assert body["keys"][0]["service"] == "Shodan" and body["keys"][0]["adds"] and body["keys"][0]["where"]

        r = await c.put("/keys/shodan", json={"value": f" {SECRET} "})
        assert r.status_code == 200 and r.json() == {"name": "shodan", "set": True}
        assert ring.items[("Vantage/shodan", "api-key")] == SECRET
        r = await c.get("/keys")
        assert [(k["name"], k["set"]) for k in r.json()["keys"]] == [("shodan", True), ("hunter", False)]
        assert SECRET not in r.text

        r = await c.put("/keys/shodan", json={"value": "has a space"})
        assert r.status_code == 422 and "without spaces" in r.json()["detail"]
        assert ring.items[("Vantage/shodan", "api-key")] == SECRET  # a bad value changes nothing
        r = await c.put("/keys/shodan", json={"value": 5})
        assert r.status_code == 422 and SECRET not in r.text
        r = await c.put("/keys/shodan", json={})
        assert r.status_code == 422
        r = await c.put("/keys/nope", json={"value": SECRET})
        assert r.status_code == 404 and r.json() == {"detail": "Unknown API key: nope"}
        # in the catalogue, but no source here uses it: nothing would ever read it
        r = await c.put("/keys/whoisxml", json={"value": SECRET})
        assert r.status_code == 404

        r = await c.delete("/keys/shodan")
        assert r.status_code == 200 and r.json() == {"name": "shodan", "set": False}
        assert ring.items == {}
        r = await c.delete("/keys/shodan")
        assert r.status_code == 200 and r.json()["set"] is False


async def test_keys_api_needs_the_token_and_scopes_delete(ring):
    async with client(transforms=keyed_fakes(Calls()), headers={}) as c:
        assert (await c.get("/keys")).status_code == 401
        assert (await c.put("/keys/shodan", json={"value": SECRET})).status_code == 401
        assert (await c.delete("/keys/shodan")).status_code == 401
        pre = {"Origin": "tauri://localhost", "Access-Control-Request-Method": "DELETE"}
        r = await c.options("/keys/shodan", headers=pre)
        assert r.status_code == 200 and "DELETE" in r.headers["access-control-allow-methods"]
        for path in ("/settings", "/keys/", "/keys", "/keys/shodan/more"):
            r = await c.options(path, headers=pre)
            assert r.status_code == 400, path
    assert ring.items == {}


async def test_keys_api_refuses_to_store_without_a_secure_store():
    credentials.use_backend(None)
    try:
        async with client(transforms=keyed_fakes(Calls())) as c:
            body = (await c.get("/keys")).json()
            assert body["store"]["available"] is False and "no secure key store" in body["store"]["message"]
            assert all(k["set"] is False for k in body["keys"])
            r = await c.put("/keys/shodan", json={"value": SECRET})
            assert r.status_code == 503 and "will not save API keys" in r.json()["detail"]
            assert (await c.delete("/keys/shodan")).status_code == 503
    finally:
        credentials.reset_backend()


async def test_keyed_source_is_skipped_until_its_key_is_set(ring):
    calls = Calls()
    async with client(transforms=keyed_fakes(calls)) as c:
        r = await c.post("/investigate", json={"value": "daniel@example.com"})
        events = frames(r.text)
        states = [e for e in events if e["event"] == "source" and e["source_id"] == "shodanish"]
        assert states[-1]["state"] == "skipped" and states[-1]["error"] == NEEDS_KEY
        assert calls.keys == []  # it never ran

        await c.put("/keys/shodan", json={"value": SECRET})
        r = await c.post("/investigate", json={"value": "daniel@example.com"})
    events = frames(r.text)
    states = [e for e in events if e["event"] == "source" and e["source_id"] == "shodanish"]
    assert states[-1]["state"] == "done" and calls.keys == [SECRET]
    batch = next(e for e in events if e["event"] == "batch" and e["source_id"] == "shodanish")
    assert batch["entities"][0]["type"] == "asn" and SECRET not in r.text


async def test_active_sources_start_off_and_stay_on_once_turned_on(tmp_path):
    transforms = keyed_fakes(Calls())
    async with client(tmp_path, transforms) as c:
        sources = {s["id"]: s for s in (await c.get("/sources")).json()["sources"]}
        assert sources["brute"]["active"] is True and sources["brute"]["enabled"] is False
        assert sources["shodanish"]["needs_key"] == "shodan" and sources["shodanish"]["enabled"] is True
        assert (await c.get("/settings")).json()["disabled_sources"] == ["brute"]
        r = await c.post("/investigate", json={"value": "example.com"})
        brute = [e for e in frames(r.text) if e["event"] == "source" and e["source_id"] == "brute"]
        assert brute == [{**brute[0], "state": "skipped", "error": "Turned off in settings"}]
        r = await c.put("/settings", json={"disabled_sources": []})
        assert r.json()["disabled_sources"] == []
    # the next launch keeps it on
    async with client(tmp_path, transforms) as c:
        assert (await c.get("/settings")).json()["disabled_sources"] == []
    # an active source that arrives later starts off, even with settings already saved
    later = [*transforms, Transform("probe", "Probe", frozenset({"ip"}), "touches the target", True, fake_user, active=True)]
    async with client(tmp_path, later) as c:
        settings = (await c.get("/settings")).json()
        assert settings["disabled_sources"] == ["probe"] and "active_seen" not in settings
        sources = {s["id"]: s for s in (await c.get("/sources")).json()["sources"]}
        assert sources["brute"]["enabled"] is True and sources["probe"]["enabled"] is False
    # what was already applied is kept next to the settings, outside the settings the UI sees
    assert json.loads((tmp_path / "settings.json").read_text())["active_seen"] == ["brute"]


class Domains:
    """A root source that finds n domains, and two keyed sources that take domains and emails."""

    def __init__(self, n: int = 21):
        self.n = n
        self.ran: list[tuple[str, str]] = []

    async def spread(self, entity: Entity, ctx: Ctx) -> Result:
        out = Result()
        for i in range(self.n):
            out.link(entity, Entity(type="domain", value=f"host{i}.example.com", confidence="confirmed"), "mentions")
        return out

    def keyed(self, name: str):
        async def run(entity: Entity, ctx: Ctx) -> Result:
            self.ran.append((name, entity.value))
            return Result()

        return run

    def transforms(self) -> list[Transform]:
        return [
            Transform("spread", "Spread", frozenset({"email"}), "finds domains", True, self.spread),
            Transform("k_dom", "Keyed domains", frozenset({"domain"}), "needs a key", True, self.keyed("dom"), needs_key="hunter"),
            Transform("k_mail", "Keyed mail", frozenset({"email", "domain"}), "needs a key", True, self.keyed("mail"), needs_key="shodan"),
        ]


def keyed_events(events: list[dict]) -> list[dict]:
    return [e for e in events if e["event"] == "source" and e["source_id"].startswith("k_")]


async def test_a_keyed_source_without_a_key_is_reported_once_and_never_scheduled(ring):
    d = Domains()
    async with client(transforms=d.transforms()) as c:
        r = await c.post("/investigate", json={"value": "daniel@example.com", "depth": 2})
    events = frames(r.text)
    assert events[-1]["event"] == "done" and events[-1]["entities"] == 21
    # one line for the searched entity, from the source that takes it; nothing per domain
    assert keyed_events(events) == [
        {"event": "source", "source_id": "k_mail", "name": "Keyed mail", "entity_id": "email:daniel@example.com",
         "depth": 0, "state": "skipped", "error": NEEDS_KEY},
    ]
    assert [p["source_id"] for p in events[0]["plan"]] == ["spread", "k_mail"]
    # the store was asked once per key, and never again during the run
    assert ring.reads == 2 and d.ran == []
    async with client(transforms=d.transforms()) as c:
        await c.post("/investigate", json={"value": "daniel@example.com", "depth": 2})
    assert ring.reads == 2  # what is known is reused by the next run


async def test_a_keyed_source_with_a_key_reads_it_once_per_run(ring):
    d = Domains()
    async with client(transforms=d.transforms()) as c:
        await c.put("/keys/hunter", json={"value": SECRET})
        await c.put("/keys/shodan", json={"value": SECRET})
        ring.calls.clear()
        r = await c.post("/investigate", json={"value": "daniel@example.com", "depth": 2})
    events = frames(r.text)
    assert events[-1]["event"] == "done"
    dom = [v for name, v in d.ran if name == "dom"]
    assert len(dom) == 20  # every domain the first hop may expand
    assert ring.reads == 2  # one read per key for the whole run, none to plan it
    assert all(e.get("error") != NEEDS_KEY for e in keyed_events(events))


async def test_keyed_sources_are_planned_out_when_the_store_is_locked(ring):
    ring.fail = KeyringLocked("locked")
    d = Domains()
    async with client(transforms=d.transforms()) as c:
        r = await c.post("/investigate", json={"value": "daniel@example.com", "depth": 2})
    skipped = keyed_events(frames(r.text))
    assert [(e["source_id"], e["error"]) for e in skipped] == [("k_mail", "The test store is locked. Unlock it and try again.")]
    assert ring.reads == 1 and d.ran == []


async def test_a_source_turned_off_keeps_its_own_message_and_its_key_is_not_read(ring, tmp_path):
    d = Domains()
    async with client(tmp_path, transforms=d.transforms()) as c:
        await c.put("/settings", json={"disabled_sources": ["k_mail"]})
        r = await c.post("/investigate", json={"value": "daniel@example.com", "depth": 2})
        events = frames(r.text)
        assert [(e["source_id"], e["error"]) for e in keyed_events(events)] == [("k_mail", "Turned off in settings")]
        assert ring.reads == 1  # hunter only, to plan the run
        # asking for keyed sources by name: the missing key is still reported once, for the entity asked about
        r = await c.post("/expand", json={"entity": {"type": "domain", "value": "example.com"}, "sources": ["k_dom"]})
    events = frames(r.text)
    assert events[0]["plan"] == [{"source_id": "k_dom", "name": "Keyed domains", "entity_id": "domain:example.com", "depth": 0}]
    assert [(e["source_id"], e["state"], e["error"]) for e in keyed_events(events)] == [("k_dom", "skipped", NEEDS_KEY)]
    assert events[-1]["event"] == "done"


async def test_a_locked_store_on_save_is_a_423_and_the_keys_page_says_why(ring):
    async with client(transforms=keyed_fakes(Calls())) as c:
        ring.fail = KeyringLocked("locked")
        r = await c.put("/keys/shodan", json={"value": SECRET})
        assert r.status_code == 423 and r.json() == {"detail": "The test store is locked. Unlock it and try again."}
        ring.calls.clear()
        body = (await c.get("/keys")).json()
    assert [k["set"] for k in body["keys"]] == [None, None]
    assert body["store"]["available"] is True and body["store"]["message"] == "The test store is locked. Unlock it and try again."
    assert ring.reads == 1


async def test_a_short_key_is_refused(ring):
    async with client(transforms=keyed_fakes(Calls())) as c:
        r = await c.put("/keys/shodan", json={"value": "a"})
    assert r.status_code == 422 and "8 characters at least" in r.json()["detail"] and ring.items == {}


def test_chain_sources_say_which_chains_they_answer_for():
    """The UI uses this to offer a chain's sources only for that chain's addresses."""
    import engine.transforms  # noqa: F401  (registers every source)
    from engine.registry import REGISTRY

    chains = {t.id: t.info(True)["chains"] for t in REGISTRY.values()}
    assert chains["bitcoin_txs"] == ["bitcoin"]
    assert chains["tron"] == ["tron"]
    assert chains["crypto"] == ["bitcoin", "ethereum"]
    assert all(c is None for k, c in chains.items() if not REGISTRY[k].accepts & {"crypto"})
