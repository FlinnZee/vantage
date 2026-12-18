import time

import pytest

from engine.detect import MAX_INPUT, canonical_value, chain_of, detect_kind, validate


@pytest.mark.parametrize(
    "value, kind",
    [
        ("john.doe", "username"),
        ("john.dev", "username"),
        ("example.io", "username"),
        ("example.com", "domain"),
        ("blog.example.io", "domain"),
        ("nadia@example.com", "email"),
        ("8.8.8.8", "ip"),
        ("2001:db8::1", "ip"),
        ("0x" + "ab" * 20, "crypto"),
        ("1BoatSLRHtKNngkdXEeobR76b53LETtpyT", "crypto"),
        ("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", "crypto"),
        ("175928847299117063", "discord"),
        ("+94 77 123 4567", "phone"),
        ("(555) 123-4567", "phone"),
        ("Mira Lind", "name"),
        ("José Álvarez", "name"),
        ("johndoe", "username"),
        ("@johndoe", "username"),
        ("", "username"),
    ],
)
def test_detect_kind_matches_frontend(value, kind):
    assert detect_kind(value) == kind


def test_validation_messages():
    assert validate("email", "nope") == "That does not look like an email address."
    assert validate("ip", "999.1.1.1") == "That is not a valid IPv4 or IPv6 address."
    assert validate("username", "...") is not None
    assert validate("username", "john.doe") is None
    assert validate("name", "Madonna") == "Type a first and last name."
    assert validate("phone", "+1 23") == "A phone number needs at least 7 digits."
    assert validate("email", "a" * (MAX_INPUT + 1)) == "That is longer than any identifier Vantage can look up."
    assert validate("username", "   ") == "Type something to search for."


def test_canonical_values():
    assert canonical_value("username", "@johndoe") == "johndoe"
    assert canonical_value("email", "Nadia@Example.com") == "nadia@example.com"
    assert canonical_value("ip", "2001:0db8::0001") == "2001:db8::1"
    assert canonical_value("name", "Mira    Lind") == "Mira Lind"


@pytest.mark.parametrize(
    "value",
    [
        "a." * 128,
        "a" * 64 + "@" + "a." * 95,
        "1" * 256,
        "John " * 51,
        "-" * 256,
        "a" * 63 + "-" + "a." * 96,
        ("ab" * 30 + ".") * 4,
        "x'" * 128,
        "+1" + " (" * 127,
    ],
)
def test_detection_is_fast_on_hostile_input(value):
    started = time.perf_counter()
    for _ in range(20):
        detect_kind(value)
        for kind in ("email", "domain", "name", "username", "phone", "ip", "crypto", "discord"):
            validate(kind, value)
    assert time.perf_counter() - started < 1.0


@pytest.mark.parametrize("value", ["2606:4700::1%eth0", "2606:4700::1%x?y#z", "fe80::1%25"])
def test_scoped_ipv6_is_not_a_valid_ip(value):
    # the zone text can hold "?" and "#", and the address is spliced into lookup URLs
    assert validate("ip", value) == "That is not a valid IPv4 or IPv6 address."
    assert detect_kind(value) != "ip"


# ---------------------------------------------------------------- crypto chains
from test_crypto_formats import BTC, BTC_SEGWIT, DOGE, LTC, LTC_P2SH, LTC_SEGWIT, SOL, TRON  # noqa: E402


def _typo(address: str) -> str:
    return address[:-1] + ("2" if address[-1] != "2" else "3")


@pytest.mark.parametrize("address", [BTC, BTC_SEGWIT, BTC_SEGWIT.upper(), LTC, LTC_P2SH, LTC_SEGWIT, DOGE, TRON, SOL])
def test_every_chain_is_detected_and_taken(address):
    assert detect_kind(address) == "crypto"
    assert validate("crypto", address) is None


@pytest.mark.parametrize(
    "handle",
    [
        "MyVeryLongUsernameWithoutZeros",
        "MarketingTeamSupportCenterNews",
        "DarkKnightReturnsAgainAndAgainXYZ1",
        "AmazingSpiderManFanAccountNumber12",
        "TronTheLegacyFanClubMembers12",
        "AbcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRST",  # 43 characters, 32 bytes, but no digit
    ],
)
def test_long_handles_stay_usernames(handle):
    assert detect_kind(handle) == "username"


@pytest.mark.parametrize("address, chain", [(LTC, "Litecoin"), (DOGE, "Dogecoin"), (TRON, "TRON"), (LTC_SEGWIT, "Litecoin")])
def test_a_mistyped_address_is_not_auto_detected_but_explained_when_picked(address, chain):
    typo = _typo(address)
    assert detect_kind(typo) == "username"
    assert validate("crypto", typo) == f"This is not a valid {chain} address: its checksum does not match. Check it for a typo."


def test_a_mistyped_base58_bitcoin_address_is_a_handle_unless_picked_by_hand():
    # 1... and 3... fit handles such as "3DPrintingEnthusiastFromUK" too, so only a matching
    # checksum makes them an address with "auto"; by hand the typo is reported
    assert detect_kind(BTC) == "crypto"
    assert detect_kind(_typo(BTC)) == "username"
    assert validate("crypto", _typo(BTC)).startswith("This is not a valid Bitcoin address")
    for handle in ("3DPrintingEnthusiastFromUK", "1MillionSubscribersSpecial", "3rdEyeVisionaryCreator2024"):
        assert detect_kind(handle) == "username", handle


def test_a_mistyped_bech32_address_is_still_read_as_one():
    typo = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5"  # BIP 173's example, last letter changed
    assert detect_kind(typo) == "crypto"
    assert validate("crypto", typo).startswith("This is not a valid Bitcoin address")


@pytest.mark.parametrize("edge", ["\x1c", "\x1f", "\x85"])
def test_characters_only_python_strips_keep_text_from_being_an_address(edge):
    # the UI's trim() leaves these on, so the engine must not take them off either
    for value in (edge + LTC, LTC + edge, edge + BTC):
        assert chain_of(value) is None
        assert detect_kind(value) != "crypto"
        assert validate("crypto", value).startswith("That is not an address")


def test_solana_is_only_auto_detected_in_its_usual_form():
    assert len(SOL) == 44 and detect_kind(SOL) == "crypto"
    assert validate("crypto", "1" * 32) is None  # the system program: by hand only
    assert detect_kind("1" * 44) == "username"


def test_crypto_messages():
    assert validate("crypto", "daniel-hart").startswith("That is not an address Vantage can look up.")
    assert "Litecoin, Dogecoin, TRON and Solana" in validate("crypto", "daniel-hart")
