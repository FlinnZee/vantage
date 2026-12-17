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

MAX_INPUT = 256

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}")
_IPV4 = re.compile(r"(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}")
_IPV6 = re.compile(r"(?=[^:]{0,39}:)[0-9a-fA-F:]{2,39}")
_PHONE = re.compile(r"\+[0-9][0-9\s().-]{6,18}")
_PHONE_LOOSE = re.compile(r"\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}")
_ETH = re.compile(r"0x[a-fA-F0-9]{40}")
_BTC = re.compile(r"[13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[a-z0-9]{25,62}")
_DISCORD = re.compile(r"[0-9]{17,20}")
_DOMAIN = re.compile(r"(?=.{4,253}\Z)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){1,126}[a-z]{2,24}", re.IGNORECASE)
# \p{L} is not available in the re module; [^\W\d_] is "a Unicode letter" for practical purposes.
_WORD = r"[^\W\d_](?:[^\W\d_]|['’.-]){1,63}"
_NAME = re.compile(rf"{_WORD}(?:\s{{1,8}}{_WORD}){{1,3}}")
_USERNAME = re.compile(r"@?[A-Za-z0-9._-]{2,40}")

# Common endings that are also TLDs, so `john.doe` reads as a handle, not a domain.
_HANDLE_TAILS = frozenset({"doe", "dev", "me", "io", "jr", "sr", "x", "js", "py"})


def _is_ip(v: str) -> bool:
    return bool(_IPV4.fullmatch(v) or _IPV6.fullmatch(v))


def _is_crypto(v: str) -> bool:
    return bool(_ETH.fullmatch(v) or _BTC.fullmatch(v))


def detect_kind(raw: str) -> str:
    v = js_trim(raw)
    if not v or len(v) > MAX_INPUT:
        return "username"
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
        return None if _is_crypto(v) else "Only Bitcoin and Ethereum addresses are supported."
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
    return v
