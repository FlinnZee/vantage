"""Offline IP database and data updates: files dated in the future, exact database types, empty
update requests, the WhatsMyName description after an update, and replacing a file on Windows.

Databases are written with the MMDB writer in test_geo_offline_mmdb.py (documentation addresses
only); downloads are answered by httpx.MockTransport.
"""
from __future__ import annotations

import gzip
import os
import time

import httpx
import pytest
from fastapi import FastAPI
from test_geo_offline_mmdb import DECEMBER, NOVEMBER, country_db, country_record, needs_maxminddb, write_mmdb
from test_geo_offline_updates import COUNTRY_URL, DEC_18, by_id, results, setup  # noqa: F401  (setup is a fixture)

from engine import data_updates, geo_offline
from engine.data_updates import DataUpdates
from engine.geo_offline import DatabaseError, GeoDatabases
from engine.registry import REGISTRY
from engine.settings import Settings


def future_country(path, epoch):
    return write_mmdb(path, {"203.0.113.0/24": country_record("BE", "Belgium", "EU", "Europe")}, database_type="DBIP-Country-Lite", build_epoch=epoch)


# ---------------------------------------------------------------- build dates in the future
@needs_maxminddb
@pytest.mark.parametrize("epoch", [2**62, int(DEC_18) + 2 * 365 * 86400])
async def test_a_download_dated_in_the_future_is_refused_and_not_saved(setup, tmp_path, epoch):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, NOVEMBER, code="NL", name="Netherlands")
    raw = gzip.compress(future_country(tmp_path / "f.mmdb", epoch).read_bytes())
    svc, _, geo, _ = setup({COUNTRY_URL.format("2026-12"): raw})
    answer = await svc.update(["ip_country"])
    (outcome,) = answer["results"]
    assert outcome["outcome"] == "failed" and "saved" not in outcome["message"]
    assert not (setup.lists / geo_offline.COUNTRY_FILE).exists()
    assert geo.lookup("203.0.113.7").country_code == "NL"
    assert by_id(svc.overview())["ip_country"]["in_use"] == "bundled"
    # a later update still finds a real new edition
    svc2, _, _, _ = setup({COUNTRY_URL.format("2026-12"): gzip.compress(country_db(tmp_path / "d.mmdb", DECEMBER, code="BE").read_bytes())})
    assert results(await svc2.update(["ip_country"]))["ip_country"]["outcome"] == "updated"


@needs_maxminddb
def test_a_readable_date_too_far_ahead_says_to_check_the_clock(tmp_path):
    ahead = future_country(tmp_path / "a.mmdb", int(DEC_18) + 30 * 86400).read_bytes()
    with pytest.raises(DatabaseError, match=r"built on 2027-01-17, which is later than today's date on this computer"):
        geo_offline.open_bytes("country", ahead, now=DEC_18)
    # published a day or two "early" by the computer's clock is fine
    soon = future_country(tmp_path / "s.mmdb", int(DEC_18) + 2 * 86400).read_bytes()
    assert geo_offline.open_bytes("country", soon, now=DEC_18).built_date == "2026-12-20"


@needs_maxminddb
def test_a_broken_file_saved_by_an_earlier_version_never_breaks_lookups(setup, tmp_path):
    country_db(setup.bundled / geo_offline.COUNTRY_FILE, NOVEMBER, code="NL", name="Netherlands")
    setup.lists.mkdir(parents=True)
    future_country(setup.lists / geo_offline.COUNTRY_FILE, 2**62)
    svc, _, geo, _ = setup()
    assert geo.lookup("203.0.113.7").country_code == "NL"
    item = by_id(svc.overview())["ip_country"]
    assert item["in_use"] == "bundled" and item["updated"] is None and item["version"] == "2026-11-01"
    assert geo.status()["country"]["built"] == "2026-11-01"


@needs_maxminddb
def test_the_shipped_database_still_answers_when_the_clock_is_behind(tmp_path, monkeypatch):
    shipped, lists = tmp_path / "data", tmp_path / "lists"
    shipped.mkdir()
    lists.mkdir()
    monkeypatch.setattr(geo_offline, "BUNDLED_DIR", shipped.resolve())
    ahead = int(time.time()) + 10 * 86400  # built after the date this computer shows
    future_country(shipped / geo_offline.COUNTRY_FILE, ahead)
    dbs = GeoDatabases([shipped, lists])
    assert dbs.lookup("203.0.113.7") is not None and dbs.status()["country"]["problem"] is None
    # a copy saved under lists/ is still held to the clock, so it cannot win "newest" for months
    future_country(lists / geo_offline.COUNTRY_FILE, ahead + 86400)
    dbs = GeoDatabases([shipped, lists])
    assert dbs.database("country").path == shipped / geo_offline.COUNTRY_FILE
    # a date that cannot be read is refused wherever the file is
    future_country(shipped / geo_offline.COUNTRY_FILE, 2**62)
    with pytest.raises(DatabaseError, match="does not say when it was built"):
        geo_offline.open_file("country", shipped / geo_offline.COUNTRY_FILE)


def test_date_helpers_never_raise():
    assert data_updates.day(2**62) is None and data_updates.edition(2**62) == "unknown" and data_updates.iso(float("inf")) == ""
    assert geo_offline.utc_date(-(2**62)) is None and geo_offline.utc_date(DECEMBER) == "2026-12-01"


# ---------------------------------------------------------------- database types
@needs_maxminddb
@pytest.mark.parametrize(
    ("kind", "database_type", "ok"),
    [
        ("country", "DBIP-Country-Lite", True),
        ("country", "GeoLite2-Country", True),
        ("country", "NotACountryDB", False),
        ("country", "DBIP-Country-Lite-Extra", False),
        ("asn", "DBIP-ASN-Lite (compat=GeoLite2-ASN)", True),
        ("asn", "GeoLite2-ASN", True),
        ("asn", "MyASNList", False),
        ("asn", "DBIP-Country-Lite", False),
    ],
)
def test_the_database_type_must_match_exactly(tmp_path, kind, database_type, ok):
    raw = write_mmdb(tmp_path / "t.mmdb", {"203.0.113.0/24": {"x": "y"}}, database_type=database_type, build_epoch=DECEMBER).read_bytes()
    if ok:
        assert geo_offline.open_bytes(kind, raw, now=DEC_18).database_type == database_type
    else:
        with pytest.raises(DatabaseError, match=f"This is a {database_type} database, not an IP {kind} database."):
            geo_offline.open_bytes(kind, raw, now=DEC_18)


# ---------------------------------------------------------------- the offline answer
def test_the_offline_answer_says_which_network_holds_the_as_number():
    from engine.types import Entity

    root = Entity(type="ip", value="203.0.113.7")
    geo = geo_offline.OfflineGeo("NL", "Netherlands", "Europe", 52.1, 5.3, "AS64500", "Example Net B.V.", "2026-12-01")
    result = geo_offline.offline_result(root, geo)
    asn = next(e for e in result.entities if e.type == "asn")
    org = next(e for e in result.entities if e.type == "org")
    assert (asn.id, org.id, "held by") in {(e.source, e.target, e.label) for e in result.edges}
    # without a holder there is nothing to point at
    bare = geo_offline.offline_result(root, geo_offline.OfflineGeo(None, None, None, None, None, "AS64500", None, "2026-12-01"))
    assert {e.label for e in bare.edges} == {"announced by"}


# ---------------------------------------------------------------- update requests
async def test_an_empty_list_of_ids_updates_nothing(setup):
    svc, server, _, _ = setup()
    app = FastAPI()
    data_updates.install(app, lambda: Settings(), None, service=svc)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765") as client:
        r = await client.post("/data/update", json={"ids": []})
        assert r.status_code == 422 and r.json() == {"detail": "Choose at least one list to update."}
    assert server.requests == []


def test_the_whatsmyname_description_follows_the_list_in_use(monkeypatch, tmp_path):
    from engine.transforms import footprint

    source = REGISTRY["whatsmyname"]
    assert f"on {len(footprint.WMN_SITES)} more sites" in source.description
    monkeypatch.setattr(footprint, "WMN_SITES", footprint.WMN_SITES)
    monkeypatch.setattr(footprint, "WMN_SKIPPED", footprint.WMN_SKIPPED)
    monkeypatch.setattr(footprint, "load_wmn", lambda path: (list(footprint.WMN_SITES[:1]) * 731, 0))
    before = source.description
    try:
        assert data_updates._wmn_use(tmp_path / "wmn-data.json") == 731
        assert "on 731 more sites" in source.description
        assert REGISTRY["whatsmyname"].info(enabled=True)["description"] == source.description
    finally:
        object.__setattr__(source, "description", before)


def test_replacing_a_file_retries_while_windows_holds_it(monkeypatch, tmp_path):
    calls: list[int] = []
    real = os.replace

    def busy(src, dst):
        calls.append(1)
        if len(calls) < 3:
            raise PermissionError(13, "Access is denied")
        real(src, dst)

    monkeypatch.setattr(data_updates.os, "replace", busy)
    monkeypatch.setattr(data_updates.sys, "platform", "win32")
    monkeypatch.setattr(data_updates.time, "sleep", lambda s: None)
    target = tmp_path / "lists" / "x.json"
    data_updates.write_atomic(target, b"{}")
    assert target.read_bytes() == b"{}" and len(calls) == 3

    # elsewhere, and once the tries run out, the error is the caller's to report
    calls.clear()
    monkeypatch.setattr(data_updates.sys, "platform", "linux")
    with pytest.raises(PermissionError):
        data_updates.write_atomic(tmp_path / "lists" / "y.json", b"{}")
    assert len(calls) == 1 and not list((tmp_path / "lists").glob(".y.json-*"))


def test_updates_without_a_data_folder_still_describe_the_lists(tmp_path):
    svc = DataUpdates(lambda: Settings(), None, bundled_dir=tmp_path, geo=GeoDatabases(folders=()))
    assert svc.overview()["available"] is False
