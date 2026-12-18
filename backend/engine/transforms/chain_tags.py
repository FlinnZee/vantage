"""Scam, mixer and sanctions lists: is this crypto address on one of them?

Offline. The lists are bundled in engine/data/crypto_tags.json; crypto_tags.LICENSE.txt
says where each one comes from and under which licence. The transaction sources check
every counterparty against the same lists (chain_common.tags_for).

To rebuild the file from fresh copies of the lists (see crypto_tags.LICENSE.txt), from
the backend folder:

    python -c "import sys; from engine.transforms.chain_tags import rebuild; sys.exit(rebuild(sys.argv[1:]))" \\
        --ofac <folder with sanctioned_addresses_*.txt> --ofac-version "<commit and date>" \\
        --darklist addresses-darklist.json --darklist-version "<commit and date>" \\
        --tornado tornado.txt --out engine/data/crypto_tags.json
"""
from __future__ import annotations

import argparse
import json
import re
from datetime import date
from pathlib import Path
from typing import Any

from ..registry import Ctx, Result, register
from ..types import Entity
from ._util import text_of
from .chain_common import KINDS, TagIndex, bundled_tags, tag_findings, tag_key

OFAC = {
    "kind": "sanctioned",
    "name": "US Treasury sanctions list",
    "says": "On the US Treasury's sanctions list (the OFAC SDN list).",
    "licence": "Public domain: a work of the US government (17 U.S.C. 105). Extracted with "
    "ofac-sanctioned-digital-currency-addresses by 0xB10C, MIT License.",
    "source": "https://github.com/0xB10C/ofac-sanctioned-digital-currency-addresses/tree/lists",
}
TORNADO = {
    "kind": "mixer",
    "name": "Tornado Cash",
    "says": "Tornado Cash, a mixer that hides where coins came from. Its addresses were on the US "
    "Treasury's sanctions list until March 2025.",
    "licence": "Public domain: a work of the US government (17 U.S.C. 105).",
    "source": "The Ethereum addresses removed from the US Treasury's sanctions list when Tornado "
    "Cash was delisted on 21 March 2025, read from the history of "
    "https://github.com/0xB10C/ofac-sanctioned-digital-currency-addresses/tree/lists",
}
TORNADO_VERSION = "lists branch, commit 0f512cc (2025-03-05) against commit 9afb975 (2025-03-22)"
DARKLIST = {
    "kind": "scam",
    "name": "MyEtherWallet darklist",
    "says": "Reported as malicious on the MyEtherWallet darklist.",
    "licence": "MIT License, Copyright (c) 2020 MyEtherWallet",
    "source": "https://github.com/MyEtherWallet/ethereum-lists/blob/master/src/addresses/addresses-darklist.json",
}

_US_DATE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{2})")


def _iso_date(raw: Any) -> str | None:
    text = str(raw or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        return text
    m = _US_DATE.fullmatch(text)
    if m:
        try:
            return date(2000 + int(m.group(3)), int(m.group(1)), int(m.group(2))).isoformat()
        except ValueError:
            return None
    return None


def _addresses(lines: list[str]) -> list[str]:
    seen: dict[str, str] = {}
    for line in lines:
        a = line.strip()
        if a and not a.startswith("#") and len(a) <= 128 and a.isascii() and " " not in a:
            seen.setdefault(tag_key(a), a)
    return sorted(seen.values(), key=tag_key)


def build_tags(
    ofac: dict[str, list[str]],
    darklist: list[Any],
    tornado: list[str],
    *,
    updated: str,
    ofac_version: str,
    darklist_version: str,
    tornado_version: str = TORNADO_VERSION,
) -> dict[str, Any]:
    """The bundled file's content. ofac maps each asset (XBT, ETH...) to its addresses."""
    dark: dict[str, list[str | None]] = {}
    for row in darklist:
        if not isinstance(row, dict) or not isinstance(row.get("address"), str):
            continue
        address = row["address"].strip()
        key = tag_key(address)
        note = text_of(row.get("comment"), 200)
        when = _iso_date(row.get("date"))
        if key not in dark or (note and not dark[key][1]):
            dark[key] = [address, note, when]
    entries: list[Any] = []
    for key in sorted(dark):
        address, note, when = dark[key]
        entries.append([address, note, when] if note else address)
    return {
        "about": "Crypto addresses Vantage flags when it sees them. See crypto_tags.LICENSE.txt "
        "for where each list comes from and its licence.",
        "updated": updated,
        "lists": {
            "ofac": {**OFAC, "version": ofac_version, "assets": sorted(ofac), "addresses": _addresses([a for rows in ofac.values() for a in rows])},
            "tornado": {**TORNADO, "version": tornado_version, "addresses": _addresses(tornado)},
            "mew-darklist": {**DARKLIST, "version": darklist_version, "addresses": entries},
        },
    }


def tags_result(entity: Entity, index: TagIndex | None = None) -> Result:
    out = Result()
    found = tag_findings(entity.value, index)
    if found:
        kinds = []
        for f in found:
            word = next(k for k, v in KINDS.items() if v[0] == f.label)
            if word not in kinds:
                kinds.append(word)
        out.annotate(entity, findings=found, props={"listed_as": ", ".join(kinds)})
        return out
    index = index or bundled_tags()
    if not index.lists:
        out.note = "The bundled lists could not be read."
    else:
        when = f" (updated {index.updated})" if index.updated else ""
        out.note = f"Not on the bundled sanctions, scam or mixer lists{when}."
    return out


@register(
    "crypto_tags",
    "Scam and sanctions lists",
    {"crypto"},
    "Whether the address is on the US Treasury sanctions list, a known mixer or a reported scam, from lists bundled with Vantage",
    network=False,
)
async def crypto_tags(entity: Entity, ctx: Ctx) -> Result:
    return tags_result(entity)


# ---------------------------------------------------------------- rebuilding the bundled file
def rebuild(argv: list[str]) -> int:
    p = argparse.ArgumentParser(description="Rebuild crypto_tags.json from downloaded lists.")
    p.add_argument("--ofac", type=Path, required=True, help="folder with sanctioned_addresses_<ASSET>.txt files")
    p.add_argument("--ofac-version", required=True)
    p.add_argument("--darklist", type=Path, required=True, help="addresses-darklist.json")
    p.add_argument("--darklist-version", required=True)
    p.add_argument("--tornado", type=Path, required=True, help="one Tornado Cash address per line")
    p.add_argument("--updated", default=date.today().isoformat())
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args(argv)
    ofac = {
        f.stem.removeprefix("sanctioned_addresses_"): f.read_text(encoding="utf-8").splitlines()
        for f in sorted(a.ofac.glob("sanctioned_addresses_*.txt"))
    }
    data = build_tags(
        ofac,
        json.loads(a.darklist.read_text(encoding="utf-8")),
        a.tornado.read_text(encoding="utf-8").splitlines(),
        updated=a.updated,
        ofac_version=a.ofac_version,
        darklist_version=a.darklist_version,
    )
    a.out.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    counts = {k: len(v["addresses"]) for k, v in data["lists"].items()}
    print(f"wrote {a.out}: {counts}")
    return 0
