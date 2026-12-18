"""numverify: whether a phone number is valid, with its carrier, line type and area.

Takes a numverify.com access key, or a key for Number Verification from the apilayer.com
marketplace (the same service under apilayer's newer API). Vantage only talks to either
over HTTPS: a plan that does not offer HTTPS is reported as such, never worked around.
"""
from __future__ import annotations

from typing import Any

import phonenumbers

from ...registry import Ctx, Result, SourceError, register
from ...types import Entity
from .._util import finding, text_of
from ._common import Lookup, Quota, Service, whole


SVC = Service("numverify", "numverify", per=1, window=1.0, rate="one lookup a second")
SOURCE = "numverify"
NUMVERIFY = "https://apilayer.net/api/validate"  # numverify.com keys, sent as access_key
MARKETPLACE = "https://api.apilayer.com/number_verification/validate"  # apilayer.com keys, sent as a header
BUDGET = 4.0
PER_RUN = 3
NO_HTTPS = (
    "This numverify plan does not answer over HTTPS, and Vantage never sends a key unencrypted. "
    "A key for Number Verification from the apilayer.com marketplace works over HTTPS."
)
LINE_TYPES = {
    "mobile": "mobile",
    "landline": "fixed line",
    "special_services": "special services",
    "toll_free": "toll free",
    "premium_rate": "premium rate",
    "satellite": "satellite",
    "paging": "pager",
    "voip": "VoIP",
}


def digits(value: str) -> str:
    """The number as numverify wants it: country code and number, digits only."""
    text = value.strip()
    if text.startswith("00"):
        text = "+" + text[2:]
    if not text.startswith("+"):
        raise SourceError("Add the country code, e.g. +94")
    try:
        number = phonenumbers.parse(text, None)
    except phonenumbers.NumberParseException:
        raise SourceError("numverify needs a full phone number with its country code") from None
    return phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164).lstrip("+")


def number_result(entity: Entity, data: dict[str, Any]) -> Result:
    out = Result()
    valid = data.get("valid")
    line = LINE_TYPES.get(str(data.get("line_type") or "").lower(), text_of(data.get("line_type"), 30))
    carrier = text_of(data.get("carrier"), 120)
    country = text_of(data.get("country_name"), 80)
    findings = []
    if valid is False:
        findings.append(finding("Not a valid number", "numverify says no line uses this number", "medium", SOURCE))
    if line == "VoIP":
        findings.append(finding("VoIP number", "internet numbers are easy to get and often used as throwaways", "medium", SOURCE))
    out.annotate(
        entity,
        findings=findings,
        props={
            "valid": "yes" if valid is True else ("no" if valid is False else None),
            "line_type": line,
            "carrier": carrier,
            "country": country,
            "area": text_of(data.get("location"), 80),
            "international": text_of(data.get("international_format"), 30),
        },
    )
    if carrier:
        out.link(
            entity,
            Entity(
                type="org",
                value=carrier,
                label=carrier,
                props={"line_type": line, "role": "carrier"},
                confidence="likely",
                method="carrier numverify gives for the number (it may have been ported since)",
            ),
            "carrier",
        )
    return out


async def _numverify(lookup: Lookup, key: str, number: str) -> dict[str, Any] | None:
    """The answer for a numverify.com key, or None when the key is not one (try the marketplace)."""
    res = await lookup.get(NUMVERIFY, params={"access_key": key, "number": number})
    if res.status in (401, 403):
        return None
    data = lookup.json(res)
    if not isinstance(data, dict):
        return {}
    if data.get("success") is not False:
        return data
    error = data.get("error") if isinstance(data.get("error"), dict) else {}
    code = whole(error.get("code"))
    kind = str(error.get("type") or "").lower()
    if code == 101 or "access_key" in kind:
        return None
    if code == 104 or "usage_limit" in kind:
        lookup.limited(message="numverify says this key's lookups for the month are used up", seconds=3600.0)
    if code == 106 or "rate_limit" in kind:
        lookup.limited()
    if code == 105 or "https" in kind:
        raise SourceError(NO_HTTPS)
    if code in (210, 211, 310) or "phone_number" in kind or "country" in kind:
        return {}
    raise SourceError(f"numverify could not check the number ({text_of(error.get('info'), 120) or kind or 'no reason given'})")


@register(
    "numverify",
    "numverify",
    {"phone"},
    "Whether the number is valid, with its carrier, line type and area",
    budget=BUDGET,
    needs_key="numverify",
)
async def numverify(entity: Entity, ctx: Ctx) -> Result:
    number = digits(entity.value)
    assert ctx.key is not None
    lookup = Lookup(ctx, SVC, BUDGET, requests=2, quota=Quota("numverify", PER_RUN, "number", "numbers"))
    data = await _numverify(lookup, ctx.key, number)
    if data is None:
        res = await lookup.get(MARKETPLACE, params={"number": number}, headers={"apikey": ctx.key})
        if res.status == 400:
            return Result()
        data = lookup.json(res)
    if not isinstance(data, dict) or not data or "valid" not in data:
        return Result()
    return number_result(entity, data)
