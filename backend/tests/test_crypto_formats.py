"""Crypto address formats: which chain an address belongs to, checksums, and which source takes it.

Every address here is made up: built from repeated bytes with the chain's own encoding, so it
has a valid checksum and belongs to nobody. The other test_crypto*.py files import them.
"""
from decimal import Decimal

import pytest
from conftest import ent

from engine import detect
from engine.registry import REGISTRY
from engine.transforms import chain_common as cc


def _b58check(version: int, fill: int) -> str:
    return cc.b58check_encode(bytes([version]) + bytes([fill]) * 20)


# fictional addresses, one or more per chain
BTC = _b58check(0x00, 0x11)
BTC_P2SH = _b58check(0x05, 0x12)
BTC_SEGWIT = cc.segwit_encode("bc", 0, bytes([0x13]) * 20)
BTC_TAPROOT = cc.segwit_encode("bc", 1, bytes([0x14]) * 32)
BTC_OTHERS = [_b58check(0x00, 0x20 + i) for i in range(12)]
LTC = _b58check(0x30, 0x31)
LTC_P2SH = _b58check(0x32, 0x32)
LTC_SEGWIT = cc.segwit_encode("ltc", 0, bytes([0x33]) * 20)
LTC_OTHER = _b58check(0x30, 0x34)
DOGE = _b58check(0x1E, 0x41)
DOGE_P2SH = _b58check(0x16, 0x42)
DOGE_OTHER = _b58check(0x1E, 0x43)
TRON = _b58check(0x41, 0x51)
TRON_OTHER = _b58check(0x41, 0x52)
TRON_HEX = "41" + "51" * 20
TRON_OTHER_HEX = "41" + "52" * 20
SOL = cc.b58encode(bytes([0x61]) * 32)
SOL_OTHER = cc.b58encode(bytes([0x62]) * 32)
ETH = "0x" + "ab" * 20
ETH_OTHER = "0x" + "cd" * 20

SAMPLES = {
    "bitcoin": [BTC, BTC_P2SH, BTC_SEGWIT, BTC_TAPROOT, BTC_SEGWIT.upper()],
    "litecoin": [LTC, LTC_P2SH, LTC_SEGWIT],
    "dogecoin": [DOGE, DOGE_P2SH],
    "tron": [TRON],
    "solana": [SOL, "1" * 32],
    "ethereum": [ETH, "0x" + "AB" * 20],
}


def typo(address: str) -> str:
    """The address with one character changed (to another valid character of its alphabet)."""
    i = len(address) // 2
    alphabet = cc.B58_ALPHABET if not address.lower().startswith(("bc1", "ltc1")) else "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
    swap = next(c for c in alphabet if c != address[i])
    return address[:i] + swap + address[i + 1 :]


@pytest.mark.parametrize("chain, address", [(c, a) for c, many in SAMPLES.items() for a in many])
def test_each_chain_is_recognised_and_valid(chain, address):
    assert cc.chain_of(address) == chain
    assert cc.address_problem(chain, address) is None


@pytest.mark.parametrize("address", [BTC, BTC_SEGWIT, LTC, LTC_SEGWIT, DOGE, TRON])
def test_a_typo_keeps_the_chain_and_fails_the_checksum(address):
    bad = typo(address)
    chain = cc.chain_of(address)
    assert cc.chain_of(bad) == chain
    assert "checksum does not match" in (cc.address_problem(chain, bad) or "")


@pytest.mark.parametrize(
    "value",
    ["octocat", "daniel-hart", "example.com", "daniel-hart.eth", "203.0.113.7", "", "0x123", "bc1", "q" * 30,
     cc.b58check_encode(bytes([0x4C]) + bytes(20))],  # a Dash address: a real format Vantage does not read
)
def test_other_values_are_not_addresses(value):
    assert cc.chain_of(value) is None


def test_mixed_case_bech32_is_rejected():
    mixed = BTC_SEGWIT[:10] + BTC_SEGWIT[10:].upper()
    assert not cc.segwit_valid(mixed)
    assert cc.chain_of(mixed) is None


def test_wrong_version_is_reported():
    assert cc.address_problem("dogecoin", LTC) == "This is not a Dogecoin address."
    assert cc.address_problem("solana", "1" * 31) == "This is not a valid Solana address."


def test_base58_and_tron_hex_round_trip():
    payload = bytes([0, 0, 7, 255])
    assert cc.b58decode(cc.b58encode(payload)) == payload
    assert cc.b58encode(payload).startswith("11")
    assert cc.tron_hex_to_base58(TRON_HEX) == TRON
    assert cc.tron_hex_to_base58("0x" + "51" * 20) == TRON
    assert cc.tron_hex_to_base58("42" + "51" * 20) is None
    assert cc.b58check_payload(TRON) == bytes.fromhex(TRON_HEX)


def test_lookup_form_lowercases_bech32_only():
    assert cc.lookup_form(BTC_SEGWIT.upper()) == BTC_SEGWIT
    assert cc.lookup_form(f" {TRON} ") == TRON


@pytest.mark.parametrize(
    "base, decimals, unit, text",
    [(150_000_000, 8, "BTC", "1.5 BTC"), (0, 8, "LTC", "0 LTC"), (1, 8, "DOGE", "0.00000001 DOGE"),
     (2_500_000, 6, "USDT", "2.5 USDT"), ("1000000000", 9, "SOL", "1 SOL"), (None, 8, "BTC", None)],
)
def test_amounts_are_exact(base, decimals, unit, text):
    assert cc.amount_text(cc.units(base, decimals), unit) == text


def test_amount_text_takes_floats_and_decimals():
    assert cc.amount_text(Decimal("12.3400"), "TRX") == "12.34 TRX"
    assert cc.amount_text(0.1, "ETH") == "0.1 ETH"


def test_each_source_takes_its_own_chain():
    expected = {
        "crypto": {"bitcoin", "ethereum"},
        "bitcoin_txs": {"bitcoin"},
        "litecoin": {"litecoin"},
        "dogecoin": {"dogecoin"},
        "tron": {"tron"},
        "ens": {"ethereum"},
        "crypto_tags": set(SAMPLES),
    }
    for sid, chains in expected.items():
        t = REGISTRY[sid]
        for chain, many in SAMPLES.items():
            assert t.applies_to(ent("crypto", many[0])) == (chain in chains), (sid, chain)


def test_new_sources_are_registered_with_plain_descriptions():
    for sid in ("bitcoin_txs", "litecoin", "dogecoin", "tron", "ens", "crypto_tags"):
        t = REGISTRY[sid]
        assert t.needs_key is None and not t.active
        assert t.network == (sid != "crypto_tags")
        assert 20 < len(t.description) < 160 and not t.description.endswith(".")


def test_everything_the_search_box_takes_has_a_source():
    """detect.py decides what can be searched; every crypto value it takes must reach a source.
    (The reverse is not true yet: detect.py still takes Bitcoin and Ethereum only.)"""
    for many in SAMPLES.values():
        for address in many:
            if detect.validate("crypto", address) is None:
                assert cc.chain_of(address) is not None, address
