"""Phone numbers, parsed locally with Google's libphonenumber data. Nothing leaves the machine."""
from __future__ import annotations

import json
from functools import lru_cache

import phonenumbers
from phonenumbers import PhoneNumberType, carrier, geocoder, timezone

from ..registry import Ctx, Result, SourceError, register
from ..types import Entity, GeoPoint
from ._util import DATA_DIR, finding

SOURCE = "libphonenumber"

LINE_TYPES = {
    PhoneNumberType.MOBILE: "mobile",
    PhoneNumberType.FIXED_LINE: "fixed line",
    PhoneNumberType.FIXED_LINE_OR_MOBILE: "fixed line or mobile",
    PhoneNumberType.VOIP: "VoIP",
    PhoneNumberType.TOLL_FREE: "toll free",
    PhoneNumberType.PREMIUM_RATE: "premium rate",
    PhoneNumberType.SHARED_COST: "shared cost",
    PhoneNumberType.PERSONAL_NUMBER: "personal number",
    PhoneNumberType.PAGER: "pager",
    PhoneNumberType.UAN: "company number",
    PhoneNumberType.VOICEMAIL: "voicemail",
}


@lru_cache(maxsize=1)
def centroids() -> dict[str, dict]:
    return json.loads((DATA_DIR / "country_centroids.json").read_text(encoding="utf-8"))


def country_point(region: str | None) -> tuple[str | None, GeoPoint | None]:
    row = centroids().get((region or "").upper())
    if not row:
        return None, None
    name = str(row["name"])
    return name, GeoPoint(lat=float(row["lat"]), lon=float(row["lon"]), label=name, precision="country")


def parse_number(raw: str) -> phonenumbers.PhoneNumber:
    text = raw.strip()
    if text.startswith("00"):
        text = "+" + text[2:]
    if not text.startswith("+"):
        # Without a country code any guess (the old default was the US) would be a made-up result.
        raise SourceError("Add the country code, e.g. +94")
    try:
        return phonenumbers.parse(text, None)
    except phonenumbers.NumberParseException:
        raise SourceError("libphonenumber could not read that as a phone number") from None


def phone_result(entity: Entity, number: phonenumbers.PhoneNumber) -> Result:
    out = Result()
    region = phonenumbers.region_code_for_number(number)
    country, point = country_point(region)
    valid = phonenumbers.is_valid_number(number)
    line = LINE_TYPES.get(phonenumbers.number_type(number), "unknown")
    area = geocoder.description_for_number(number, "en") or None
    operator = carrier.name_for_number(number, "en") or None
    zones = [z for z in timezone.time_zones_for_number(number) if z != "Etc/Unknown"]

    findings = []
    if not valid:
        findings.append(finding("Not a valid number", f"the digits do not form a valid number for {country or 'its country code'}", "medium", SOURCE))
    if line == "VoIP":
        findings.append(finding("VoIP number", "internet numbers are easy to get and often used as throwaways", "medium", SOURCE))
    elif line in ("premium rate", "toll free", "shared cost"):
        findings.append(finding("Special rate number", line, "info", SOURCE))

    out.annotate(
        entity,
        props={
            "e164": phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164),
            "international": phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.INTERNATIONAL),
            "country": country,
            "area": area if area and area != country else None,
            "line_type": line,
            "carrier": operator,
            "time_zones": ", ".join(zones[:4]),
            "valid": "yes" if valid else "no",
        },
        geo=point,
        findings=findings,
    )
    if country and point:
        place = f"{area}, {country}" if area and area != country else country
        out.link(
            entity,
            Entity(
                type="location",
                value=place,
                label=place,
                props={"country_code": region},
                confidence="likely" if place != country else "confirmed",
                method="number prefix",
                geo=point,
            ),
            "registered in",
        )
    if operator:
        out.link(
            entity,
            Entity(
                type="org",
                value=operator,
                label=operator,
                props={"line_type": line, "role": "carrier"},
                confidence="likely",
                method="original carrier for the number range (the number may have been ported)",
            ),
            "carrier",
        )
    return out


@register(
    "phone",
    SOURCE,
    {"phone"},
    "Country, area, line type, original carrier and time zone from the number itself (offline)",
    network=False,
)
async def phone(entity: Entity, ctx: Ctx) -> Result:
    return phone_result(entity, parse_number(entity.value))
