"""Hunter: email addresses published on the web for a domain, and whether one address can
receive mail.

The address check is Hunter asking the domain's mail server: this machine only talks to
Hunter, and the mail server sees Hunter, so it is an ordinary lookup rather than one that
contacts the target. Free keys allow few lookups a month, so a search spends at most a
couple of each.
"""
from __future__ import annotations

from typing import Any

from ...hosts import http_url, is_domain, is_registrable
from ...net import BadResponse
from ...registry import Ctx, Result, SourceError, SourceLimited, SourceSkipped, register
from ...types import Entity, TimePoint
from .._util import finding, text_of
from ..email import is_freemail, split_email
from ._common import Lookup, Quota, Service, count, day, percent, tally

SVC = Service("hunter", "Hunter", per=1, window=1.0, rate="one lookup a second")
SOURCE = "Hunter"
API = "https://api.hunter.io/v2"
BUDGET = 4.0
DOMAIN_PER_RUN = 2
VERIFY_PER_RUN = 3
# one domain search costs a credit for every 10 addresses it returns
DOMAIN_LIMIT = 10
MAX_PAGES = 10


def _errors(res_data: Any) -> str:
    """The ids and details of a Hunter error answer, lowercased, to tell a used-up quota from the rest."""
    parts = []
    for err in (res_data.get("errors") if isinstance(res_data, dict) else None) or []:
        if isinstance(err, dict):
            parts += [str(err.get("id") or ""), str(err.get("details") or "")]
    return " ".join(parts).lower()


async def _get(ctx: Ctx, path: str, params: dict[str, str], quota: Quota) -> tuple[int, dict[str, Any]]:
    """(status, whole answer) for a Hunter call, with the shared error handling; {} when there is nothing."""
    assert ctx.key is not None
    lookup = Lookup(ctx, SVC, BUDGET, quota=quota)
    res = await lookup.get(f"{API}/{path}", params=params, headers={"X-API-KEY": ctx.key})
    if res.status in (403, 429):
        try:
            text = _errors(res.json())
        except BadResponse:
            text = ""
        if "usage" in text or "quota" in text or "credits" in text:
            # searches and address checks have allowances of their own: the other may still work
            raise SourceLimited("Hunter says this key's lookups of this kind for the month are used up")
        if res.status == 403:
            raise SourceError(lookup.svc.refused)
    if res.status == 451:
        raise SourceSkipped("Hunter does not look up this address")
    if res.status in (202, 222, 400, 422):  # still checking, no clear answer, a value Hunter does not take
        return res.status, {}
    data = lookup.json(res)
    return res.status, data if isinstance(data, dict) else {}


# ---------------------------------------------------------------- domain search
def _apex(entity: Entity) -> bool:
    value = entity.value.strip().lower().rstrip(".")
    return is_domain(value) and is_registrable(value) and not is_freemail(value)


def email_confidence(score: int | None) -> str:
    return "likely" if score is not None and score >= 70 else "unverified"


def found_email(row: dict[str, Any], domain: str) -> tuple[Entity, Entity | None] | None:
    address = text_of(row.get("value"), 254)
    if not address or "@" not in address or not address.lower().endswith("@" + domain):
        return None
    address = address.lower()
    score = percent(row.get("confidence"))
    sources = [s for s in row.get("sources") or [] if isinstance(s, dict)]
    firsts = sorted(d for d in (day(s.get("extracted_on")) for s in sources) if d)
    lasts = sorted(d for d in (day(s.get("last_seen_on")) for s in sources) if d)
    verification = row.get("verification") if isinstance(row.get("verification"), dict) else {}
    times = []
    if firsts:
        times.append(TimePoint("First seen on the web", firsts[0]))
    if lasts:
        times.append(TimePoint("Last seen on the web", lasts[-1]))
    email = Entity(
        type="email",
        value=address,
        label=address,
        props={
            "hunter_score": f"{score}%" if score is not None else None,
            "kind": text_of(row.get("type"), 20),
            "position": text_of(row.get("position"), 120),
            "department": text_of(row.get("department"), 60),
            "seniority": text_of(row.get("seniority"), 40),
            "pages_found_on": count(len(sources)) if sources else None,
            "hunter_status": text_of(verification.get("status"), 30),
        },
        confidence=email_confidence(score),  # type: ignore[arg-type]
        method="published on the web (Hunter domain search)",
        times=times,
    )
    first, last = text_of(row.get("first_name"), 60), text_of(row.get("last_name"), 60)
    name = None
    if first and last:
        full = f"{first} {last}"
        name = Entity(type="name", value=full, label=full, confidence="likely", method="name Hunter gives for the address")
    return email, name


def domain_result(entity: Entity, domain: str, data: dict[str, Any], total: int | None) -> Result:
    out = Result()
    findings = []
    if data.get("accept_all") is True:
        findings.append(
            finding(
                "Catch-all mail domain",
                f"{domain} accepts mail for any address, so a check that an address exists proves little",
                "info",
                SOURCE,
            )
        )
    if data.get("disposable") is True:
        findings.append(finding("Disposable email domain", f"Hunter lists {domain} as a throwaway inbox service", "medium", SOURCE))
    pattern = text_of(data.get("pattern"), 60)
    props = {
        "email_pattern": f"{pattern}@{domain}" if pattern else None,
        "webmail": "yes" if data.get("webmail") is True else None,
        "industry": text_of(data.get("industry"), 80),
        "headcount": text_of(data.get("headcount"), 20),
        "country": text_of(data.get("country"), 4),
    }
    if findings or any(props.values()):
        out.annotate(entity, findings=findings, props=props)
    company = text_of(data.get("organization"), 120)
    if company:
        out.link(
            entity,
            Entity(
                type="org",
                value=company,
                label=company,
                props={"industry": text_of(data.get("industry"), 80), "role": "company"},
                confidence="likely",
                method="company Hunter gives for the domain",
            ),
            "company",
        )
    rows = [r for r in data.get("emails") or [] if isinstance(r, dict)]
    shown = 0
    for row in rows:
        made = found_email(row, domain)
        if made is None:
            continue
        email, name = made
        out.link(entity, email, "email")
        shown += 1
        if name is not None:
            out.link(email, name, "name")
    if total and total > len(rows):
        out.note = f"Hunter knows {count(total)} addresses at {domain}; showing {shown} to spend one credit"
    return out


@register(
    "hunter_domain",
    "Hunter domain search",
    {"domain"},
    "Email addresses published on the web for the domain, with names and job titles where Hunter knows them",
    when=_apex,
    budget=BUDGET,
    needs_key="hunter",
)
async def hunter_domain(entity: Entity, ctx: Ctx) -> Result:
    domain = entity.value.strip().lower().rstrip(".")
    quota = Quota("hunter_domain", DOMAIN_PER_RUN, "domain", "domains")
    _, body = await _get(ctx, "domain-search", {"domain": domain, "limit": str(DOMAIN_LIMIT)}, quota)
    data = body.get("data")
    if not isinstance(data, dict):
        return Result()
    meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
    return domain_result(entity, domain, data, tally(meta.get("results")))


# ---------------------------------------------------------------- email check
STATUS_WORDS = {
    "valid": "the mail server accepts this address",
    "invalid": "the mail server says this address does not exist",
    "accept_all": "the mail server accepts any address, so this one cannot be confirmed",
    "webmail": "a webmail address; the provider does not say whether it exists",
    "disposable": "a throwaway inbox address",
    "unknown": "the mail server gave no clear answer",
}


def verify_result(entity: Entity, data: dict[str, Any]) -> Result:
    out = Result()
    status = (text_of(data.get("status"), 20) or "").lower()
    score = percent(data.get("score"))
    findings = []
    if status == "invalid":
        findings.append(finding("Address does not exist", STATUS_WORDS["invalid"], "medium", SOURCE))
    if data.get("disposable") is True or status == "disposable":
        findings.append(finding("Disposable email domain", "Hunter lists the domain as a throwaway inbox service", "medium", SOURCE))
    if data.get("gibberish") is True:
        findings.append(finding("Machine-made address", "the address looks randomly generated", "low", SOURCE))
    if data.get("block") is True:
        findings.append(finding("Mail server blocks checks", "the mail server refused Hunter's check", "info", SOURCE))
    out.annotate(
        entity,
        findings=findings,
        props={
            "deliverable": STATUS_WORDS.get(status),
            "hunter_score": f"{score}%" if score is not None else None,
            "accepts_all": "yes" if data.get("accept_all") is True else None,
            "webmail": "yes" if data.get("webmail") is True else None,
        },
    )
    pages = [s for s in data.get("sources") or [] if isinstance(s, dict)]
    linked = 0
    for page in pages:
        url = http_url(str(page.get("uri") or ""))
        if not url or linked >= MAX_PAGES:
            continue
        seen = day(page.get("last_seen_on"))
        out.link(
            entity,
            Entity(
                type="url",
                value=url,
                label=url,
                props={"still_on_page": "yes" if page.get("still_on_page") is True else ("no" if page.get("still_on_page") is False else None)},
                confidence="likely",
                method="page where Hunter found the address",
                times=[TimePoint("Address seen on the page", seen)] if seen else [],
                url=url,
            ),
            "found on",
        )
        linked += 1
    return out


@register(
    "hunter_verify",
    "Hunter email check",
    {"email"},
    "Whether the address can receive mail (Hunter asks the domain's mail server) and the pages it was found on",
    budget=BUDGET,
    needs_key="hunter",
    active=True,
)
async def hunter_verify(entity: Entity, ctx: Ctx) -> Result:
    split_email(entity.value)
    quota = Quota("hunter_verify", VERIFY_PER_RUN, "address", "addresses")
    status, body = await _get(ctx, "email-verifier", {"email": entity.value.strip().lower()}, quota)
    data = body.get("data")
    if status == 202:
        return Result(note="Hunter is still checking this address; expand it again in a few minutes")
    if status == 222:
        return Result(note="The mail server did not give Hunter a clear answer this time")
    if not isinstance(data, dict):
        return Result()
    return verify_result(entity, data)
