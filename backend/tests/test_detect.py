import time

import pytest

from engine.detect import MAX_INPUT, canonical_value, detect_kind, validate


@pytest.mark.parametrize(
    "value, kind",
    [
        ("john.doe", "username"),
        ("john.dev", "username"),
        ("example.io", "username"),
        ("example.com", "domain"),
        ("blog.example.io", "domain"),
        ("alice@example.com", "email"),
        ("8.8.8.8", "ip"),
        ("2001:db8::1", "ip"),
        ("0x" + "ab" * 20, "crypto"),
        ("1BoatSLRHtKNngkdXEeobR76b53LETtpyT", "crypto"),
        ("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", "crypto"),
        ("175928847299117063", "discord"),
        ("+94 77 123 4567", "phone"),
        ("(555) 123-4567", "phone"),
        ("John Doe", "name"),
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
    assert canonical_value("email", "Alice@Example.com") == "alice@example.com"
    assert canonical_value("ip", "2001:0db8::0001") == "2001:db8::1"
    assert canonical_value("name", "John    Doe") == "John Doe"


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
