"""Username footprint: is there a profile with exactly this name on well known sites?

Two site lists, checked by two sources so that the short list's answers are not held
up by the long one:

- data/sites.json, Vantage's own list (source "footprint"). Each site has a profile
  URL template and, optionally, a separate URL to check (usually the site's public
  API), page markers, a username pattern and JSON paths for the creation date and
  avatar.
- data/wmn-data.json, the WhatsMyName list (CC BY-SA 4.0, see data/ATTRIBUTION.md),
  bundled as published (source "whatsmyname"). Its own check rules are used: the
  account exists when the check URL answers e_code and its body holds e_string, and
  is missing when it answers m_code with m_string; redirects are not followed, as
  the rules expect.
  Sites marked NSFW or not valid, sites that need a POST request, sites that list
  an anti-automation protection or need dressed-up request headers, checks that
  send someone else's API key or client ID, plain-http sites, services that
  answer with leaked data and sites Vantage's own list already covers are left out.

What counts as found:
  confirmed  the check URL answered 200 and contains a `present` marker, or a
             WhatsMyName rule matched on the site's own API for profiles
  likely     the profile page answered 200 without leaving the profile path,
             and shows neither an `absent` marker nor a generic not-found page,
             or a WhatsMyName rule matched on the profile page, or on a sign-up
             form's "is this name free" check (a name that is taken may also be
             reserved, suspended or simply not allowed)
Everything else is not reported. Sites that time out, block us (401/403),
fail (5xx) or rate limit (429) are counted and named in the source's note
rather than failing the whole source.

Politeness: one request per site (plus same-site redirects for Vantage's own
list), the User-Agent from settings and nothing else dressed up, at most
PER_HOST requests to one host (net.Limiter), and at most scan_limit() checks in
flight at once for both lists together, so a username run leaves a quarter of
the engine's request slots to its other sources.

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
import weakref
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qsl, quote, unquote, urlsplit

from ..hosts import http_url, registrable_domain, within
from ..net import Fetched, FetchError, Net, same_site
from ..registry import REGISTRY, Ctx, Result, SourceError, SourceLimited, register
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

# Checks in flight at once for one run, however high the concurrency setting is.
MAX_PARALLEL_CHECKS = 32


@dataclass(frozen=True)
class Rule:
    """A WhatsMyName check: what the check URL answers when the account exists, and when it does not."""

    e_code: int
    e_string: str
    m_code: int
    m_string: str
    strip: str = ""  # characters the site does not allow in a name, removed before checking
    accept: str | None = None
    accept_language: str | None = None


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
    rule: Rule | None = None  # set for sites from the WhatsMyName list
    listed_by: str | None = None  # "WhatsMyName" for those
    on_profile: bool = False  # the check URL is the profile page, only written differently
    availability: bool = False  # the check asks a sign-up form whether the name is free

    @property
    def uses_api(self) -> bool:
        return self.check != self.url and not self.on_profile

    @property
    def own_api(self) -> bool:
        """The check goes to the site's own domain (not a third-party tracker)."""
        return registrable_domain(fixed_host(self.check)) == registrable_domain(fixed_host(self.url))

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
    late: bool = False  # still waiting for its turn, or running, when the scan's time ran out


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


# ---------------------------------------------------------------- WhatsMyName
WMN_PATH = DATA_DIR / "wmn-data.json"
WMN = "WhatsMyName"
NSFW = "xx NSFW xx"
# WhatsMyName categories in the words the rest of Vantage uses for accounts
WMN_CATEGORIES = {
    "archived": "Archive",
    "art": "Creative",
    "blog": "Blog",
    "business": "Business",
    "coding": "Developer",
    "dating": "Dating",
    "finance": "Finance",
    "gaming": "Gaming",
    "health": "Health",
    "hobby": "Hobby",
    "images": "Creative",
    "misc": "Other",
    "music": "Creative",
    "news": "News",
    "political": "Political",
    "search": "Other",
    "shopping": "Shopping",
    "social": "Social",
    "tech": "Tech",
    "video": "Creative",
}
# Headers a WhatsMyName check may ask for that only say what to send back. Sites that
# need anything else (another User-Agent, cookies, Origin or Referer, anti-abuse tokens)
# only answer a dressed-up request, so they are left out: Vantage sends the User-Agent
# from settings and does not work around a site's defences.
_PLAIN_HEADERS = frozenset({"accept", "accept-language"})
# Services whose answer for a name is leaked data (infostealer logs, exposed databases).
# Vantage reports breach names and data classes only, so these are never asked.
_LEAKED_DATA = frozenset({"hudsonrock.com", "leakix.net"})
# Query parameters that carry a credential. Some checks send an API key or client ID the list's
# authors took from the site's own web app; Vantage does not use someone else's credentials.
_CREDENTIAL_PARAMS = frozenset(
    {"api_key", "apikey", "api-key", "key", "client_id", "clientid", "client-id", "client_secret", "access_token", "token", "app_id", "appid", "consumer_key", "secret"}
)
# Checks that ask a sign-up or login form whether a name is free rather than look up a profile
_SIGN_UP_HOSTS = ("auth.", "login.", "signup.", "register.", "accounts.")
_SIGN_UP_WORDS = re.compile(
    r"(?:^|[/_.?&=-])(?:register|registration|sign-?up|sign_up|validate|username[-_]?available|"
    r"check-?username|checkusername)(?=$|[/_.?&=-])",
    re.IGNORECASE,
)


class Skip(ValueError):
    """A WhatsMyName entry Vantage leaves out on purpose; the message is the reason."""


def _wmn_template(value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError("missing URL")
    if value.startswith("http://"):
        raise Skip("plain http")
    template = value.replace("{account}", "{u}")
    fixed_host(template)  # https, a plain host, the name only as its first label
    return template


_LANGUAGE_KEYS = frozenset({"lang", "hl", "language", "locale"})


def _profile_template(template: str) -> str:
    """A profile address in the form other sources report it, so the same account meets
    on one node: no trailing slash after the name, no query that only picks a language
    (https://twitch.tv/{u}/ -> https://twitch.tv/{u}, .../@{u}?lang=en -> .../@{u})."""
    base, _, query = template.partition("?")
    if query and all(k.lower() in _LANGUAGE_KEYS for k, _ in parse_qsl(query, keep_blank_values=True)):
        query = ""
    if base.endswith("{u}/"):
        base = base[:-1]
    return f"{base}?{query}" if query else base


def parse_wmn(raw: dict) -> Site:
    """A Site for one WhatsMyName entry. Raises Skip for entries left out on purpose."""
    if raw.get("valid") is False:
        raise Skip("marked not valid")
    if raw.get("cat") == NSFW:
        raise Skip("NSFW")
    if raw.get("post_body"):
        raise Skip("needs a POST request")
    if raw.get("protection"):
        raise Skip("anti-automation protection")
    headers = raw.get("headers") or {}
    if not isinstance(headers, dict) or any(str(k).lower() not in _PLAIN_HEADERS for k in headers):
        raise Skip("needs special request headers")
    check = _wmn_template(raw.get("uri_check"))
    if "{u}" not in check:
        raise ValueError("no {account} in uri_check")
    if registrable_domain(fixed_host(check)) in _LEAKED_DATA:
        raise Skip("answers with leaked data")
    if sends_credentials(check):
        raise Skip("sends someone else's API key")
    url = _profile_template(_wmn_template(raw.get("uri_pretty") or raw.get("uri_check")))
    e_code, m_code = raw.get("e_code"), raw.get("m_code")
    e_string, m_string = raw.get("e_string"), raw.get("m_string")
    if not all(isinstance(c, int) and not isinstance(c, bool) for c in (e_code, m_code)):
        raise ValueError("status codes must be numbers")
    if not isinstance(e_string, str) or not isinstance(m_string, str):
        raise ValueError("markers must be strings")
    if e_code == m_code and e_string == m_string:
        raise ValueError("the rule cannot tell an account from a missing one")
    lower = {str(k).lower(): str(v) for k, v in headers.items()}
    strip = raw.get("strip_bad_char")
    return Site(
        name=str(raw["name"]),
        url=url,
        check=check,
        category=WMN_CATEGORIES.get(str(raw.get("cat", "")), "Other"),
        rule=Rule(
            e_code=e_code,
            e_string=e_string,
            m_code=m_code,
            m_string=m_string,
            strip=strip if isinstance(strip, str) else "",
            accept=lower.get("accept"),
            accept_language=lower.get("accept-language"),
        ),
        listed_by=WMN,
        on_profile=_profile_template(check) == url,
        availability=asks_sign_up_form(check),
    )


def sends_credentials(template: str) -> bool:
    """The check URL's query carries an API key, client ID or token."""
    query = template.partition("?")[2]
    return any(key.strip().lower() in _CREDENTIAL_PARAMS for key, _ in parse_qsl(query, keep_blank_values=True))


def asks_sign_up_form(template: str) -> bool:
    """The check asks whether a name is free to register, not whether a profile exists."""
    _, netloc, rest = _split_template(template)
    host = netloc.lower()
    return host.startswith(_SIGN_UP_HOSTS) or bool(_SIGN_UP_WORDS.search(rest))


def _bare_host(template: str) -> str:
    host = fixed_host(template)
    return host[4:] if host.startswith("www.") else host


def _plain_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def without_duplicates(extra: list[Site], own: list[Site]) -> list[Site]:
    """extra minus the sites own already checks (same profile or check host, or the same name)."""
    hosts = {_bare_host(t) for s in own for t in (s.url, s.check)}
    names = {_plain_name(s.name) for s in own}
    out: list[Site] = []
    for s in extra:
        if _bare_host(s.url) in hosts or _bare_host(s.check) in hosts or _plain_name(s.name) in names:
            continue
        out.append(s)
    return out


def load_wmn(path: Path = WMN_PATH, own: list[Site] | None = None) -> tuple[list[Site], Counter[str]]:
    """The usable WhatsMyName sites (minus those in own) and how many were left out, by reason."""
    skipped: Counter[str] = Counter()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        log.warning("WhatsMyName list not loaded: %s", exc)
        return [], skipped
    entries = data.get("sites") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        log.warning("WhatsMyName list has no sites")
        return [], skipped
    sites: list[Site] = []
    for raw in entries:
        if not isinstance(raw, dict):
            continue
        try:
            sites.append(parse_wmn(raw))
        except Skip as why:
            skipped[str(why)] += 1
        except (KeyError, ValueError, TypeError) as exc:
            skipped["unusable entry"] += 1
            log.debug("skipping WhatsMyName site %r: %s", raw.get("name"), exc)
    kept = without_duplicates(sites, own if own is not None else SITES)
    skipped["already in Vantage's own list"] += len(sites) - len(kept)
    return kept, skipped


WMN_SITES, WMN_SKIPPED = load_wmn()


def use_wmn(path: Path) -> int:
    """Swap in another copy of the WhatsMyName list (a data update). Returns how many sites it adds.

    A file that cannot be read or holds no usable site leaves the current list in place.
    """
    global WMN_SITES, WMN_SKIPPED
    sites, skipped = load_wmn(path)
    if not sites:
        return 0
    WMN_SITES, WMN_SKIPPED = sites, skipped
    source = REGISTRY.get("whatsmyname")
    if source is not None:
        # Settings > Sources shows the count. Changed on the registered object itself: the
        # engine's list of sources holds that same object.
        object.__setattr__(source, "description", wmn_description(len(sites)))
    return len(sites)


def wmn_description(count: int) -> str:
    return f"Looks for a profile with exactly this username on {count} more sites from the WhatsMyName list"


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


# pages that stand between a visitor and the site (a bot check), not the site's answer
_CHALLENGE = ("<title>just a moment...</title>", "cf-chl-", "captcha-delivery.com")


def classify_rule(site: Site, profile: str, res: Fetched) -> Check:
    """Apply a WhatsMyName rule. Both markers are plain substrings of the body, as the list defines them."""
    rule = site.rule
    assert rule is not None
    text = res.text() if res.body else ""
    exists = res.status == rule.e_code and rule.e_string in text
    missing = res.status == rule.m_code and rule.m_string in text
    if exists and not (missing and rule.m_string):
        if site.availability:
            # "taken" also covers names that are reserved, suspended or not allowed
            return Check(site, "found", profile, "likely", "WhatsMyName check on the site's sign-up form (the name is taken)")
        if site.uses_api and site.own_api:
            return Check(site, "found", profile, "confirmed", "WhatsMyName check on the site's own API")
        return Check(site, "found", profile, "likely", "WhatsMyName check on the profile page")
    if missing:
        return Check(site, "absent")
    if res.status == 429:
        return Check(site, "limited")
    if res.status in (401, 403) or res.status >= 500:
        return Check(site, "unchecked")
    head = text[:20000].lower()
    if any(marker in head for marker in _CHALLENGE):
        return Check(site, "unchecked")
    return Check(site, "absent")


def classify(site: Site, username: str, profile: str, res: Fetched) -> Check:
    if site.rule is not None:
        return classify_rule(site, profile, res)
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


def _request(site: Site) -> tuple[dict[str, str], Any]:
    """Headers and redirect policy for a site's check."""
    if site.rule is not None:
        headers = {"Accept": site.rule.accept or HTML_ACCEPT}
        if site.rule.accept_language:
            headers["Accept-Language"] = site.rule.accept_language
        return headers, None  # WhatsMyName rules are written against the first answer
    accept = "application/json" if site.uses_api else HTML_ACCEPT
    return {"Accept": accept}, same_site(fixed_host(site.check))


async def check_site(net: Net, site: Site, username: str) -> Check:
    if site.pattern is not None and not site.pattern.fullmatch(username):
        return Check(site, "skipped")
    name = username
    if site.rule is not None and site.rule.strip:
        name = "".join(c for c in username if c not in site.rule.strip)
    check_url = build_url(site.check, name)
    profile = build_url(site.url, name)
    if not check_url or not profile:
        return Check(site, "skipped")
    headers, policy = _request(site)
    base, params = split_query(check_url)
    try:
        res = await net.get(base, params=params, headers=headers, policy=policy)
    except FetchError:
        return Check(site, "unchecked")
    return classify(site, name, profile, res)


def split_query(url: str) -> tuple[str, list[tuple[str, str]] | None]:
    """(url without its query, the query as pairs). Net.get builds the address with
    httpx.URL(url, params=...), which drops a query left in url when params is None, so
    a check URL's own query is handed over as params."""
    parts = urlsplit(url)
    if not parts.query:
        return url, None
    pairs = parse_qsl(parts.query, keep_blank_values=True)
    return parts._replace(query="", fragment="").geturl(), pairs or None


def scan_limit(concurrency: int) -> int:
    """Checks in flight at once: three quarters of the engine's request slots, so the
    other sources of the same run (and other runs) still get through."""
    return max(2, min(MAX_PARALLEL_CHECKS, concurrency * 3 // 4))


# One gate per run (a run has one Net), shared by both site lists.
_GATES: weakref.WeakKeyDictionary[Net, asyncio.Semaphore] = weakref.WeakKeyDictionary()


def _gate(net: Net) -> asyncio.Semaphore:
    gate = _GATES.get(net)
    if gate is None:
        gate = _GATES[net] = asyncio.Semaphore(scan_limit(net.settings.concurrency))
    return gate


async def scan(
    net: Net,
    sites: list[Site],
    username: str,
    deadline: float,
    *,
    parallel: int | None = None,
    per_site: float | None = None,
) -> list[Check]:
    """Check every site, scan_limit() at a time for the whole run (the Net limiter also
    caps each host); parallel sets a limit of this scan's own instead.

    A site that has not answered within per_site seconds (the request timeout) counts
    as unchecked, and so does every site still waiting or running at the deadline.
    """
    gate = asyncio.Semaphore(parallel) if parallel else _gate(net)
    limit = per_site or net.settings.timeout

    async def one(site: Site) -> Check:
        async with gate:
            try:
                return await asyncio.wait_for(check_site(net, site, username), timeout=limit)
            except asyncio.TimeoutError:
                return Check(site, "unchecked")

    tasks = [asyncio.ensure_future(one(site)) for site in sites]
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
            continue
        results.append(Check(site, "unchecked", late=True))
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
            props={
                "platform": c.site.name,
                "category": c.site.category,
                "username": username,
                "site_list": c.site.listed_by,
            },
            confidence=c.confidence,  # type: ignore[arg-type]
            method=c.method,
            url=c.profile,
            avatar=c.avatar,
            times=times,
        )
        out.link(entity, account, "account")
    late = sum(1 for c in failed if c.late)
    if late:
        out.note = (
            f"{len(failed)} of {len(attempted)} sites could not be checked, {late} of them because time ran out. "
            "Raise Requests at once in Settings > Engine to check more of them."
        )
    elif failed:
        out.note = f"{len(failed)} of {len(attempted)} sites could not be checked"
    return out


def _username(entity: Entity) -> str:
    username = entity.value.strip().lstrip("@")
    if not valid_username(username):
        raise SourceError("A username can use letters, numbers, dot, dash and underscore, up to 40 characters.")
    return username


@register(
    "footprint",
    "Username footprint",
    {"username"},
    f"Looks for a profile with exactly this username on {len(SITES)} sites",
    budget=8.0,
)
async def footprint(entity: Entity, ctx: Ctx) -> Result:
    username = _username(entity)
    checks = await scan(ctx.net, SITES, username, deadline=ctx.settings.timeout * 6)
    return summarise(entity, username, checks)


def wmn_site_timeout(timeout: float) -> float:
    """How long one WhatsMyName site may take: most answer in well under a second, and a
    long list should not wait the full request timeout on every site that hangs."""
    return max(4.0, timeout * 0.6)


@register(
    "whatsmyname",
    "WhatsMyName",
    {"username"},
    wmn_description(len(WMN_SITES)),
    budget=8.0,
    root_only=True,
)
async def whatsmyname(entity: Entity, ctx: Ctx) -> Result:
    username = _username(entity)
    timeout = ctx.settings.timeout
    checks = await scan(ctx.net, WMN_SITES, username, deadline=timeout * 6, per_site=wmn_site_timeout(timeout))
    return summarise(entity, username, checks)
