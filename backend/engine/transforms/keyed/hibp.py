"""Have I Been Pwned: every breach and paste an email address appears in.

Only facts about each breach (its name, when it happened, how many accounts and what kinds
of data were in it) and about each paste (where and when) come back. No breached data and
no paste's content is ever fetched.
"""
from __future__ import annotations

import ipaddress
from typing import Any
from urllib.parse import quote, urlsplit

from ...hosts import http_url, is_domain, public_ip
from ...net import BadResponse, FetchError
from ...registry import Ctx, Result, SourceError, SourceLimited, register
from ...types import Entity, TimePoint
from .._util import finding, iso_time, text_of
from ..email import split_email
from ._common import Lookup, Service, count, day, plain_text, strings, tally


SVC = Service("hibp", "Have I Been Pwned", per=1, window=6.5, rate="10 lookups a minute on the smallest plan")
SOURCE = "Have I Been Pwned"
API = "https://haveibeenpwned.com/api/v3"
BUDGET = 6.0
MAX_BREACHES = 60
MAX_PASTES = 20

# How each paste site's pastes are addressed, by HIBP's Source name. Pastes on other sites
# are counted but not added, since their address cannot be written down reliably.
PASTE_URLS = {
    "pastebin": "https://pastebin.com/{id}",
    "slexy": "https://slexy.org/view/{id}",
    "ghostbin": "https://ghostbin.com/paste/{id}",
    "justpaste": "https://justpaste.it/{id}",
}


def _yes(value: Any) -> str | None:
    return "yes" if value is True else None


def breach_entity(row: dict[str, Any]) -> Entity | None:
    name = text_of(row.get("Name"), 120)
    if not name:
        return None
    title = text_of(row.get("Title"), 120) or name
    classes = [c.lower() for c in strings(row.get("DataClasses"), 40, 80)]
    breached = day(row.get("BreachDate"))
    added = day(row.get("AddedDate"))
    records = tally(row.get("PwnCount"))
    spam = row.get("IsSpamList") is True
    fabricated = row.get("IsFabricated") is True
    passwords = any("password" in c for c in classes)
    severity = "low" if spam or fabricated else ("high" if passwords or not classes else "medium")
    when = f" ({breached[:4]})" if breached else ""
    notes = [text for flag, text in ((spam, "a spam list"), (fabricated, "probably fabricated")) if flag]
    value = f"{title}{when}" + (f", {' and '.join(notes)}" if notes else "")
    return Entity(
        type="breach",
        value=name,
        label=title,
        props={
            "exposed": ", ".join(classes),
            "records": count(records) if records else None,
            "domain": text_of(row.get("Domain"), 120),
            "breached": breached,
            "added": added,
            "verified": "Yes" if row.get("IsVerified") is True else ("No" if row.get("IsVerified") is False else None),
            "sensitive": _yes(row.get("IsSensitive")),
            "fabricated": _yes(fabricated),
            "spam_list": _yes(spam),
            "malware": _yes(row.get("IsMalware")),
            "stealer_log": _yes(row.get("IsStealerLog")),
            "about": plain_text(row.get("Description")),
        },
        findings=[finding("Breached in", value, severity, SOURCE)],
        confidence="confirmed",
        method="Have I Been Pwned breach index",
        times=[TimePoint(f"{title} breach", breached)] if breached else [],
    )


# Names that never lead to a public site: a link to one opens something on the person's own network.
_LOCAL_SUFFIXES = ("localhost", "local", "internal", "lan", "intranet", "home.arpa")


def public_https(value: str) -> str | None:
    """value when it is an https URL of a public site (no user name, no private or local host).

    For "AdHocUrl" pastes, whose address HIBP passes on as it found it: Vantage never fetches
    a paste, but the board lets the person open one in their browser.
    """
    url = http_url(value)
    if url is None:
        return None
    try:
        parts = urlsplit(url)
        parts.port  # noqa: B018  raises ValueError for a port that is not a number
    except ValueError:
        return None
    if parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None:
        return None
    host = (parts.hostname or "").lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        return url if public_ip(host) is not None else None
    if not is_domain(host) or any(host == s or host.endswith("." + s) for s in _LOCAL_SUFFIXES):
        return None
    return url


def paste_entity(row: dict[str, Any]) -> Entity | None:
    site = text_of(row.get("Source"), 40)
    paste_id = text_of(row.get("Id"), 300)
    if not site or not paste_id:
        return None
    if site.lower() == "adhocurl":
        url = public_https(paste_id)
        site = "a web page"
    else:
        pattern = PASTE_URLS.get(site.lower())
        url = pattern.format(id=quote(paste_id, safe="")) if pattern else None
    if not url:
        return None
    title = text_of(row.get("Title"), 120)
    posted = iso_time(row.get("Date"))
    emails = tally(row.get("EmailCount"))
    return Entity(
        type="paste",
        value=url,
        label=title or f"Paste on {site}",
        props={
            "site": site,
            "title": title,
            "posted": posted[:10] if posted else None,
            "addresses_in_paste": count(emails) if emails else None,
        },
        findings=[finding("Address in a paste", f"seen in a paste on {site}{f' on {posted[:10]}' if posted else ''}", "medium", SOURCE)],
        confidence="confirmed",
        method="Have I Been Pwned paste index",
        times=[TimePoint("Pasted", posted)] if posted else [],
        url=url,
    )


def breaches_result(entity: Entity, rows: list[Any]) -> Result:
    out = Result()
    made = [b for b in (breach_entity(r) for r in rows if isinstance(r, dict)) if b is not None]
    made.sort(key=lambda b: b.props.get("breached", ""), reverse=True)
    for b in made[:MAX_BREACHES]:
        out.link(entity, b, "breached in")
    if len(made) > MAX_BREACHES:
        out.note = f"Showing the {MAX_BREACHES} most recent of {len(made)} breaches"
    return out


def add_pastes(out: Result, entity: Entity, rows: list[Any]) -> None:
    pastes = [p for p in (paste_entity(r) for r in rows if isinstance(r, dict)) if p is not None]
    for p in pastes[:MAX_PASTES]:
        out.link(entity, p, "appears in")
    others = len([r for r in rows if isinstance(r, dict)]) - len(pastes)
    if others > 0:
        out.annotate(
            entity,
            findings=[
                finding(
                    "In pastes elsewhere",
                    f"Have I Been Pwned lists {others} more paste{'s' if others != 1 else ''} on sites whose pastes cannot be linked",
                    "medium",
                    SOURCE,
                )
            ],
        )


async def _list(lookup: Lookup, path: str, key: str) -> list[Any]:
    res = await lookup.get(f"{API}/{path}", params={"truncateResponse": "false"} if path.startswith("breached") else None, headers={"hibp-api-key": key})
    if res.status == 400:
        raise SourceError("Have I Been Pwned did not accept this address")
    if res.status == 403:
        raise SourceError("Have I Been Pwned refused the request. It needs a user agent: check the one in Settings.")
    data = lookup.json(res)
    return data if isinstance(data, list) else []


@register(
    "hibp",
    "Have I Been Pwned",
    {"email"},
    "Every known breach and paste the address appears in: when, how large and what kind of data leaked, never the data",
    budget=BUDGET,
    needs_key="hibp",
)
async def hibp(entity: Entity, ctx: Ctx) -> Result:
    split_email(entity.value)
    assert ctx.key is not None
    email = quote(entity.value.strip().lower(), safe="@")
    lookup = Lookup(ctx, SVC, BUDGET, requests=2)
    out = breaches_result(entity, await _list(lookup, f"breachedaccount/{email}", ctx.key))
    try:
        add_pastes(out, entity, await _list(lookup, f"pasteaccount/{email}", ctx.key))
    except (SourceLimited, SourceError, FetchError, BadResponse) as exc:
        # the breaches were checked, none found included: say so, and that pastes were not
        found = "" if out.entities else "No known breaches. "
        out.note = "; ".join(n for n in (out.note, f"{found}Pastes could not be checked this time ({exc})") if n)
    return out
