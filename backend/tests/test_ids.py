"""Ids must match src/lib/ids.ts exactly, so the board merges what the backend sends.

Expected values below were worked out by hand from the TypeScript:
  email/domain/username/discord: trim().toLowerCase()
  phone: trim().replace(/[^\\d+]/g, "")
  everything else: trim().toLowerCase().replace(/\\s+/g, " ")
"""
import pytest

from engine.ids import edge_id, entity_id, norm_value


@pytest.mark.parametrize(
    "type_, value, expected",
    [
        ("email", "  Nadia@Example.COM ", "email:nadia@example.com"),
        ("domain", "Example.com", "domain:example.com"),
        ("username", "JohnDoe", "username:johndoe"),
        ("discord", " 123456789012345678 ", "discord:123456789012345678"),
        ("phone", "+94 (77) 123-4567", "phone:+94771234567"),
        # JS \d is ASCII only, so Arabic-Indic digits are dropped, not kept
        ("phone", "+٩٤ 77", "phone:+77"),
        ("name", "  John   DOE ", "name:john doe"),
        # NBSP is whitespace for JS \s and trim()
        ("name", "John\u00a0Doe", "name:john doe"),
        # U+0085 is whitespace for Python but not for JS: it must be kept
        ("name", "John\u0085Doe", "name:john\u0085doe"),
        # JS trim() removes a BOM; Python's str.strip() would not
        ("username", "\ufeffbob", "username:bob"),
        ("account", "https://GitHub.com/Torvalds", "account:https://github.com/torvalds"),
        ("location", "Berlin,\n  Germany", "location:berlin, germany"),
        ("name", "Straße", "name:straße"),
        # no whitespace collapsing for the lower-only types
        ("username", "a  b", "username:a  b"),
    ],
)
def test_entity_id_matches_frontend(type_, value, expected):
    assert entity_id(type_, value) == expected


def test_norm_value_and_edge_id():
    assert norm_value("email", " X@Y.io ") == "x@y.io"
    assert edge_id("email:a@b.co", "breach:adobe") == "email:a@b.co>breach:adobe"
