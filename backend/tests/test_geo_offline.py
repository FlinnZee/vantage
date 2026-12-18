"""The offline IP database (engine/geo_offline.py): choosing a copy, lookups and the results it gives.

Files are written with the small MMDB writer in test_geo_offline_mmdb.py (documentation
addresses and AS numbers only). The lookup layer is also checked behind a fake reader, so it is
covered even where the maxminddb package is missing.
"""
from __future__ import annotations

import ipaddress
import os
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from conftest import make_ctx
from test_geo_offline_mmdb import DECEMBER, NOVEMBER, asn_db, country_db, needs_maxminddb, set_ip_version, write_mmdb

from engine import geo_offline
from engine.geo_offline import Database, DatabaseError, GeoDatabases, OfflineGeo, offline_result
from engine.transforms import ip
from engine.types import Entity


@dataclass
class FakeReader:
    """Stands in for maxminddb's Reader: a dict of address -> record."""

    records: dict[str, Any]
    database_type: str = "DBIP-Country-Lite"
    build_epoch: int = DECEMBER
    closed: bool = False

    def get(self, ip_address: str) -> Any:
        if ":" in ip_address and self.database_type == "v4 only":
            raise ValueError("an IPv6 address in an IPv4-only database")
        return self.records.get(ip_address)

    def metadata(self) -> Any:
        return SimpleNamespace(database_type=self.database_type, build_epoch=self.build_epoch, ip_version=6)

    def close(self) -> None:
        self.closed = True


def fake(kind: str, records: dict[str, Any], built: int = DECEMBER) -> Database:
    return Database(kind=kind, reader=FakeReader(records), built=built, database_type=kind)


def fake_set(country: dict[str, Any] | None = None, asn: dict[str, Any] | None = None) -> GeoDatabases:
    dbs = GeoDatabases(folders=())
    if country is not None:
        dbs.use(fake("country", country))
    if asn is not None:
        dbs.use(fake("asn", asn, built=NOVEMBER))
    return dbs


NL = {"country": {"iso_code": "NL", "names": {"en": "Netherlands"}}, "continent": {"code": "EU", "names": {"en": "Europe"}}}
AS = {"autonomous_system_number": 64500, "autonomous_system_organization": "Example Net B.V."}


# ---------------------------------------------------------------- lookups behind the interface
def test_lookup_combines_country_and_network():
    dbs = fake_set({"203.0.113.7": NL}, {"203.0.113.7": AS})
    geo = dbs.lookup("203.0.113.7")
    assert geo == OfflineGeo(
        country_code="NL",
        country="Netherlands",
        continent="Europe",
        lat=52.5,
        lon=5.75,
        asn="AS64500",
        holder="Example Net B.V.",
        built="2026-12-01",
    )


def test_lookup_with_only_one_database():
    only_asn = fake_set(asn={"203.0.113.7": AS})
    geo = only_asn.lookup("203.0.113.7")
    assert geo is not None and geo.asn == "AS64500" and geo.country is None and geo.lat is None
    assert geo.built == "2026-11-01"
    only_country = fake_set(country={"203.0.113.7": NL})
    geo = only_country.lookup("203.0.113.7")
    assert geo is not None and geo.country == "Netherlands" and geo.asn is None


def test_unknown_addresses_and_junk_give_none():
    dbs = fake_set({"203.0.113.7": NL}, {"203.0.113.7": AS})
    assert dbs.lookup("198.51.100.1") is None
    assert dbs.lookup("not an address") is None
    assert dbs.lookup("") is None
    assert GeoDatabases(folders=()).lookup("203.0.113.7") is None


def test_ipv4_mapped_addresses_are_looked_up_as_ipv4():
    dbs = fake_set({"203.0.113.7": NL})
    assert dbs.lookup("::ffff:203.0.113.7").country_code == "NL"


def test_country_name_falls_back_to_the_bundled_list_and_odd_records_are_ignored():
    dbs = fake_set(
        {
            "203.0.113.1": {"country": {"iso_code": "nl"}},  # no names: the centroid list has one
            "203.0.113.2": {"country": {"iso_code": "Netherlands"}},  # not an ISO code
            "203.0.113.3": ["not", "a", "record"],
            "203.0.113.4": {"continent": {"names": {"en": "Europe"}}},  # a continent only
        },
        {
            "203.0.113.2": {"autonomous_system_number": True},  # a bool is not an AS number
            "203.0.113.3": {"autonomous_system_number": 0},  # out of range
        },
    )
    assert dbs.lookup("203.0.113.1").country == "Netherlands"
    assert dbs.lookup("203.0.113.2") is None
    assert dbs.lookup("203.0.113.3") is None
    assert dbs.lookup("203.0.113.4") is None  # nothing to place it by or link it to


def test_a_reader_that_raises_is_treated_as_no_answer():
    dbs = GeoDatabases(folders=())
    broken = Database(kind="country", reader=FakeReader({}, database_type="v4 only"), built=DECEMBER, database_type="x")
    dbs.use(broken)
    assert dbs.lookup("2001:db8::1") is None


def test_parse_helpers_trim_and_check():
    assert geo_offline.parse_country({"country": {"iso_code": "de", "names": {"en": "  Germany \n"}}}) == ("DE", "Germany", None)
    assert geo_offline.parse_country(None) == (None, None, None)
    assert geo_offline.parse_asn({"autonomous_system_number": 4294967295, "autonomous_system_organization": "x" * 300}) == (
        "AS4294967295",
        "x" * 120,
    )
    assert geo_offline.parse_asn({"autonomous_system_number": 4294967296}) == (None, None)


# ---------------------------------------------------------------- results
def hosting(*names: str | None) -> str | None:
    return next((n for n in names if n and "hosting" in n.lower()), None)


def test_offline_result_links_place_network_and_as_number():
    root = Entity(type="ip", value="203.0.113.7")
    geo = OfflineGeo("NL", "Netherlands", "Europe", 52.5, 5.75, "AS64500", "Example Net B.V.", "2026-12-01")
    result = offline_result(root, geo, hosting=hosting)
    by = {e.type: e for e in result.entities}
    place, org, asn, note = by["location"], by["org"], by["asn"], by["ip"]
    assert place.value == "Netherlands" and place.confidence == "likely"
    assert place.geo.precision == "country" and (place.geo.lat, place.geo.lon) == (52.5, 5.75)
    assert place.props == {"country_code": "NL", "continent": "Europe"}
    assert place.method == "offline IP database (DB-IP Lite, built 2026-12-01)"
    assert org.value == "Example Net B.V." and org.props == {"asn": "AS64500"} and org.confidence == "likely"
    assert asn.value == "AS64500" and asn.label == "AS64500 (Example Net B.V.)" and asn.url == "https://stat.ripe.net/AS64500"
    assert all(e.method for e in result.entities if e.type != "ip")
    assert note.id == root.id and note.geo == place.geo and note.props == {"asn": "AS64500", "country": "Netherlands"}
    assert note.findings == []
    labels = {(e.source, e.target, e.label) for e in result.edges}
    assert labels == {
        (root.id, place.id, "geolocated"),
        (root.id, org.id, "network"),
        (root.id, asn.id, "announced by"),
        (asn.id, org.id, "held by"),
    }
    assert "not sent" in result.note


def test_offline_result_flags_hosting_networks_and_handles_missing_parts():
    root = Entity(type="ip", value="198.51.100.7")
    geo = OfflineGeo(None, None, None, None, None, "AS64501", "Example Hosting Cloud", "2026-12-01")
    result = offline_result(root, geo, hosting=hosting)
    assert {e.type for e in result.entities} == {"org", "asn", "ip"}
    (note,) = [e for e in result.entities if e.type == "ip"]
    assert note.geo is None
    assert note.findings[0].label == "Hosting or datacenter network" and note.findings[0].severity == "medium"
    # a country without coordinates still becomes a place, just not a pin
    geo = OfflineGeo("XX", "Nowhere", None, None, None, None, None, "2026-12-01")
    result = offline_result(root, geo)
    (place,) = [e for e in result.entities if e.type == "location"]
    assert place.geo is None


# ---------------------------------------------------------------- real files
@needs_maxminddb
def test_newest_copy_wins_across_folders(tmp_path):
    bundled, updated = tmp_path / "bundled", tmp_path / "updated"
    bundled.mkdir()
    updated.mkdir()
    country_db(bundled / geo_offline.COUNTRY_FILE, NOVEMBER, code="NL", name="Netherlands")
    country_db(updated / geo_offline.COUNTRY_FILE, DECEMBER, code="BE", name="Belgium")
    asn_db(bundled / geo_offline.ASN_FILE, DECEMBER, holder="Bundled Net")
    asn_db(updated / geo_offline.ASN_FILE, NOVEMBER, holder="Older Net")

    dbs = GeoDatabases([bundled, updated])
    geo = dbs.lookup("203.0.113.7")
    assert geo.country_code == "BE" and geo.holder == "Bundled Net" and geo.built == "2026-12-01"
    status = dbs.status()
    assert status["country"]["in_use"] == str(updated / geo_offline.COUNTRY_FILE)
    assert status["asn"]["in_use"] == str(bundled / geo_offline.ASN_FILE)
    assert dbs.copies("country") == [(bundled / geo_offline.COUNTRY_FILE, NOVEMBER), (updated / geo_offline.COUNTRY_FILE, DECEMBER)]

    # the order of the folders does not matter, only the build dates
    assert GeoDatabases([updated, bundled]).lookup("203.0.113.7").country_code == "BE"


@needs_maxminddb
def test_ipv6_and_continent_only_ranges(tmp_path):
    country_db(tmp_path / geo_offline.COUNTRY_FILE)
    asn_db(tmp_path / geo_offline.ASN_FILE)
    dbs = GeoDatabases([tmp_path])
    six = dbs.lookup("2001:db8:1::7")
    assert six.country_code == "DE" and six.asn == "AS64502" and six.holder == "Example Six"
    assert dbs.lookup("192.0.2.1") is None
    assert dbs.lookup("198.51.100.1").country == "United States"


@needs_maxminddb
def test_unusable_files_are_skipped_for_a_good_one(tmp_path):
    bad, good = tmp_path / "bad", tmp_path / "good"
    bad.mkdir()
    good.mkdir()
    # the ASN database where the country one belongs, a corrupt file, and an IPv4-only file
    asn_db(bad / geo_offline.COUNTRY_FILE, DECEMBER)
    (bad / geo_offline.ASN_FILE).write_bytes(b"not a database at all")
    country_db(good / geo_offline.COUNTRY_FILE, NOVEMBER)
    dbs = GeoDatabases([bad, good])
    assert dbs.lookup("203.0.113.7").country_code == "NL"
    status = dbs.status()
    assert status["country"]["in_use"] == str(good / geo_offline.COUNTRY_FILE)
    assert status["asn"]["in_use"] is None and "not a valid database" in status["asn"]["problem"]
    assert dbs.copies("asn") == [(bad / geo_offline.ASN_FILE, None)]
    assert dbs.copies("country") == [(bad / geo_offline.COUNTRY_FILE, None), (good / geo_offline.COUNTRY_FILE, NOVEMBER)]
    # with only the wrong file there, the reason is kept for the status
    only_bad = GeoDatabases([bad])
    assert only_bad.lookup("203.0.113.7") is None
    assert "not an IP country database" in only_bad.status()["country"]["problem"]

    v4 = tmp_path / "v4.mmdb"
    country_db(v4)
    set_ip_version(v4, 4)
    with pytest.raises(DatabaseError, match="IPv4"):
        geo_offline.open_file("country", v4)


@needs_maxminddb
def test_open_bytes_checks_downloads(tmp_path):
    raw = country_db(tmp_path / "c.mmdb").read_bytes()
    db = geo_offline.open_bytes("country", raw)
    assert db.built == DECEMBER and db.built_month == "2026-12" and db.path is None
    with pytest.raises(DatabaseError, match="not an IP asn database"):
        geo_offline.open_bytes("asn", raw)
    with pytest.raises(DatabaseError, match="not a valid database"):
        geo_offline.open_bytes("country", b"<html>Not found</html>")
    no_date = write_mmdb(tmp_path / "d.mmdb", {"203.0.113.0/24": {"x": "y"}}, database_type="DBIP-Country-Lite", build_epoch=0)
    with pytest.raises(DatabaseError):
        geo_offline.open_bytes("country", no_date.read_bytes())


@needs_maxminddb
def test_reload_and_replacing_a_file_in_use(tmp_path):
    path = country_db(tmp_path / geo_offline.COUNTRY_FILE, NOVEMBER, code="NL", name="Netherlands")
    dbs = GeoDatabases([tmp_path])
    assert dbs.lookup("203.0.113.7").country_code == "NL"
    # the file is read into memory, so it can be replaced while in use (Windows included)
    fresh = country_db(tmp_path / "fresh.mmdb", DECEMBER, code="BE", name="Belgium")
    os.replace(fresh, path)
    assert dbs.lookup("203.0.113.7").country_code == "NL"
    dbs.reload()
    assert dbs.lookup("203.0.113.7").country_code == "BE"
    assert geo_offline.peek_built("country", path) == DECEMBER


async def test_find_loads_in_a_thread(monkeypatch, tmp_path):
    dbs = fake_set({"203.0.113.7": NL})
    monkeypatch.setattr(geo_offline, "DATABASES", dbs)
    geo = await geo_offline.find("203.0.113.7")
    assert geo.country_code == "NL"
    empty = GeoDatabases([tmp_path])
    monkeypatch.setattr(geo_offline, "DATABASES", empty)
    assert await geo_offline.find("203.0.113.7") is None and empty.loaded


def test_use_folders_points_at_the_bundled_folder_first(monkeypatch, tmp_path):
    dbs = GeoDatabases()
    monkeypatch.setattr(geo_offline, "DATABASES", dbs)
    geo_offline.use_folders(tmp_path)
    assert dbs.folders == [geo_offline.BUNDLED_DIR, tmp_path]


# ---------------------------------------------------------------- the IP geolocation source
async def test_ip_geo_answers_offline_and_sends_the_address_nowhere(monkeypatch):
    monkeypatch.setattr(ip, "public_ip", lambda v: ipaddress.ip_address(v.strip()))  # documentation addresses
    hosting_net = {"autonomous_system_number": 64501, "autonomous_system_organization": "Example Hosting"}
    monkeypatch.setattr(geo_offline, "DATABASES", fake_set({"203.0.113.7": NL}, {"203.0.113.7": AS, "198.51.100.7": hosting_net}))
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return httpx.Response(200, json={"success": True, "city": "Example", "country": "Elsewhere", "latitude": 1.0, "longitude": 2.0})

    root = Entity(type="ip", value="203.0.113.7")
    async with make_ctx(handler) as ctx:
        result = await ip.ip_geo(root, ctx)
        assert asked == []
        assert {e.type for e in result.entities} == {"location", "org", "asn", "ip"}
        assert "offline IP database" in next(e for e in result.entities if e.type == "location").method
        assert result.note == geo_offline.NOTE

        # a hosting network is flagged the same way as online
        hosted = await ip.ip_geo(Entity(type="ip", value="198.51.100.7"), ctx)
        note = next(e for e in hosted.entities if e.type == "ip")
        assert note.findings[0].label == "Hosting or datacenter network" and asked == []

        # an address the database does not know goes to the online services as before
        online = await ip.ip_geo(Entity(type="ip", value="198.51.100.99"), ctx)
        assert asked == ["https://ipwho.is/198.51.100.99"]
        (place,) = [e for e in online.entities if e.type == "location"]
        assert place.geo.precision == "city" and online.note is None
