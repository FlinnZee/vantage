"""Data updates (engine/data_updates.py): the IP databases and the WhatsMyName list, fetched
through the engine's own client into the app data folder, the newer copy put in use.

Downloads are answered by httpx.MockTransport with files made by the MMDB writer in
test_geo_offline_mmdb.py; the WhatsMyName hooks are stand-ins except in one test of the real ones.
"""
from __future__ import annotations

import asyncio
import gzip
import json
import os
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from test_geo_offline_mmdb import DECEMBER, NOVEMBER, asn_db, country_db, needs_maxminddb

from engine import data_updates, geo_offline
from engine.data_updates import DataUpdates, Hooks, UpdatesUnavailable
from engine.geo_offline import GeoDatabases
from engine.settings import Settings

OCTOBER = 1790812800
DEC_18 = 1797552000.0  # 2026-12-18 00:00 UTC
DEC_2 = 1796169600.0  # 2026-12-02 00:00 UTC
UA = "VantageTest/1.0"
COUNTRY_URL = "download.db-ip.com/free/dbip-country-lite-{}.mmdb.gz"
ASN_URL = "download.db-ip.com/free/dbip-asn-lite-{}.mmdb.gz"
WMN = "raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json"


def wmn_list(n: int = 120, tag: str = "a") -> bytes:
    sites = [{"name": f"Example {tag}{i}", "uri_check": f"https://example.org/{tag}{i}/{{account}}"} for i in range(n)]
    return json.dumps({"license": ["CC BY-SA 4.0"], "authors": ["example"], "sites": sites}).encode()


class FakeHooks(Hooks):
    def __init__(self) -> None:
        self.used: list[Path] = []
        self.usable = 120
        super().__init__(wmn_check=self.check, wmn_use=self.use, wmn_count=lambda: 42)

    def check(self, path: Path) -> int:
        assert path.is_file()
        return self.usable

    def use(self, path: Path) -> int:
        self.used.append(path)
        return self.usable


class Server:
    """A MockTransport handler: {"host/path": bytes | int | callable}, recording every request."""

    def __init__(self, table: dict) -> None:
        self.table = table
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        hit = self.table.get(f"{request.url.host}{request.url.path}")
        if hit is None:
            return httpx.Response(404, text="not found")
        if callable(hit):
            return hit(request)
        if isinstance(hit, int):
            return httpx.Response(hit, text="no")
        return httpx.Response(200, content=hit, headers={"content-type": "application/octet-stream"})

    @property
    def paths(self) -> list[str]:
        return [f"{r.url.host}{r.url.path}" for r in self.requests]


@pytest.fixture
def setup(tmp_path):
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    (bundled / data_updates.WMN_FILE).write_bytes(wmn_list(tag="bundled"))
    (bundled / data_updates.TECH_FILE).write_text("{}")
    os.utime(bundled / data_updates.WMN_FILE, (DEC_2, DEC_2))
    made: dict = {}

    def build(table: dict | None = None, *, now: float = DEC_18, data: Path | None | str = "app"):
        server = Server(table or {})
        geo = GeoDatabases([bundled])
        hooks = FakeHooks()
        svc = DataUpdates(
            lambda: Settings(user_agent=UA, timeout=5.0),
            tmp_path / "appdata" if data == "app" else data,
            bundled_dir=bundled,
            transport=httpx.MockTransport(server),
            geo=geo,
            hooks=hooks,
            now=lambda: now,
        )
        made.update(server=server, geo=geo, hooks=hooks)
        return svc, server, geo, hooks

    build.bundled = bundled
    build.lists = tmp_path / "appdata" / "lists"
    return build


def by_id(answer: dict) -> dict[str, dict]:
    return {item["id"]: item for item in answer["lists"]}


def results(answer: dict) -> dict[str, dict]:
    return {r["id"]: r for r in answer["results"]}


# ---------------------------------------------------------------- IP databases
@needs_maxminddb
async def test_ip_databases_update_to_this_months_edition(setup, tmp_path):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, NOVEMBER, code="NL", name="Netherlands")
    asn_db(setup.bundled / geo_offline.ASN_FILE, NOVEMBER, holder="Bundled Net")
    fresh_country = gzip.compress(country_db(tmp_path / "c.mmdb", DECEMBER, code="BE", name="Belgium").read_bytes())
    fresh_asn = gzip.compress(asn_db(tmp_path / "a.mmdb", DECEMBER, holder="Updated Net").read_bytes())
    svc, server, geo, _ = setup({COUNTRY_URL.format("2026-12"): fresh_country, ASN_URL.format("2026-12"): fresh_asn, WMN: 304})
    assert geo.lookup("203.0.113.7").country_code == "NL"

    answer = await svc.update(["ip_country", "ip_asn"])
    assert results(answer) == {
        "ip_country": {"id": "ip_country", "outcome": "updated", "message": "Updated to the December 2026 edition."},
        "ip_asn": {"id": "ip_asn", "outcome": "updated", "message": "Updated to the December 2026 edition."},
    }
    assert server.paths == [COUNTRY_URL.format("2026-12"), ASN_URL.format("2026-12")]
    assert all(r.headers["user-agent"] == UA for r in server.requests)
    geo_now = geo.lookup("203.0.113.7")
    assert geo_now.country_code == "BE" and geo_now.holder == "Updated Net"
    assert (setup.lists / geo_offline.COUNTRY_FILE).read_bytes() == gzip.decompress(fresh_country)

    info = by_id(answer)["ip_country"]
    assert info["in_use"] == "updated" and info["version"] == "2026-12-01"
    assert info["bundled"] == "2026-11-01" and info["updated"] == "2026-12-01"
    assert info["error"] is None and info["checked"] == "2026-12-18T00:00:00Z"
    manifest = json.loads((setup.lists / data_updates.MANIFEST).read_text())
    assert manifest["ip_asn"]["stamp"] == DECEMBER and manifest["ip_asn"]["url"].endswith("dbip-asn-lite-2026-12.mmdb.gz")

    # a new engine on the same folders keeps using the newer copy
    again, server2, geo2, _ = setup()
    assert geo2.lookup("203.0.113.7").country_code == "BE"
    # and asking again this month asks nobody
    answer = await again.update(["ip_country"])
    assert results(answer)["ip_country"]["outcome"] == "current" and server2.requests == []


@needs_maxminddb
async def test_a_newer_bundled_copy_wins_over_an_older_update(setup, tmp_path):
    setup.lists.mkdir(parents=True)
    country_db(setup.lists / geo_offline.COUNTRY_FILE, NOVEMBER, code="BE", name="Belgium")
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, DECEMBER, code="NL", name="Netherlands")
    svc, server, geo, _ = setup()
    assert geo.lookup("203.0.113.7").country_code == "NL"
    info = by_id(svc.overview())["ip_country"]
    assert info["in_use"] == "bundled" and info["updated"] == "2026-11-01" and info["bundled"] == "2026-12-01"


@needs_maxminddb
async def test_last_months_edition_when_this_months_is_not_out_yet(setup, tmp_path):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, OCTOBER)
    november = country_db(tmp_path / "c.mmdb", NOVEMBER, code="BE", name="Belgium").read_bytes()
    svc, server, geo, _ = setup({COUNTRY_URL.format("2026-11"): gzip.compress(november)}, now=DEC_2)
    answer = await svc.update(["ip_country"])
    assert results(answer)["ip_country"]["outcome"] == "updated"
    assert server.paths == [COUNTRY_URL.format("2026-12"), COUNTRY_URL.format("2026-11")]
    # with November in use, only December is worth asking for
    answer = await svc.update(["ip_country"])
    assert results(answer)["ip_country"]["message"] == "Already the newest edition (November 2026)."
    assert server.paths[2:] == [COUNTRY_URL.format("2026-12")]


@needs_maxminddb
async def test_nothing_published_and_nothing_bundled(setup):
    svc, server, _, _ = setup()
    answer = await svc.update(["ip_asn"])
    assert results(answer)["ip_asn"] == {
        "id": "ip_asn",
        "outcome": "failed",
        "message": "DB-IP has no edition to download right now. Try again in a few days.",
    }
    assert by_id(answer)["ip_asn"]["error"].startswith("DB-IP has no edition")


@needs_maxminddb
async def test_bad_downloads_change_nothing(setup, tmp_path, monkeypatch):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, NOVEMBER)
    asn = asn_db(tmp_path / "a.mmdb", DECEMBER).read_bytes()
    big = country_db(tmp_path / "big.mmdb", DECEMBER).read_bytes()
    cases = [
        (429, "limited", "DB-IP is limiting downloads from this address. Try again later."),
        (500, "failed", "DB-IP answered HTTP 500."),
        (b"<html>maintenance</html>", "failed", "The download is not a valid database"),
        (b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03" + b"\xff" * 20, "failed", "The download is not a valid gzip file."),
        (gzip.compress(asn), "failed", "This is a DBIP-ASN-Lite (compat=GeoLite2-ASN) database, not an IP country database."),
        (gzip.compress(big)[:-20], "failed", "The download was cut off."),
    ]
    for body, outcome, message in cases:
        svc, _, geo, _ = setup({COUNTRY_URL.format("2026-12"): body})
        got = results(await svc.update(["ip_country"]))["ip_country"]
        assert got["outcome"] == outcome and got["message"].startswith(message), body
        assert geo.lookup("203.0.113.7").country_code == "NL"
        assert not (setup.lists / geo_offline.COUNTRY_FILE).exists()

    monkeypatch.setattr(data_updates, "MAX_MMDB", 100)
    svc, _, _, _ = setup({COUNTRY_URL.format("2026-12"): gzip.compress(big)})
    got = results(await svc.update(["ip_country"]))["ip_country"]
    assert got["message"] == "The download unpacks to more than Vantage accepts."

    monkeypatch.setattr(data_updates, "MAX_GZIP", 50)
    svc, _, _, _ = setup({COUNTRY_URL.format("2026-12"): gzip.compress(big)})
    got = results(await svc.update(["ip_country"]))["ip_country"]
    assert got["message"] == "The download was larger than Vantage accepts."


@needs_maxminddb
async def test_an_older_edition_than_the_one_in_use_is_not_saved(setup, tmp_path):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, DECEMBER)
    svc, server, _, _ = setup({COUNTRY_URL.format("2027-01"): gzip.compress(country_db(tmp_path / "c.mmdb", NOVEMBER).read_bytes())}, now=DEC_18 + 31 * 86400)
    got = results(await svc.update(["ip_country"]))["ip_country"]
    assert got["outcome"] == "current" and not (setup.lists / geo_offline.COUNTRY_FILE).exists()


async def test_network_failures_are_reported_per_list(setup):
    def refuse(request):
        raise httpx.ConnectError("refused")

    svc, _, _, _ = setup({COUNTRY_URL.format("2026-12"): refuse, WMN: refuse})
    answer = await svc.update(["ip_country", "whatsmyname"])
    for item in answer["results"]:
        assert item["outcome"] == "failed" and item["message"].startswith("Could not download it: could not connect to")


# ---------------------------------------------------------------- WhatsMyName
async def test_whatsmyname_update_and_then_not_again(setup):
    fresh = wmn_list(tag="fresh")
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.headers.get("if-none-match") == '"v2"':
            return httpx.Response(304)
        return httpx.Response(200, content=fresh, headers={"content-type": "text/plain; charset=utf-8", "etag": '"v2"'})

    svc, _, _, hooks = setup({WMN: answer})
    got = await svc.update(["whatsmyname"])
    assert results(got)["whatsmyname"] == {"id": "whatsmyname", "outcome": "updated", "message": "Updated: 120 sites to check."}
    target = setup.lists / data_updates.WMN_FILE
    assert target.read_bytes() == fresh and hooks.used == [target]
    assert not list(setup.lists.glob(".*new*")) and not list(setup.lists.glob("*.part"))
    info = by_id(got)["whatsmyname"]
    assert info["in_use"] == "updated" and info["updated"] == "2026-12-18" and info["bundled"] == "2026-12-02"
    assert info["version"] == "2026-12-18" and info["detail"] == "42 sites in use."

    got = await svc.update(["whatsmyname"])
    assert results(got)["whatsmyname"]["outcome"] == "current"
    assert seen[1].headers["if-none-match"] == '"v2"' and hooks.used == [target]


async def test_whatsmyname_same_as_bundled_is_current(setup):
    svc, _, _, hooks = setup({WMN: (setup.bundled / data_updates.WMN_FILE).read_bytes()})
    got = await svc.update(["whatsmyname"])
    assert results(got)["whatsmyname"]["outcome"] == "current"
    assert not (setup.lists / data_updates.WMN_FILE).exists() and hooks.used == []


async def test_whatsmyname_broken_downloads_keep_the_current_list(setup):
    for body, message in (
        (wmn_list(n=20), "The downloaded list looks incomplete"),
        (b"{not json", "The list could not be read"),
        (b"[1, 2, 3]", "The downloaded list looks incomplete"),
    ):
        svc, _, _, hooks = setup({WMN: body})
        got = results(await svc.update(["whatsmyname"]))["whatsmyname"]
        assert got["outcome"] == "failed" and got["message"].startswith(message)
        assert hooks.used == [] and not (setup.lists / data_updates.WMN_FILE).exists()

    svc, _, _, hooks = setup({WMN: wmn_list(tag="unusable")})
    hooks.usable = 0
    got = results(await svc.update(["whatsmyname"]))["whatsmyname"]
    assert got["message"].startswith("The downloaded list has no site Vantage can check")
    assert hooks.used == [] and list(setup.lists.iterdir()) == [setup.lists / data_updates.MANIFEST]

    svc, _, _, _ = setup({WMN: 403})
    got = results(await svc.update(["whatsmyname"]))["whatsmyname"]
    assert got == {"id": "whatsmyname", "outcome": "limited", "message": "GitHub is limiting downloads from this address. Try again later."}


async def test_saved_whatsmyname_is_used_at_start_only_while_newer_than_the_bundled_one(setup):
    svc, _, _, _ = setup({WMN: wmn_list(tag="fresh")})
    await svc.update(["whatsmyname"])

    again, _, _, hooks = setup()
    again.apply_saved()
    assert hooks.used == [setup.lists / data_updates.WMN_FILE]
    assert by_id(again.overview())["whatsmyname"]["in_use"] == "updated"

    # a later release ships a list made after the download: the bundled one is used again
    os.utime(setup.bundled / data_updates.WMN_FILE, (DEC_18 + 86400, DEC_18 + 86400))
    later, _, _, hooks = setup()
    later.apply_saved()
    assert hooks.used == [] and by_id(later.overview())["whatsmyname"]["in_use"] == "bundled"


def test_real_whatsmyname_hooks_read_the_bundled_list():
    bundled = data_updates.BUNDLED_DIR / data_updates.WMN_FILE
    assert data_updates._wmn_check(bundled) > 100
    assert (data_updates._wmn_count() or 0) > 100


def test_unreadable_manifest_starts_afresh(setup):
    setup.lists.mkdir(parents=True)
    (setup.lists / data_updates.MANIFEST).write_text("{broken")
    svc, _, _, _ = setup()
    assert all(item["checked"] is None for item in svc.overview()["lists"])
    (setup.lists / data_updates.MANIFEST).write_text(json.dumps({"whatsmyname": {"checked": "x"}, "elsewhere": {"a": 1}, "ip_asn": "no"}))
    svc, _, _, _ = setup()
    assert by_id(svc.overview())["whatsmyname"]["checked"] == "x"


# ---------------------------------------------------------------- overview and HTTP
def test_overview_lists_everything_and_explains_the_fixed_list(setup):
    svc, _, _, _ = setup()
    answer = svc.overview()
    assert answer["available"] is True and answer["updating"] is False and answer["message"] is None
    lists = by_id(answer)
    assert list(lists) == ["ip_country", "ip_asn", "whatsmyname", "technologies"]
    assert lists["ip_country"]["in_use"] == "missing" and lists["ip_country"]["updatable"] is True
    assert lists["ip_country"]["credit"] == "IP Geolocation by DB-IP (db-ip.com), CC BY 4.0." and lists["ip_country"]["licence"] == "CC BY 4.0"
    tech = lists["technologies"]
    assert tech["updatable"] is False and "MIT" in tech["note"] and tech["in_use"] == "bundled"


async def test_without_a_data_folder_nothing_is_updated(setup):
    svc, server, _, _ = setup(data=None)
    answer = svc.overview()
    assert answer["available"] is False and "data folder" in answer["message"]
    assert all(item["updatable"] is False for item in answer["lists"])
    with pytest.raises(UpdatesUnavailable) as caught:
        await svc.update()
    assert caught.value.status == 503 and server.requests == []


def asgi(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765")


async def test_http_endpoints(setup):
    svc, server, _, hooks = setup({WMN: wmn_list(tag="fresh"), COUNTRY_URL.format("2026-12"): 404, COUNTRY_URL.format("2026-11"): 404})
    app = FastAPI()
    data_updates.install(app, lambda: Settings(), None, service=svc)
    async with app.router.lifespan_context(app), asgi(app) as client:
        r = await client.get("/data")
        assert r.status_code == 200 and [i["id"] for i in r.json()["lists"]][-1] == "technologies"
        r = await client.post("/data/update", json={"ids": ["whatsmyname"]})
        assert r.status_code == 200 and [x["id"] for x in r.json()["results"]] == ["whatsmyname"]
        assert (await client.post("/data/update", json={"ids": ["technologies"]})).json()["results"] == []
        r = await client.post("/data/update", json={"ids": ["nope"]})
        assert r.status_code == 422 and r.json() == {"detail": "Unknown list: nope"}
        assert (await client.post("/data/update", json={"ids": "whatsmyname"})).status_code == 422
        r = await client.post("/data/update")  # no body: every list that can be updated
        assert [x["id"] for x in r.json()["results"]] == ["ip_country", "ip_asn", "whatsmyname"]

        async with svc._lock:  # one already running
            r = await client.post("/data/update", json={})
            assert r.status_code == 409 and r.json() == {"detail": "An update is already running."}


async def test_http_without_data_folder(setup):
    svc, _, _, _ = setup(data=None)
    app = FastAPI()
    data_updates.install(app, lambda: Settings(), None, service=svc)
    async with asgi(app) as client:
        r = await client.post("/data/update")
        assert r.status_code == 503 and "data folder" in r.json()["detail"]


def test_helpers():
    assert data_updates.months_to_try(DEC_18) == ["2026-12", "2026-11"]
    assert data_updates.months_to_try(1798761600.0) == ["2027-01", "2026-12"]  # 2027-01-01
    assert data_updates.gunzip(gzip.compress(b"x" * 10), 10) == b"x" * 10
    with pytest.raises(data_updates.UpdateError):
        data_updates.gunzip(gzip.compress(b"x" * 11), 10)
    assert data_updates.iso(DEC_18) == "2026-12-18T00:00:00Z" and data_updates.day(None) is None


async def test_concurrent_requests_share_one_update(setup):
    gate = asyncio.Event()

    async def slow_one(spec, net):
        await gate.wait()
        return {"id": spec.id, "outcome": "current", "message": "ok"}

    svc, _, _, _ = setup()
    svc._update_one = slow_one
    first = asyncio.create_task(svc.update(["whatsmyname"]))
    await asyncio.sleep(0.01)
    assert svc.overview()["updating"] is True
    with pytest.raises(UpdatesUnavailable) as caught:
        await svc.update(["whatsmyname"])
    assert caught.value.status == 409
    gate.set()
    assert results(await first)["whatsmyname"]["message"] == "ok"
    assert svc.overview()["updating"] is False
