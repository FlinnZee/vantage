"""Username footprint: is there a profile with exactly this name on well known sites?

Each site in data/sites.json has a profile URL template and, optionally, a
separate URL to check (usually the site's public API), page markers, a username
pattern and JSON paths for the account's creation date and avatar.

What counts as found:
  confirmed  the check URL answered 200 and contains a `present` marker
  likely     the profile page answered 200 without leaving the profile path,
             and shows neither an `absent` marker nor a generic not-found page
Everything else is not reported. Sites that time out, block us (401/403),
fail (5xx) or rate limit (429) are counted and named in the source's note
rather than failing the whole source.

The username is spliced into URLs, so it is validated first and the URL is
checked again after formatting: whatever the name is, the request must still go
to the site's own host. Redirects are followed by hand and may not leave the
site's registrable domain.
"""
from __future__ import annotations

import asyncio
import html
import json
import logging
import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import parse_qsl, quote, unquote, urlsplit

from ..hosts import http_url, within
from ..net import Fetched, FetchError, Net, same_site
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import DATA_DIR, dig, iso_time

log = logging.getLogger("vantage.footprint")

USERNAME = re.compile(r"[A-Za-z0-9._-]{1,40}")
DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.IGNORECASE)
_ALNUM = re.compile(r"[A-Za-z0-9]")

HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"

# Phrases that mean "no such profile" even though the page answered 200.
# Matched in the <title> and in the page text with scripts and styles removed,
# because i18n bundles inside <script> tags routinely contain "Page not found".
_TITLE_NOT_FOUND = ("not found", "404", "doesn't exist", "does not exist", "no such user", "page unavailable")
_BODY_NOT_FOUND = (
    "user not found",
    "profile not found",
    "page not found",
    "no such user",
    "this user does not exist",
    "this account doesn't exist",
    "this account does not exist",
    "this page doesn't exist",
    "this page does not exist",
    "sorry, this page isn't available",
    "page you were looking for",
    "page you are looking for",
    "couldn't find that user",
    "could not find that user",
    "account has been suspended",
)
_SCRIPT_OR_STYLE = re.compile(r"<(script|style)\b[^>]{0,2000}>.*?</\1\s{0,4}>", re.IGNORECASE | re.DOTALL)
_TITLE = re.compile(r"<title[^>]{0,200}>([^<]{0,500})</title>", re.IGNORECASE)

State = Literal["found", "absent", "unchecked", "limited", "skipped"]


@dataclass(frozen=True)
class Site:
    name: str
    url: str
    check: str
    category: str
    present: tuple[str, ...] = ()
    absent: tuple[str, ...] = ()
    pattern: re.Pattern[str] | None = None
    created: tuple[str, str] | None = None  # (JSON path, "s" | "ms" | "iso")
    avatar: str | None = None

    @property
    def uses_api(self) -> bool:
        return self.check != self.url

    @property
    def name_in_host(self) -> bool:
        return "{u}" in _split_template(self.check)[1]


@dataclass
class Check:
    site: Site
    state: State
    profile: str | None = None
    confidence: str | None = None
    method: str | None = None
    created: str | None = None
    avatar: str | None = None


# ---------------------------------------------------------------- URL building
def _split_template(template: str) -> tuple[str, str, str]:
    """("https://", netloc, rest) for a URL template."""
    if not template.startswith("https://"):
        raise ValueError("site templates must be https")
    start = len("https://")
    end = len(template)
    for sep in "/?#":
        i = template.find(sep, start)
        if i != -1:
            end = min(end, i)
    return template[:start], template[start:end], template[end:]


def fixed_host(template: str) -> str:
    """The part of the template's host that does not depend on the username."""
    _, netloc, _ = _split_template(template)
    if "{u}" in netloc:
        if not netloc.startswith("{u}.") or netloc.count("{u}") != 1:
            raise ValueError("a username in the host must be the first label")
        netloc = netloc[len("{u}.") :]
    if not re.fullmatch(r"[a-z0-9.-]{1,253}", netloc, re.IGNORECASE):
        raise ValueError(f"bad host in template: {netloc!r}")
    return netloc.lower()


def host_ok(url: str, base: str) -> bool:
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return False
    return bool(host) and within(host, base)


def build_url(template: str, username: str) -> str | None:
    """The URL for this username, or None when the name cannot be used with this template."""
    if not valid_username(username):
        return None
    scheme, netloc, rest = _split_template(template)
    if "{u}" in netloc:
        if not DNS_LABEL.fullmatch(username):
            return None
        netloc = netloc.replace("{u}", username.lower())
    url = scheme + netloc + rest.replace("{u}", quote(username, safe=""))
    # Defence in depth: validation above already rules out '#', '@', ':' and
    # '/', but the request must go to the site's own host whatever slips through.
    if not host_ok(url, fixed_host(template)):
        return None
    return url


def valid_username(username: str) -> bool:
    return bool(USERNAME.fullmatch(username) and _ALNUM.search(username))


# ---------------------------------------------------------------- site list
def _markers(value: object) -> tuple[str, ...]:
    if value is None:
        return ()
    if isinstance(value, str):
        return (value,)
    if isinstance(value, list) and all(isinstance(v, str) and v for v in value):
        return tuple(value)
    raise ValueError("markers must be a string or a list of strings")


def parse_site(raw: dict) -> Site:
    url = raw["url"]
    check = raw.get("check", url)
    fixed_host(url)
    fixed_host(check)
    created = raw.get("created")
    if created is not None:
        path, unit = created
        if unit not in ("s", "ms", "iso"):
            raise ValueError("created unit must be s, ms or iso")
        created = (str(path), unit)
    pattern = re.compile(raw["regex"]) if raw.get("regex") else None
    return Site(
        name=str(raw["name"]),
        url=url,
        check=check,
        category=str(raw.get("category", "Other")),
        present=_markers(raw.get("present")),
        absent=_markers(raw.get("absent")),
        pattern=pattern,
        created=created,
        avatar=raw.get("avatar"),
    )


def load_sites(path=DATA_DIR / "sites.json") -> list[Site]:
    sites: list[Site] = []
    for raw in json.loads(path.read_text(encoding="utf-8")):
        try:
            sites.append(parse_site(raw))
        except (KeyError, ValueError, TypeError, re.error) as exc:
            log.warning("skipping site %r: %s", raw.get("name"), exc)
    return sites


SITES = load_sites()


# ---------------------------------------------------------------- checking
def _page_text(text: str) -> str:
    return _SCRIPT_OR_STYLE.sub(" ", text).lower()


def looks_not_found(text: str) -> bool:
    m = _TITLE.search(text)
    if m:
        title = html.unescape(m.group(1)).lower()
        if any(p in title for p in _TITLE_NOT_FOUND):
            return True
    page = _page_text(text)
    return any(p in page for p in _BODY_NOT_FOUND)


def stays_on_profile(final_url: str, username: str, *, in_host: bool = False) -> bool:
    """The final URL still names the user, so the check was not sent on to a home, search or login page.

    The name has to be a whole piece of the URL: the first host label for sites
    that put it in the host, otherwise a path segment (after a leading @ or ~) or
    a query value. A substring test would let "sub" match substack.com itself
    and a one-letter name match almost any path.
    """
    try:
        parts = urlsplit(final_url)
        query = parse_qsl(parts.query)
    except ValueError:
        return False
    name = username.lower()
    if in_host:
        return (parts.hostname or "").lower().split(".")[0] == name
    segments = {unquote(s).lower().lstrip("@~") for s in parts.path.split("/")}
    return name in segments or any(v.lower() == name for _, v in query)


def _extras(site: Site, res: Fetched) -> tuple[str | None, str | None]:
    """(created, avatar) from a JSON check response, when the site says where they are."""
    if not (site.created or site.avatar) or res.truncated:
        return None, None
    try:
        data = json.loads(res.body)
    except ValueError:
        return None, None
    created = None
    if site.created:
        path, unit = site.created
        created = iso_time(dig(data, path), unit if unit != "iso" else "s")
    avatar = None
    if site.avatar:
        raw = dig(data, site.avatar)
        avatar = http_url(raw) if isinstance(raw, str) else None
    return created, avatar


def classify(site: Site, username: str, profile: str, res: Fetched) -> Check:
    if res.blocked_redirect:
        return Check(site, "absent")
    if res.status == 429:
        return Check(site, "limited")
    if res.status in (401, 403) or res.status >= 500:
        return Check(site, "unchecked")
    if not res.ok or res.status == 204:
        return Check(site, "absent")
    text = res.text()
    if site.present:
        if not any(marker in text for marker in site.present):
            return Check(site, "absent")
        created, avatar = _extras(site, res)
        method = "public profile API" if site.uses_api else "profile page marker"
        return Check(site, "found", profile, "confirmed", method, created, avatar)
    if not stays_on_profile(res.url, username, in_host=site.name_in_host):
        return Check(site, "absent")
    if site.absent:
        if any(marker in text for marker in site.absent):
            return Check(site, "absent")
        return Check(site, "found", profile, "likely", "no not-found marker on the profile page")
    if looks_not_found(text):
        return Check(site, "absent")
    return Check(site, "found", profile, "likely", "profile URL answered 200")


async def check_site(net: Net, site: Site, username: str) -> Check:
    if site.pattern is not None and not site.pattern.fullmatch(username):
        return Check(site, "skipped")
    check_url = build_url(site.check, username)
    profile = build_url(site.url, username)
    if not check_url or not profile:
        return Check(site, "skipped")
    accept = "application/json" if site.uses_api else HTML_ACCEPT
    try:
        res = await net.get(check_url, headers={"Accept": accept}, policy=same_site(fixed_host(site.check)))
    except FetchError:
        return Check(site, "unchecked")
    return classify(site, username, profile, res)


async def scan(net: Net, sites: list[Site], username: str, deadline: float) -> list[Check]:
    """Check every site at once (the Net limiter paces them); sites still running at the deadline count as unchecked."""
    tasks = [asyncio.ensure_future(check_site(net, site, username)) for site in sites]
    try:
        await asyncio.wait(tasks, timeout=deadline)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
    results: list[Check] = []
    for site, task in zip(sites, tasks, strict=True):
        if task.done() and not task.cancelled() and task.exception() is None:
            results.append(task.result())
            continue
        if task.done() and not task.cancelled():
            log.warning("checking %s failed: %r", site.name, task.exception())
        results.append(Check(site, "unchecked"))
    return results


def summarise(entity: Entity, username: str, checks: list[Check]) -> Result:
    attempted = [c for c in checks if c.state != "skipped"]
    failed = [c for c in attempted if c.state in ("unchecked", "limited")]
    limited = [c for c in attempted if c.state == "limited"]
    if attempted and len(failed) == len(attempted):
        if len(limited) * 2 > len(attempted):
            raise SourceLimited(f"{len(limited)} of {len(attempted)} sites are rate limiting this machine; try again later")
        raise SourceError(f"None of the {len(attempted)} sites could be checked; check the connection or proxy")
    out = Result()
    for c in checks:
        if c.state != "found" or not c.profile:
            continue
        times = [TimePoint(f"{c.site.name} account created", c.created)] if c.created else []
        account = Entity(
            type="account",
            value=c.profile,
            label=c.site.name,
            props={"platform": c.site.name, "category": c.site.category, "username": username},
            confidence=c.confidence,  # type: ignore[arg-type]
            method=c.method,
            url=c.profile,
            avatar=c.avatar,
            times=times,
        )
        out.link(entity, account, "account")
    if failed:
        out.note = f"{len(failed)} of {len(attempted)} sites could not be checked"
    return out


@register(
    "footprint",
    "Username footprint",
    {"username"},
    f"Looks for a profile with exactly this username on {len(SITES)} sites",
    budget=8.0,
)
async def footprint(entity: Entity, ctx: Ctx) -> Result:
    username = entity.value.strip().lstrip("@")
    if not valid_username(username):
        raise SourceError("A username can use letters, numbers, dot, dash and underscore, up to 40 characters.")
    checks = await scan(ctx.net, SITES, username, deadline=ctx.settings.timeout * 6)
    return summarise(entity, username, checks)
