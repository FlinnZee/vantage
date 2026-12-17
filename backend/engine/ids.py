"""Deterministic ids, normalised exactly like src/lib/ids.ts.

The board merges results by id, so a value found by two sources (or found here
and typed by hand in the UI) has to produce the same id on both sides. Python's
str.strip() and the re module's \\s/\\d are Unicode-aware in ways JavaScript's
are not, so the character sets below are spelled out explicitly.
"""
from __future__ import annotations

import re

# ECMAScript WhiteSpace + LineTerminator: what String.prototype.trim() removes
# and what /\s/ matches.
_JS_WHITESPACE = (
    "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680"
    "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)
_JS_WS_RUN = re.compile("[" + re.escape(_JS_WHITESPACE) + "]+")
# JavaScript's \d (without the u flag) is ASCII only.
_NOT_PHONE_CHAR = re.compile(r"[^0-9+]")

_LOWER_ONLY = frozenset({"email", "domain", "username", "discord"})


def js_trim(value: str) -> str:
    return value.strip(_JS_WHITESPACE)


def norm_value(entity_type: str, value: str) -> str:
    v = js_trim(value)
    if entity_type in _LOWER_ONLY:
        return v.lower()
    if entity_type == "phone":
        return _NOT_PHONE_CHAR.sub("", v)
    return _JS_WS_RUN.sub(" ", v.lower())


def entity_id(entity_type: str, value: str) -> str:
    return f"{entity_type}:{norm_value(entity_type, value)}"


def edge_id(source: str, target: str) -> str:
    return f"{source}>{target}"
