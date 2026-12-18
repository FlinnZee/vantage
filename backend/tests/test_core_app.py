"""The app as wired for 2.1: Tor and data updates, every crypto chain through search and expand,
and Solana over Net.post."""
from __future__ import annotations

import json

import httpx
import pytest
from conftest import ent
from test_crypto_formats import BTC, DOGE, LTC, LTC_SEGWIT, SOL, TRON

import engine.transforms  # noqa: F401  registers every source
from app import AppConfig, create_app
from engine import data_updates, tor
from engine.net import Limiter, Net
from engine.registry import Ctx, Result, Transform
from engine.settings import Settings
from engine.transforms import chain_solana
from engine.types import Entity

TOKEN = "t0ken"
AUTH = {"X-Vantage-Token": TOKEN}
BASE = "http://127.0.0.1:8765"


async def nothing(entity: Entity, ctx: Ctx) -> Result:
    return Result()


CRYPTO = [Transform("wallets", "Wallets", frozenset({"crypto"}), "fake wallet source", False, nothing)]


def client(tmp_path=None, transforms=CRYPTO) -> httpx.AsyncClient:
    app = create_app(AppConfig(token=TOKEN, port=8765, data_dir=tmp_path), transforms=transforms)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH)


def frames(text: str) -> list[dict]:
    return [json.loads(chunk[len("data: ") :]) for chunk in text.split("\n\n") if chunk]


# ---------------------------------------------------------------- Tor and data updates
async def test_tor_and_data_are_served(tmp_path):
    async with client(tmp_path) as c:
        t = await c.get("/tor")
        d = await c.get("/data")
        unauthorised = await c.get("/tor", headers={"X-Vantage-Token": "wrong"})
    assert t.status_code == 200 and {"available", "enabled", "state", "routing"} <= set(t.json())
    assert d.status_code == 200 and {l["id"] for l in d.json()["lists"]} >= {"ip_country", "ip_asn", "whatsmyname"}
    assert unauthorised.status_code == 401


async def test_tor_and_data_start_and_stop_with_the_app(tmp_path, monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(tor.TorService, "resume", lambda self: calls.append("tor resumed"))
    monkeypatch.setattr(tor.TorService, "shutdown", lambda self: calls.append("tor stopped"))
    monkeypatch.setattr(data_updates.DataUpdates, "apply_saved", lambda self: calls.append("saved lists applied"))
    app = create_app(AppConfig(token=TOKEN, data_dir=tmp_path), transforms=CRYPTO)
    async with app.router.lifespan_context(app):
        calls.append("serving")
    assert calls == ["tor resumed", "saved lists applied", "serving", "tor stopped"]


# ---------------------------------------------------------------- every chain
@pytest.mark.parametrize("address", [BTC, LTC, LTC_SEGWIT, DOGE, TRON, SOL])
async def test_every_chain_can_be_searched_and_expanded(address):
    async with client() as c:
        auto = await c.post("/investigate", json={"value": address})
        typed = await c.post("/investigate", json={"value": address, "kind": "crypto"})
        expanded = await c.post("/expand", json={"entity": {"type": "crypto", "value": address}})
    for r in (auto, typed, expanded):
        assert r.status_code == 200, r.text
        start = frames(r.text)[0]
        assert start["seed"]["type"] == "crypto" and start["seed"]["value"] == address
        assert [p["source_id"] for p in start["plan"]] == ["wallets"]


@pytest.mark.parametrize(
    "value",
    ["MyVeryLongUsernameWithoutZeros", "MarketingTeamSupportCenterNews", "DarkKnightReturnsAgainAndAgainXYZ1", "AmazingSpiderManFanAccountNumber12"],
)
async def test_long_handles_stay_usernames(value):
    async with client(transforms=[*CRYPTO, Transform("people", "People", frozenset({"username"}), "fake", False, nothing)]) as c:
        r = await c.post("/investigate", json={"value": value})
    assert frames(r.text)[0]["seed"]["type"] == "username"


async def test_a_mistyped_address_picked_by_hand_says_why():
    typo = LTC[:-1] + ("2" if LTC[-1] != "2" else "3")
    async with client() as c:
        r = await c.post("/investigate", json={"value": typo, "kind": "crypto"})
        e = await c.post("/expand", json={"entity": {"type": "crypto", "value": typo}})
        other = await c.post("/investigate", json={"value": "daniel-hart", "kind": "crypto"})
    assert r.status_code == 422 and e.status_code == 422
    assert r.json()["detail"] == "This is not a valid Litecoin address: its checksum does not match. Check it for a typo."
    assert other.json()["detail"].startswith("That is not an address Vantage can look up.")


# ---------------------------------------------------------------- Solana over Net.post
def test_solana_is_offered():
    from engine.registry import REGISTRY

    assert "solana" in REGISTRY
    assert REGISTRY["solana"].applies_to(ent("crypto", SOL))
    assert not REGISTRY["solana"].applies_to(ent("crypto", BTC))


async def test_solana_is_in_sources():
    app = create_app(AppConfig(token=TOKEN))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH) as c:
        ids = [s["id"] for s in (await c.get("/sources")).json()["sources"]]
    assert "solana" in ids


async def test_solana_runs_through_the_real_net(monkeypatch):
    class NoWait:
        async def wait(self) -> None:
            return None

    monkeypatch.setattr(chain_solana, "pacer", lambda name, interval: NoWait())
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST" and request.url.host == httpx.URL(chain_solana.SOLANA_RPC).host
        assert request.headers["content-type"] == "application/json"
        call = json.loads(request.content)
        seen.append(call)
        result = {"getBalance": {"context": {"slot": 1}, "value": 1_500_000_000}, "getSignaturesForAddress": []}[call["method"]]
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": call["id"], "result": result})

    settings = Settings(timeout=5.0)
    async with Net(settings, Limiter(4), transport=httpx.MockTransport(handler)) as net:
        result = await chain_solana.solana(ent("crypto", SOL), Ctx(net=net, dns=None, settings=settings))  # type: ignore[arg-type]
    assert [c["method"] for c in seen] == ["getBalance", "getSignaturesForAddress"]
    (note,) = [e for e in result.entities if e.value == SOL]
    assert note.props["balance"] == "1.5 SOL"
