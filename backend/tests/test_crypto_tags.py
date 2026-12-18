"""The bundled scam, mixer and sanctions lists, the source that checks them, and rebuilding the file.

The bundled file holds real listed addresses; no test spells one out. Lookups on it take the
first entry of each list, and everything else uses made-up addresses.
"""
import json

from conftest import ent
from test_crypto_formats import BTC, ETH, ETH_OTHER, TRON

from engine.registry import REGISTRY
from engine.transforms import chain_common, chain_tags
from engine.transforms._util import DATA_DIR
from engine.transforms.chain_common import KINDS, TAGS_PATH, bundled_tags, chain_of, load_tags, tag_findings, tags_for


def test_bundled_lists_load_with_their_licences():
    raw = json.loads(TAGS_PATH.read_text(encoding="utf-8"))
    licence = (DATA_DIR / "crypto_tags.LICENSE.txt").read_text(encoding="utf-8")
    index = bundled_tags()
    assert set(index.lists) == {"ofac", "tornado", "mew-darklist"}
    assert index.updated == raw["updated"] and index.updated in licence
    for list_id, meta in raw["lists"].items():
        assert meta["kind"] in KINDS
        assert meta["licence"] and meta["source"].startswith(("https://", "The ")) and meta["version"]
        assert len(meta["addresses"]) > 50, list_id
        assert f'{len(meta["addresses"])} addresses' in licence, list_id
        assert meta["version"].split("commit ")[1].split()[0] in licence, list_id
    assert "MIT License" in licence and "public domain" in licence
    # the Tornado Cash and darklist entries are Ethereum addresses; the sanctions list spans chains
    for item in raw["lists"]["tornado"]["addresses"] + raw["lists"]["mew-darklist"]["addresses"]:
        assert chain_of(item if isinstance(item, str) else item[0]) == "ethereum"
    chains = {chain_of(a) for a in raw["lists"]["ofac"]["addresses"]}
    assert {"bitcoin", "ethereum", "litecoin", "tron", "solana"} <= chains


def test_first_entry_of_each_bundled_list_is_found():
    raw = json.loads(TAGS_PATH.read_text(encoding="utf-8"))
    for list_id, meta in raw["lists"].items():
        first = meta["addresses"][0]
        address = first if isinstance(first, str) else first[0]
        found = tags_for(address)
        assert any(t.list_id == list_id and t.kind == meta["kind"] for t in found), list_id
        if address.startswith("0x"):  # EVM addresses match in any case
            assert tags_for(address.upper().replace("0X", "0x")) == found
        (f,) = [f for f in tag_findings(address) if f.source == meta["name"]]
        assert (f.label, f.severity) == KINDS[meta["kind"]][:2]


def test_the_source_reports_listed_and_clean_addresses(tmp_path):
    path = tmp_path / "tags.json"
    path.write_text(
        json.dumps(
            {
                "updated": "2026-01-01",
                "lists": {
                    "ofac": {"kind": "sanctioned", "name": "Test sanctions list", "says": "On the test list.", "addresses": [BTC, ETH.upper().replace("0X", "0x")]},
                    "mew-darklist": {"kind": "scam", "name": "Test darklist", "says": "Reported.", "addresses": [[ETH, "Fake token sale site", "2018-03-12"], [ETH_OTHER, None, None]]},
                    "odd": {"kind": "unknown", "name": "Ignored", "addresses": [TRON]},
                },
            }
        )
    )
    index = load_tags(path)
    result = chain_tags.tags_result(ent("crypto", ETH), index)
    (note,) = result.entities
    assert note.props == {"listed_as": "sanctioned, scam"}
    assert [(f.label, f.severity, f.source) for f in note.findings] == [
        ("Sanctioned address", "high", "Test sanctions list"),
        ("Reported scam address", "high", "Test darklist"),
    ]
    assert note.findings[1].value == "Fake token sale site (Test darklist, reported 2018-03-12)"
    assert chain_tags.tags_result(ent("crypto", ETH_OTHER), index).entities[0].findings[0].value == "Reported."
    clean = chain_tags.tags_result(ent("crypto", TRON), index)
    assert clean.entities == [] and clean.note == "Not on the bundled sanctions, scam or mixer lists (updated 2026-01-01)."
    missing = chain_tags.tags_result(ent("crypto", TRON), load_tags(tmp_path / "missing.json"))
    assert missing.note == "The bundled lists could not be read."


async def test_registered_as_an_offline_source():
    t = REGISTRY["crypto_tags"]
    assert t.accepts == frozenset({"crypto"}) and not t.network and t.needs_key is None and not t.active
    assert 20 < len(t.description) < 160 and not t.description.endswith(".")
    result = await chain_tags.crypto_tags(ent("crypto", ETH_OTHER), None)
    assert result.entities == [] and "updated" in result.note


def test_rebuilding_the_file(tmp_path):
    ofac = {"XBT": [BTC, "", "  " + BTC], "ETH": [ETH, "# comment"], "USDT": [ETH.upper().replace("0X", "0x"), TRON]}
    darklist = [
        {"address": ETH_OTHER, "comment": "", "date": ""},
        {"address": ETH_OTHER.upper().replace("0X", "0x"), "comment": "Fake   airdrop\nsite", "date": "7/18/17"},
        {"address": ETH, "comment": "x" * 500, "date": "2018-02-30x"},
        {"address": 12},
    ]
    data = chain_tags.build_tags(ofac, darklist, [ETH_OTHER], updated="2026-12-18", ofac_version="commit abc (2026-11-20)", darklist_version="commit def")
    lists = data["lists"]
    assert lists["ofac"]["addresses"] == sorted([BTC, ETH, TRON], key=chain_common.tag_key)
    assert lists["ofac"]["assets"] == ["ETH", "USDT", "XBT"] and lists["ofac"]["version"] == "commit abc (2026-11-20)"
    assert lists["tornado"]["addresses"] == [ETH_OTHER] and lists["tornado"]["kind"] == "mixer"
    dark = {(e if isinstance(e, str) else e[0]).lower(): e for e in lists["mew-darklist"]["addresses"]}
    assert dark[ETH_OTHER.lower()][1:] == ["Fake airdrop site", "2017-07-18"]
    assert len(dark[ETH.lower()][1]) == 200 and dark[ETH.lower()][2] is None
    path = tmp_path / "out.json"
    path.write_text(json.dumps(data))
    assert {t.kind for t in tags_for(ETH_OTHER, load_tags(path))} == {"mixer", "scam"}


def test_rebuild_command(tmp_path):
    folder = tmp_path / "ofac"
    folder.mkdir()
    (folder / "sanctioned_addresses_XBT.txt").write_text(BTC + "\n")
    (folder / "sanctioned_addresses_ETH.txt").write_text(ETH + "\n")
    (tmp_path / "dark.json").write_text(json.dumps([{"address": ETH_OTHER, "comment": "Fake site", "date": "2018-03-12"}]))
    (tmp_path / "tornado.txt").write_text(ETH_OTHER + "\n")
    out = tmp_path / "tags.json"
    code = chain_tags.rebuild([
        "--ofac", str(folder), "--ofac-version", "commit abc", "--darklist", str(tmp_path / "dark.json"),
        "--darklist-version", "commit def", "--tornado", str(tmp_path / "tornado.txt"), "--updated", "2026-12-18", "--out", str(out),
    ])
    assert code == 0
    index = load_tags(out)
    assert index.updated == "2026-12-18" and {t.list_id for t in tags_for(ETH_OTHER, index)} == {"tornado", "mew-darklist"}
    assert [t.kind for t in tags_for(BTC, index)] == ["sanctioned"]
