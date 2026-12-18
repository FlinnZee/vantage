"""A tiny MaxMind DB writer for tests, and checks that maxminddb reads what it writes.

The real databases (DB-IP Lite) are downloaded by the release build and never used in tests.
This writer produces small files in the same format (MMDB 2.0, 24-bit records, an IPv6 tree
with IPv4 under ::/96, GeoLite2-style records), filled with documentation addresses and
AS numbers only. Other test modules import write_mmdb, country_db and asn_db from here.
"""
from __future__ import annotations

import ipaddress
import struct
from pathlib import Path
from typing import Any

import pytest

METADATA_MARKER = b"\xab\xcd\xefMaxMind.com"


# ---------------------------------------------------------------- data section encoding
class U16(int):
    pass


class U32(int):
    pass


class U64(int):
    pass


def _control(kind: int, size: int) -> bytes:
    if kind <= 7:
        first, extended = kind << 5, b""
    else:
        first, extended = 0, bytes([kind - 7])
    if size < 29:
        return bytes([first | size]) + extended
    if size < 29 + 256:
        return bytes([first | 29]) + extended + bytes([size - 29])
    if size < 285 + 65536:
        return bytes([first | 30]) + extended + (size - 285).to_bytes(2, "big")
    return bytes([first | 31]) + extended + (size - 65821).to_bytes(3, "big")


def _uint(kind: int, value: int) -> bytes:
    payload = value.to_bytes((value.bit_length() + 7) // 8, "big") if value else b""
    return _control(kind, len(payload)) + payload


def encode(value: Any) -> bytes:
    if isinstance(value, bool):
        return _control(14, int(value))
    if isinstance(value, U16):
        return _uint(5, int(value))
    if isinstance(value, U64):
        return _uint(9, int(value))
    if isinstance(value, (U32, int)):
        if value < 0:
            raise ValueError("only unsigned integers are written")
        return _uint(6 if value < 2**32 else 9, int(value))
    if isinstance(value, float):
        return _control(3, 8) + struct.pack(">d", value)
    if isinstance(value, str):
        raw = value.encode("utf-8")
        return _control(2, len(raw)) + raw
    if isinstance(value, bytes):
        return _control(4, len(value)) + value
    if isinstance(value, dict):
        out = _control(7, len(value))
        for key, item in value.items():
            out += encode(str(key)) + encode(item)
        return out
    if isinstance(value, (list, tuple)):
        out = _control(11, len(value))
        for item in value:
            out += encode(item)
        return out
    raise TypeError(f"cannot encode {type(value).__name__}")


# ---------------------------------------------------------------- search tree
class _Node:
    __slots__ = ("children",)

    def __init__(self) -> None:
        self.children: list[Any] = [None, None]  # _Node, ("data", offset) or None


def _bits(network: str) -> list[int]:
    net = ipaddress.ip_network(network, strict=True)
    if net.version == 4:
        # an IPv6 tree keeps IPv4 under ::/96, which is where readers look for it
        value, length = int(net.network_address), 96 + net.prefixlen
    else:
        value, length = int(net.network_address), net.prefixlen
    if length == 0:
        raise ValueError("a whole-space network is not supported")
    return [(value >> (127 - i)) & 1 for i in range(length)]


def write_mmdb(
    path: Path,
    networks: dict[str, dict[str, Any]],
    *,
    database_type: str,
    build_epoch: int,
    ip_version: int = 6,
) -> Path:
    """Write networks ({"203.0.113.0/24": record}) as a MaxMind DB file at path."""
    if ip_version != 6:
        raise ValueError("only IPv6 trees are written; set ip_version in the metadata to test refusals")
    data = b""
    offsets: dict[bytes, int] = {}
    root = _Node()
    for network, record in networks.items():
        blob = encode(record)
        if blob not in offsets:
            offsets[blob] = len(data)
            data += blob
        bits = _bits(network)
        node = root
        for bit in bits[:-1]:
            child = node.children[bit]
            if not isinstance(child, _Node):
                fresh = _Node()
                if child is not None:  # a wider network already ends here: keep it on both sides
                    fresh.children = [child, child]
                node.children[bit] = fresh
                child = fresh
            node = child
        node.children[bits[-1]] = ("data", offsets[blob])

    order: list[_Node] = []
    queue = [root]
    while queue:
        node = queue.pop(0)
        order.append(node)
        queue.extend(c for c in node.children if isinstance(c, _Node))
    number = {id(n): i for i, n in enumerate(order)}
    count = len(order)

    def record(child: Any) -> int:
        if child is None:
            return count
        if isinstance(child, _Node):
            return number[id(child)]
        return count + 16 + child[1]

    tree = b"".join(record(n.children[0]).to_bytes(3, "big") + record(n.children[1]).to_bytes(3, "big") for n in order)
    metadata = {
        "binary_format_major_version": U16(2),
        "binary_format_minor_version": U16(0),
        "build_epoch": U64(build_epoch),
        "database_type": database_type,
        "description": {"en": "Vantage test database (documentation addresses only)"},
        "ip_version": U16(ip_version if ip_version else 6),
        "languages": ["en"],
        "node_count": U32(count),
        "record_size": U16(24),
    }
    path.write_bytes(tree + b"\x00" * 16 + data + METADATA_MARKER + encode(metadata))
    return path


def set_ip_version(path: Path, ip_version: int) -> None:
    """Rewrite the metadata's ip_version (to test that IPv4-only files are refused)."""
    raw = path.read_bytes()
    cut = raw.rindex(METADATA_MARKER) + len(METADATA_MARKER)
    old = encode("ip_version") + encode(U16(6))
    new = encode("ip_version") + encode(U16(ip_version))
    assert raw.count(old) == 1
    path.write_bytes(raw[:cut] + raw[cut:].replace(old, new))


# ---------------------------------------------------------------- fixtures other tests use
# 2026-11-01 and 2026-12-01, 00:00 UTC
NOVEMBER = 1793491200
DECEMBER = 1796083200


def country_record(code: str, name: str, continent: str, continent_name: str) -> dict[str, Any]:
    return {
        "continent": {"code": continent, "geoname_id": U32(1), "names": {"en": continent_name, "de": continent_name}},
        "country": {"geoname_id": U32(2), "is_in_european_union": code in ("NL", "DE"), "iso_code": code, "names": {"en": name}},
    }


def country_db(path: Path, build_epoch: int = DECEMBER, *, code: str = "NL", name: str = "Netherlands") -> Path:
    return write_mmdb(
        path,
        {
            "203.0.113.0/24": country_record(code, name, "EU", "Europe"),
            "198.51.100.0/25": country_record("US", "United States", "NA", "North America"),
            "2001:db8::/32": country_record("DE", "Germany", "EU", "Europe"),
            # placed on a continent only, as some anycast ranges are
            "192.0.2.0/24": {"continent": {"code": "EU", "names": {"en": "Europe"}}},
        },
        database_type="DBIP-Country-Lite",
        build_epoch=build_epoch,
    )


def asn_db(path: Path, build_epoch: int = DECEMBER, *, holder: str = "Example Net B.V.") -> Path:
    return write_mmdb(
        path,
        {
            "203.0.113.0/24": {"autonomous_system_number": U32(64500), "autonomous_system_organization": holder},
            "198.51.100.0/24": {"autonomous_system_number": U32(64501), "autonomous_system_organization": "Example Hosting Cloud"},
            "2001:db8::/32": {"autonomous_system_number": U32(64502), "autonomous_system_organization": "Example Six"},
        },
        database_type="DBIP-ASN-Lite (compat=GeoLite2-ASN)",
        build_epoch=build_epoch,
    )


# ---------------------------------------------------------------- the writer itself
try:
    import maxminddb
except ImportError:  # the engine treats a missing package as "no offline database"
    maxminddb = None

needs_maxminddb = pytest.mark.skipif(maxminddb is None, reason="maxminddb is not installed")


@needs_maxminddb
def test_written_file_reads_back(tmp_path):
    path = country_db(tmp_path / "c.mmdb")
    reader = maxminddb.open_database(str(path), maxminddb.MODE_MEMORY)
    try:
        meta = reader.metadata()
        assert meta.database_type == "DBIP-Country-Lite" and meta.build_epoch == DECEMBER and meta.ip_version == 6
        assert reader.get("203.0.113.9")["country"]["iso_code"] == "NL"
        assert reader.get("198.51.100.1")["country"]["names"]["en"] == "United States"
        assert reader.get("198.51.100.200") is None  # only the lower /25 is in the file
        assert reader.get("2001:db8:1::5")["country"]["iso_code"] == "DE"
        assert reader.get("192.0.2.1") == {"continent": {"code": "EU", "names": {"en": "Europe"}}}
        assert reader.get("203.0.114.1") is None
        record, prefix = reader.get_with_prefix_len("203.0.113.200")
        assert prefix == 24 and record["country"]["is_in_european_union"] is True
    finally:
        reader.close()


@needs_maxminddb
def test_nested_networks_keep_the_wider_answer(tmp_path):
    path = write_mmdb(
        tmp_path / "n.mmdb",
        {"198.51.100.0/24": {"n": "wide"}, "198.51.100.128/25": {"n": "narrow"}},
        database_type="Test",
        build_epoch=NOVEMBER,
    )
    reader = maxminddb.open_database(str(path), maxminddb.MODE_MEMORY)
    try:
        assert reader.get("198.51.100.1") == {"n": "wide"}
        assert reader.get("198.51.100.200") == {"n": "narrow"}
    finally:
        reader.close()


@needs_maxminddb
def test_large_strings_and_maps_use_long_sizes(tmp_path):
    long_text = "x" * 400
    many = {f"k{i}": U16(i) for i in range(40)}
    path = write_mmdb(tmp_path / "l.mmdb", {"203.0.113.0/24": {"t": long_text, "m": many}}, database_type="Test", build_epoch=NOVEMBER)
    reader = maxminddb.open_database(str(path), maxminddb.MODE_MEMORY)
    try:
        got = reader.get("203.0.113.1")
        assert got["t"] == long_text and got["m"]["k39"] == 39
    finally:
        reader.close()
