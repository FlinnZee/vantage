"""WhoisXML API: a domain's current WHOIS record, and its past WHOIS records (earlier
registrants, registrars and contact details). Contact details behind a privacy service are
reported as hidden, never as a person. Free plans come with a small balance of lookups, so a
search spends at most a few of each."""
from __future__ import annotations

import re
import time
from datetime import datetime, timezone
from typing import Any

import phonenumbers

from ...hosts import is_domain, is_registrable
from ...registry import Ctx, Result, SourceError, register
from ...types import Entity, Finding, TimePoint
from .._util import finding, iso_time, text_of
from ._common import Lookup, Quota, Service, count, tally

SVC = Service("whoisxml", "WhoisXML API", per=1, window=1.0, rate="one lookup a second")
SOURCE = "WhoisXML API"
WHOIS = "https://www.whoisxmlapi.com/whoisserver/WhoisService"
HISTORY = "https://whois-history.whoisxmlapi.com/api/v1"
BUDGET = 4.0
WHOIS_PER_RUN = 3
HISTORY_PER_RUN = 1
MAX_RECORDS = 100
MAX_PAST = 10
REFUSED = (
    "WhoisXML API refused the lookup: the key may be wrong, or the account may be out of credits. "
    "Check it in Settings > API keys."
)
_REDACTED = re.compile(
    r"redact|privacy|withheld|not disclosed|gdpr|masked|masking|whoisguard|by proxy|proxy service|"
    r"data protected|identity protect|on behalf of|anonymi[sz]ed|"
    r"private (?:registration|person|registrant|whois)|registration private",
    re.IGNORECASE,
)
# privacy services hand out forwarding addresses: never a person's own
_PRIVATE_MAIL = re.compile(r"privacy|proxy|redact|whoisguard|protect|anonymi|withheld|gdpr|masked", re.IGNORECASE)
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}")
_CONTACTS = (
    ("registrant", "registrant", "registrantContact"),
    ("administrative", "administrativeContact", "administrativeContact"),
    ("technical", "technicalContact", "technicalContact"),
)


def _apex(entity: Entity) -> bool:
    value = entity.value.strip().lower().rstrip(".")
    return is_domain(value) and is_registrable(value)


def whois_time(value: Any) -> str | None:
    """WhoisXML dates: ISO 8601, or "2015-03-02 10:20:30 UTC"."""
    text = text_of(value, 40)
    if not text:
        return None
    if text.upper().endswith(" UTC"):
        text = text[:-4].strip().replace(" ", "T") + "Z"
    return iso_time(text)


def redacted(*texts: str | None) -> bool:
    joined = " ".join(t for t in texts if t)
    return not joined or bool(_REDACTED.search(joined))


def clean_email(value: Any) -> str | None:
    text = text_of(value, 254)
    if not text or not _EMAIL.fullmatch(text) or _PRIVATE_MAIL.search(text):
        return None
    return text.lower()


def clean_phone(value: Any) -> str | None:
    """A WHOIS phone ("+1.4155550100") in E.164, when it is a possible number."""
    text = text_of(value, 40)
    if not text:
        return None
    text = re.sub(r"[\s.()-]", "", text)
    if not text.startswith("+"):
        return None
    try:
        number = phonenumbers.parse(text, None)
    except phonenumbers.NumberParseException:
        return None
    if not phonenumbers.is_possible_number(number):
        return None
    return phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164)


def contact(raw: Any) -> dict[str, str | None]:
    raw = raw if isinstance(raw, dict) else {}
    name, org = text_of(raw.get("name"), 120), text_of(raw.get("organization"), 120)
    hidden = redacted(name, org)
    return {
        "name": None if hidden else name,
        "org": None if hidden else org,
        "email": clean_email(raw.get("email")),
        "phone": clean_phone(raw.get("telephone")),
        "country": text_of(raw.get("country"), 80) or text_of(raw.get("countryCode"), 4),
        "place": None if hidden else ", ".join(p for p in (text_of(raw.get("city"), 80), text_of(raw.get("state"), 80)) if p) or None,
    }


def party(c: dict[str, str | None], role: str, *, confidence: str, method: str) -> Entity | None:
    """The person or organisation a contact names, or None when it is hidden."""
    shown = c["org"] or c["name"]
    if not shown:
        return None
    return Entity(
        type="org" if c["org"] else "person",
        value=shown,
        label=shown,
        props={"role": role, "country": c["country"], "place": c["place"]},
        confidence=confidence,  # type: ignore[arg-type]
        method=method,
    )


def _days_from_now(at: str, now: float) -> float:
    when = datetime.fromisoformat(at.replace("Z", "+00:00"))
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return (when.timestamp() - now) / 86400


# A registration runs ten years at most; an expiry date much further out is a broken record.
MAX_TERM_DAYS = 20 * 366


def not_ahead(at: str | None, now: float, days: float = 1.0) -> str | None:
    """at, unless it is more than days after now: a creation or update date in the future is a
    broken record (9999-12-31), not a domain registered today."""
    if not at:
        return None
    try:
        ahead = _days_from_now(at, now)
    except (ValueError, OverflowError, OSError):
        return None
    return None if ahead > days else at


def domain_findings(domain: str, registered: str | None, expires: str | None, now: float) -> list[Finding]:
    """Worded as the RDAP source words them, so two sources saying the same thing make one finding."""
    out = []
    if registered and len(registered) > 10 and -30 < _days_from_now(registered, now) <= 1:
        out.append(finding("Newly registered domain", f"{domain} was registered less than 30 days ago", "medium", SOURCE))
    if expires and len(expires) > 10:
        days = _days_from_now(expires, now)
        if days < 0:
            out.append(finding("Registration expired", f"{domain}'s registration has expired", "medium", SOURCE))
        elif days < 30:
            out.append(finding("Domain expires soon", f"{domain} expires in {int(days)} days", "low", SOURCE))
    return out


def _refusal(res_data: Any) -> str | None:
    msg = None
    if isinstance(res_data, dict):
        err = res_data.get("ErrorMessage") or res_data.get("error")
        msg = text_of(err.get("msg") or err.get("message"), 160) if isinstance(err, dict) else text_of(err, 160)
        msg = msg or text_of(res_data.get("messages"), 160)
    return msg


async def _get(ctx: Ctx, url: str, params: dict[str, str], quota: Quota) -> Any | None:
    assert ctx.key is not None
    lookup = Lookup(ctx, SVC, BUDGET, quota=quota)
    res = await lookup.get(url, params={"apiKey": ctx.key, **params})
    if res.status in (401, 403):
        raise SourceError(REFUSED)
    if res.status in (400, 422):
        return None
    data = lookup.json(res)
    if isinstance(data, dict) and (data.get("ErrorMessage") or (data.get("error") and not data.get("records"))):
        raise SourceError(f"WhoisXML API could not look this up ({_refusal(data) or 'no reason given'})")
    return data


# ---------------------------------------------------------------- current record
def whois_result(entity: Entity, domain: str, record: dict[str, Any], now: float | None = None) -> Result:
    now = time.time() if now is None else now
    registry = record.get("registryData") if isinstance(record.get("registryData"), dict) else {}

    def pick(field: str) -> Any:
        return record.get(field) or registry.get(field)

    registered = not_ahead(whois_time(pick("createdDate")), now)
    updated = not_ahead(whois_time(pick("updatedDate")), now)
    expires = not_ahead(whois_time(pick("expiresDate")), now, MAX_TERM_DAYS)
    times = [
        TimePoint(label, at)
        for label, at in (("Domain registered", registered), ("Domain expires", expires), ("Registration updated", updated))
        if at
    ]
    contacts = {role: contact(record.get(field) or registry.get(field)) for role, field, _ in _CONTACTS}
    registrant = contacts["registrant"]
    if not (registered or expires or pick("registrarName") or any(c["org"] or c["name"] or c["email"] for c in contacts.values())):
        return Result(note="WhoisXML API has no WHOIS data for this domain")
    findings = domain_findings(domain, registered, expires, now)
    if not (registrant["org"] or registrant["name"]):
        findings.append(finding("Registrant hidden", "the owner's details are redacted or behind a privacy service", "info", SOURCE))
    servers = (pick("nameServers") or {}).get("hostNames") if isinstance(pick("nameServers"), dict) else None
    age = tally(record.get("estimatedDomainAge"))
    out = Result()
    out.annotate(
        entity,
        times=times,
        findings=findings,
        props={
            "registrar": text_of(pick("registrarName"), 120),
            "whois_status": text_of(pick("status"), 200),
            "whois_name_servers": ", ".join(str(s).lower() for s in (servers or [])[:6] if isinstance(s, str)),
            "domain_age": f"{count(age)} days" if age else None,
        },
    )
    registrar = text_of(pick("registrarName"), 120)
    if registrar:
        out.link(
            entity,
            Entity(
                type="org",
                value=registrar,
                label=registrar,
                props={"role": "registrar", "iana_id": text_of(pick("registrarIANAID"), 20)},
                confidence="confirmed",
                method="WHOIS registrar record (WhoisXML API)",
            ),
            "registrar",
        )
    owner = party(registrant, "registrant", confidence="confirmed", method="WHOIS registrant record (WhoisXML API)")
    if owner is not None:
        out.link(entity, owner, "registrant")
    emails: dict[str, str] = {}
    phones: dict[str, str] = {}
    for role, _, _ in _CONTACTS:
        c = contacts[role]
        if c["email"] and c["email"] not in emails:
            emails[c["email"]] = role
        if c["phone"] and c["phone"] not in phones:
            phones[c["phone"]] = role
    for address, role in emails.items():
        out.link(
            entity,
            Entity(type="email", value=address, label=address, confidence="confirmed", method=f"WHOIS {role} contact (WhoisXML API)"),
            f"{role} email",
        )
    for number, role in phones.items():
        out.link(
            entity,
            Entity(type="phone", value=number, label=number, confidence="confirmed", method=f"WHOIS {role} contact (WhoisXML API)"),
            f"{role} phone",
        )
    return out


@register(
    "whoisxml",
    "WhoisXML WHOIS",
    {"domain"},
    "Current WHOIS record: registrar, key dates and the registrant's contact details when they are public",
    when=_apex,
    budget=BUDGET,
    needs_key="whoisxml",
)
async def whoisxml(entity: Entity, ctx: Ctx) -> Result:
    domain = entity.value.strip().lower().rstrip(".")
    quota = Quota("whoisxml", WHOIS_PER_RUN, "domain", "domains")
    data = await _get(ctx, WHOIS, {"domainName": domain, "outputFormat": "JSON"}, quota)
    record = data.get("WhoisRecord") if isinstance(data, dict) else None
    if not isinstance(record, dict):
        return Result()
    return whois_result(entity, domain, record)


# ---------------------------------------------------------------- history
class _Seen:
    """Something that appears in several past records, with the first and last record date."""

    def __init__(self) -> None:
        self.first: str | None = None
        self.last: str | None = None
        self.role = ""

    def saw(self, at: str | None, role: str) -> None:
        self.role = self.role or role
        if at and (self.first is None or at < self.first):
            self.first = at
        if at and (self.last is None or at > self.last):
            self.last = at

    def times(self, domain: str) -> list[TimePoint]:
        out = []
        if self.first:
            out.append(TimePoint(f"First in WHOIS for {domain}", self.first))
        if self.last and self.last != self.first:
            out.append(TimePoint(f"Last in WHOIS for {domain}", self.last))
        return out


def history_result(entity: Entity, domain: str, data: dict[str, Any], now: float | None = None) -> Result:
    now = time.time() if now is None else now
    records = [r for r in data.get("records") or [] if isinstance(r, dict)][:MAX_RECORDS]
    parties: dict[tuple[str, str], tuple[dict[str, str | None], _Seen]] = {}
    registrars: dict[str, _Seen] = {}
    emails: dict[str, _Seen] = {}
    phones: dict[str, _Seen] = {}
    dates = []
    for record in records:
        audit = record.get("audit") if isinstance(record.get("audit"), dict) else {}
        at = not_ahead(
            whois_time(audit.get("createdDate")) or whois_time(record.get("updatedDateISO8601")) or whois_time(record.get("createdDateISO8601")),
            now,
        )
        if at:
            dates.append(at)
        registrar = text_of(record.get("registrarName"), 120)
        if registrar:
            registrars.setdefault(registrar, _Seen()).saw(at, "registrar")
        for role, _, field in _CONTACTS:
            c = contact(record.get(field))
            shown = c["org"] or c["name"]
            if shown:
                kind = "org" if c["org"] else "person"
                entry = parties.setdefault((kind, shown.lower()), (c, _Seen()))
                entry[1].saw(at, role)
            if c["email"]:
                emails.setdefault(c["email"], _Seen()).saw(at, role)
            if c["phone"]:
                phones.setdefault(c["phone"], _Seen()).saw(at, role)

    out = Result()
    total = tally(data.get("recordsCount")) or len(records)
    earliest = min(dates) if dates else None
    if total or earliest:
        out.annotate(
            entity,
            props={"whois_records": count(total) if total else None},
            times=[TimePoint("Earliest WHOIS record", earliest)] if earliest else [],
        )
    method = "past WHOIS record (WhoisXML API)"
    for c, seen in sorted(parties.values(), key=lambda entry: entry[1].last or "", reverse=True)[:MAX_PAST]:
        found = party(c, f"past {seen.role}", confidence="likely", method=method)
        if found is not None:
            found.times = seen.times(domain)
            out.link(entity, found, f"past {seen.role}")
    for name, seen in sorted(registrars.items(), key=lambda kv: kv[1].last or "", reverse=True)[:MAX_PAST]:
        out.link(
            entity,
            Entity(type="org", value=name, label=name, props={"role": "registrar"}, confidence="likely", method=method, times=seen.times(domain)),
            "past registrar",
        )
    for address, seen in sorted(emails.items(), key=lambda kv: kv[1].last or "", reverse=True)[:MAX_PAST]:
        out.link(
            entity,
            Entity(type="email", value=address, label=address, confidence="likely", method=method, times=seen.times(domain)),
            f"past {seen.role} email",
        )
    for number, seen in sorted(phones.items(), key=lambda kv: kv[1].last or "", reverse=True)[:MAX_PAST]:
        out.link(
            entity,
            Entity(type="phone", value=number, label=number, confidence="likely", method=method, times=seen.times(domain)),
            f"past {seen.role} phone",
        )
    if total > len(records):
        out.note = f"Read the first {len(records)} of {count(total)} past records"
    return out


@register(
    "whoisxml_history",
    "WhoisXML WHOIS history",
    {"domain"},
    "Past WHOIS records: earlier registrants, registrars and contact details, with when each was on record",
    when=_apex,
    budget=BUDGET,
    needs_key="whoisxml",
    paid=True,
)
async def whoisxml_history(entity: Entity, ctx: Ctx) -> Result:
    domain = entity.value.strip().lower().rstrip(".")
    quota = Quota("whoisxml_history", HISTORY_PER_RUN, "domain", "domains")
    data = await _get(ctx, HISTORY, {"domainName": domain, "mode": "purchase"}, quota)
    if not isinstance(data, dict):
        return Result()
    return history_result(entity, domain, data)
