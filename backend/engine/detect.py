"""Input detection and validation. Mirrors src/lib/detect.ts.

Every pattern is anchored, uses bounded repetition and runs on input that has
already been capped at MAX_INPUT characters, so none of them can backtrack
badly. fullmatch() is used instead of ^...$ because Python's $ also matches
before a trailing newline.
"""
from __future__ import annotations

import ipaddress
import re

from .ids import js_trim
from .types import asn_value, hash_algorithm

MAX_INPUT = 256

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}")
_IPV4 = re.compile(r"(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}")
_IPV6 = re.compile(r"(?=[^:]{0,39}:)[0-9a-fA-F:]{2,39}")
_PHONE = re.compile(r"\+[0-9][0-9\s().-]{6,18}")
_PHONE_LOOSE = re.compile(r"\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}")
_ETH = re.compile(r"0x[a-fA-F0-9]{40}")
_BECH32_BTC = re.compile(r"bc1[a-z0-9]{25,62}")
_DISCORD = re.compile(r"[0-9]{17,20}")
_DOMAIN = re.compile(r"(?=.{4,253}\Z)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){1,126}[a-z]{2,24}", re.IGNORECASE)
# \p{L} is not available in the re module; [^\W\d_] is "a Unicode letter" for practical purposes.
_WORD = r"[^\W\d_](?:[^\W\d_]|['’.-]){1,63}"
_NAME = re.compile(rf"{_WORD}(?:\s{{1,8}}{_WORD}){{1,3}}")
_USERNAME = re.compile(r"@?[A-Za-z0-9._-]{2,40}")
# An AS number is only recognised by itself when written the way registries write it, with a
# capital AS or ASN in front ("AS64500", "AS 64500", "ASN64500"), so handles such as "as2020"
# or "asn1" stay usernames. Picking the AS number kind by hand takes any case and bare digits.
_ASN_WRITTEN = re.compile(r"(?:AS|ASN) ?[0-9]{1,10}")

# Common endings that are also TLDs, so `john.doe` reads as a handle, not a domain.
_HANDLE_TAILS = frozenset({"doe", "dev", "me", "io", "jr", "sr", "x", "js", "py"})


def _is_ip(v: str) -> bool:
    return bool(_IPV4.fullmatch(v) or _IPV6.fullmatch(v))


# Supported chains, for messages. The address rules themselves (shapes, base58check and bech32
# checksums, version bytes) live in engine/transforms/chain_common.py, which the crypto sources
# use too; src/lib/detect.ts mirrors them.
CHAIN_NAMES = ("Bitcoin", "Ethereum", "Litecoin", "Dogecoin", "TRON", "Solana")
NOT_AN_ADDRESS = "That is not an address Vantage can look up. It reads Bitcoin, Ethereum, Litecoin, Dogecoin, TRON and Solana addresses."
# Base58 addresses (Bitcoin's 1... and 3..., Litecoin, Dogecoin, TRON) share their first letters
# and length with long handles such as "MarketingTeamSupportCenterNews" or
# "3DPrintingEnthusiastFromUK", so typed with "auto" they only count when their checksum matches:
# a 1 in 4 billion chance for a handle. Ethereum (0x and 40 hex digits) and lower-case bech32
# (bc1...) look like no handle, so their shape is enough and a mistyped one is still read as an
# address, with its checksum reported.


def _chains():  # type: ignore[no-untyped-def]
    # imported on first use: the transforms package imports this module while it loads
    from .transforms import chain_common

    return chain_common


def chain_of(v: str) -> str | None:
    """The chain an address is written for ("bitcoin", "ethereum", "litecoin", "dogecoin",
    "tron" or "solana"), by its shape; the checksum is not looked at."""
    v = js_trim(v)
    # chain_common strips Python whitespace, which takes more characters off the ends (\x1c to
    # \x1f, \x85) than the UI's trim(): such text is not an address on either side
    if len(v) > MAX_INPUT or v != v.strip():
        return None
    return _chains().chain_of(v)


def _solana_auto(v: str) -> bool:
    # Solana addresses carry no checksum. Typed with "auto", only the form nearly every one has:
    # 43 or 44 characters (longer than any platform's usernames) that decode to exactly 32
    # bytes, mixing capitals, small letters and digits the way random base58 does.
    if len(v) not in (43, 44) or not (any(c.isupper() for c in v) and any(c.islower() for c in v)):
        return False
    if not any(c.isdigit() for c in v):
        return False
    raw = _chains().b58decode(v)
    return raw is not None and len(raw) == 32


def _is_crypto(v: str) -> bool:
    """Read as a crypto address when typed with "auto"."""
    if _ETH.fullmatch(v) or _BECH32_BTC.fullmatch(v):
        return True
    if not 25 <= len(v) <= 90:
        return False
    chain = chain_of(v)
    if chain == "solana":
        return _solana_auto(v)
    # base58 addresses, and bech32 written in capitals (BC1Q...) or for Litecoin
    return chain is not None and _chains().address_problem(chain, v) is None


def crypto_problem(v: str) -> str | None:
    """Why v cannot be looked up as an address of a supported chain, or None. With the kind
    picked by hand any chain's shape is taken; a checksum that does not match says so."""
    chain = chain_of(v)
    if chain is None:
        return NOT_AN_ADDRESS
    return _chains().address_problem(chain, v)


def detect_kind(raw: str) -> str:
    v = js_trim(raw)
    if not v or len(v) > MAX_INPUT:
        return "username"
    # Hashes first: a 32-character hex string can also pass the legacy Bitcoin address pattern.
    # Only MD5, SHA-1 and SHA-256 digests are searchable (see engine.types.hash_algorithm).
    if hash_algorithm(v):
        return "hash"
    if _ASN_WRITTEN.fullmatch(v) and asn_value(v):
        return "asn"
    if _EMAIL.fullmatch(v):
        return "email"
    if _is_ip(v):
        return "ip"
    if _is_crypto(v):
        return "crypto"
    if _DISCORD.fullmatch(v):
        return "discord"
    if _PHONE.fullmatch(v) or _PHONE_LOOSE.fullmatch(v):
        return "phone"
    if _DOMAIN.fullmatch(v):
        parts = v.split(".")
        if parts[-1].lower() not in _HANDLE_TAILS or len(parts) > 2:
            return "domain"
    if _NAME.fullmatch(v):
        return "name"
    return "username"


def validate(kind: str, raw: str) -> str | None:
    """None when the value is acceptable for the kind, otherwise a reason a person can read."""
    v = js_trim(raw)
    if not v:
        return "Type something to search for."
    if len(v) > MAX_INPUT:
        return "That is longer than any identifier Vantage can look up."
    if kind == "email":
        return None if _EMAIL.fullmatch(v) else "That does not look like an email address."
    if kind == "ip":
        return None if _valid_ip(v) else "That is not a valid IPv4 or IPv6 address."
    if kind == "domain":
        return None if _DOMAIN.fullmatch(v) else "That is not a valid domain name."
    if kind == "crypto":
        return crypto_problem(v)
    if kind == "discord":
        return None if _DISCORD.fullmatch(v) else "A Discord ID is 17 to 20 digits."
    if kind == "phone":
        digits = re.sub(r"[^0-9]", "", v)
        return None if len(digits) >= 7 else "A phone number needs at least 7 digits."
    if kind == "username":
        if not _USERNAME.fullmatch(v) or not re.search(r"[A-Za-z0-9]", v):
            return "Usernames can use letters, numbers, dot, dash and underscore."
        return None
    if kind == "name":
        return None if len(v.split()) >= 2 else "Type a first and last name."
    if kind == "asn":
        return None if asn_value(v, bare=True) else "That is not an AS number. It looks like AS64500."
    if kind == "hash":
        return None if hash_algorithm(v) else "A hash here is an MD5, SHA-1 or SHA-256 digest: 32, 40 or 64 hex characters."
    return None


def _valid_ip(v: str) -> bool:
    # ipaddress accepts an IPv6 zone ("fe80::1%eth0") whose text can hold almost
    # anything, including "?" and "#", and the address ends up in lookup URLs.
    # A zone is meaningless for a public address anyway.
    if "%" in v:
        return False
    try:
        ipaddress.ip_address(v)
    except ValueError:
        return False
    return True


def canonical_value(kind: str, raw: str) -> str:
    """The value as the seed entity should carry it. Assumes validate() passed."""
    v = js_trim(raw)
    if kind == "username":
        return v.lstrip("@")
    if kind in ("email", "domain"):
        return v.lower().rstrip(".")
    if kind == "ip":
        return str(ipaddress.ip_address(v))
    if kind == "name":
        return " ".join(v.split())
    if kind == "asn":
        return asn_value(v, bare=True) or v
    if kind == "hash":
        return v.lower()
    return v
