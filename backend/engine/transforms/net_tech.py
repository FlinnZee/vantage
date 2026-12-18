"""Technology fingerprint: the software a website runs on (server, CMS, frameworks, analytics),
read from the home page's headers, cookies, meta tags, script addresses and HTML with the
patterns of Wappalyzer's last MIT-licensed release (data/technologies.json, see
data/technologies.LICENSE.txt). Also lists analytics and ad tracking IDs, which often link
sites that share an owner.

The patterns were written for JavaScript, and some of them backtrack for seconds on a page
built to make them (an unclosed tag repeated a few thousand times is enough). The page comes
from the site being looked at, so every pattern runs under the regex module with a time limit
of its own and a budget for the whole page, and with the GIL released, so a slow pattern costs
this source some answers but never holds up the rest of the engine.
"""
from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any
from .. import blocking
from ..hosts import is_domain
from ..net import Fetched, FetchError
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from ._util import DATA_DIR, html_tags, plural, tag_attrs
from .domain import require_domain
from .net_common import homepage, lands_on_site

DB_PATH = DATA_DIR / "technologies.json"
# as Wappalyzer's own crawler does, look at most at 3000 lines of 2000 characters
HTML_MAX_ROWS = 3000
HTML_MAX_COLS = 2000
MIN_CONFIDENCE = 50
# languages a web server is written in: true, but noise when shown for every Nginx or Apache site
QUIET_IMPLIED = frozenset({"C", "C++"})
MAX_SHOWN = 30
# seconds one pattern may take on one text, and all patterns together on one page; a normal
# page needs about a quarter of a second for everything
PATTERN_TIMEOUT = 0.25
PAGE_BUDGET = 5.0
_NAMED_GROUP = re.compile(r"\(\?<(?![=!])")  # JavaScript (?<name>...) is Python's (?P<name>...)


def _regex() -> Any:
    import regex  # here rather than at the top: a build without it loses this source, not the engine

    return regex


class Budget:
    """The time left for matching one page, and how many patterns were not run to the end."""

    def __init__(self, seconds: float | None = None):
        self.deadline = time.monotonic() + (PAGE_BUDGET if seconds is None else seconds)
        self.timed_out = 0  # gave up on after PATTERN_TIMEOUT
        self.skipped = 0  # not tried: the page's budget was spent

    def left(self) -> float:
        return self.deadline - time.monotonic()

    @property
    def unchecked(self) -> int:
        return self.timed_out + self.skipped


@dataclass
class Pattern:
    regex: Any = None  # a compiled regex.Pattern; None matches anything (the field only has to be present)
    version: str | None = None
    confidence: int = 100

    def match(self, text: str, budget: Budget) -> tuple[int, str | None] | None:
        if self.regex is None:
            return self.confidence, None
        left = budget.left()
        if left <= 0:
            budget.skipped += 1
            return None
        try:
            m = self.regex.search(text, timeout=min(PATTERN_TIMEOUT, left), concurrent=True)
        except TimeoutError:
            budget.timed_out += 1
            return None
        if not m:
            return None
        return self.confidence, resolve_version(self.version, m) if self.version else None


@dataclass
class Tech:
    name: str
    cats: list[int]
    headers: dict[str, list[Pattern]] = field(default_factory=dict)
    cookies: dict[str, list[Pattern]] = field(default_factory=dict)
    meta: dict[str, list[Pattern]] = field(default_factory=dict)
    html: list[Pattern] = field(default_factory=list)
    script_src: list[Pattern] = field(default_factory=list)
    url: list[Pattern] = field(default_factory=list)
    implies: list[tuple[str, int]] = field(default_factory=list)
    requires: list[str] = field(default_factory=list)
    requires_category: list[int] = field(default_factory=list)
    excludes: list[str] = field(default_factory=list)


@dataclass
class Database:
    techs: dict[str, Tech]
    categories: dict[int, tuple[str, int]]  # id -> (name, priority)
    skipped: int = 0  # patterns that do not compile


def resolve_version(template: str, m: Any) -> str | None:
    """Fill a Wappalyzer version template ("\\1", "\\1.\\2", "\\1?yes:no") from a match."""
    groups = [m.group(0), *m.groups()]
    resolved = template
    for i, value in enumerate(groups):
        ternary = re.search(rf"\\{i}\?([^:]+):(.*)$", resolved)
        if ternary:
            resolved = resolved.replace(ternary.group(0), ternary.group(1) if value else ternary.group(2))
        resolved = resolved.replace(f"\\{i}", value or "")
    resolved = resolved.strip()
    return resolved if resolved and len(resolved) <= 24 else None


def compile_pattern(source: str) -> Any:
    rx = _regex()
    return rx.compile(_NAMED_GROUP.sub("(?P<", source), rx.IGNORECASE | rx.VERSION0)


def parse_pattern(raw: Any) -> Pattern | None:
    if not isinstance(raw, str):
        return None
    source, *attrs = raw.split("\\;")
    p = Pattern(regex=None)
    for attr in attrs:
        key, _, value = attr.partition(":")
        if key == "version":
            p.version = value
        elif key == "confidence" and value.isdigit():
            p.confidence = int(value)
    if source:
        p.regex = compile_pattern(source)
    return p


def _patterns(raw: Any, counter: list[int]) -> list[Pattern]:
    out = []
    for item in raw if isinstance(raw, list) else [raw]:
        try:
            p = parse_pattern(item)
        except (_regex().error, re.error):
            counter[0] += 1
            continue
        if p is not None:
            out.append(p)
    return out


def _keyed(raw: Any, counter: list[int]) -> dict[str, list[Pattern]]:
    if not isinstance(raw, dict):
        return {}
    return {str(k).strip().lower(): _patterns(v, counter) for k, v in raw.items()}


def _names(raw: Any) -> list[str]:
    return [str(x) for x in (raw if isinstance(raw, list) else [raw] if raw else [])]


def build_database(data: dict[str, Any]) -> Database:
    counter = [0]
    techs: dict[str, Tech] = {}
    for name, t in (data.get("technologies") or {}).items():
        if not isinstance(t, dict):
            continue
        implies = []
        for item in _names(t.get("implies")):
            implied, *attrs = item.split("\\;")
            conf = next((int(a[11:]) for a in attrs if a.startswith("confidence:") and a[11:].isdigit()), 100)
            implies.append((implied, conf))
        techs[name] = Tech(
            name=name,
            cats=[c for c in t.get("cats") or [] if isinstance(c, int)],
            headers=_keyed(t.get("headers"), counter),
            cookies=_keyed(t.get("cookies"), counter),
            meta=_keyed(t.get("meta"), counter),
            html=_patterns(t.get("html"), counter) if t.get("html") else [],
            script_src=_patterns(t.get("scriptSrc"), counter) if t.get("scriptSrc") else [],
            url=_patterns(t.get("url"), counter) if t.get("url") else [],
            implies=implies,
            requires=_names(t.get("requires")),
            requires_category=[c for c in (t.get("requiresCategory") if isinstance(t.get("requiresCategory"), list) else [t.get("requiresCategory")]) if isinstance(c, int)],
            excludes=_names(t.get("excludes")),
        )
    categories = {}
    for key, c in (data.get("categories") or {}).items():
        if str(key).isdigit() and isinstance(c, dict):
            categories[int(key)] = (str(c.get("name") or key), int(c.get("priority") or 9))
    return Database(techs=techs, categories=categories, skipped=counter[0])


_DB: Database | None = None
_DB_LOCK = threading.Lock()


def database() -> Database:
    """The fingerprint database, read and compiled on first use (about a fifth of a second)."""
    global _DB
    with _DB_LOCK:
        if _DB is None:
            try:
                _DB = build_database(json.loads(DB_PATH.read_text(encoding="utf-8")))
            except ImportError as e:
                raise SourceError("This build is missing the regex module the technology patterns need") from e
        return _DB


# ---------------------------------------------------------------- page facts
@dataclass
class Page:
    url: str
    headers: dict[str, list[str]]
    cookies: dict[str, str]
    meta: dict[str, list[str]]
    scripts: list[str]
    html: str


def cut_html(text: str) -> str:
    lines = text.split("\n")
    if len(lines) > HTML_MAX_ROWS:
        half = HTML_MAX_ROWS // 2
        lines = lines[:half] + lines[-half:]
    return "\n".join(line[:HTML_MAX_COLS] for line in lines)


def page_facts(res: Fetched) -> Page:
    headers: dict[str, list[str]] = {}
    for key, value in res.headers.multi_items():
        headers.setdefault(key.lower(), []).append(value)
    cookies: dict[str, str] = {}
    for line in headers.get("set-cookie", []):
        name, _, rest = line.partition("=")
        if name.strip():
            cookies.setdefault(name.strip().lower(), rest.split(";", 1)[0].strip())
    text = res.text() if res.is_html else ""
    meta: dict[str, list[str]] = {}
    for tag in html_tags(text, "meta"):
        a = tag_attrs(tag)
        key = (a.get("name") or a.get("property") or a.get("http-equiv") or "").strip().lower()
        if key and "content" in a:
            meta.setdefault(key, []).append(a["content"])
    scripts = []
    for tag in html_tags(text, "script"):
        src = tag_attrs(tag).get("src")
        if src:
            scripts.append(src)
            if len(scripts) >= 300:
                break
    return Page(url=res.url, headers=headers, cookies=cookies, meta=meta, scripts=scripts, html=cut_html(text))


# ---------------------------------------------------------------- matching
@dataclass
class Detection:
    name: str
    confidence: int = 0
    version: str | None = None
    direct: bool = False  # matched on the page, not only implied by something that was

    def add(self, confidence: int, version: str | None) -> None:
        self.confidence = min(100, self.confidence + confidence)
        if version and (self.version is None or len(version) > len(self.version)):
            self.version = version


def _check(found: dict[str, Detection], name: str, patterns: list[Pattern], texts: list[str], budget: Budget) -> None:
    for p in patterns:
        for text in texts:
            hit = p.match(text, budget)
            if hit:
                det = found.setdefault(name, Detection(name))
                det.add(*hit)
                det.direct = True
                break


def _cookie_values(cookies: dict[str, str], key: str) -> list[str]:
    if key.endswith("*"):
        return [v for k, v in cookies.items() if k.startswith(key[:-1])]
    return [cookies[key]] if key in cookies else []


def detect(db: Database, page: Page, budget: Budget | None = None) -> list[Detection]:
    budget = budget or Budget()
    found: dict[str, Detection] = {}
    # the short texts first, for every technology, so a page whose HTML eats the budget still
    # gets its headers, cookies, meta tags and script addresses read
    for tech in db.techs.values():
        for key, patterns in tech.headers.items():
            if key in page.headers:
                _check(found, tech.name, patterns, page.headers[key], budget)
        for key, patterns in tech.cookies.items():
            values = _cookie_values(page.cookies, key)
            if values:
                _check(found, tech.name, patterns, values, budget)
        for key, patterns in tech.meta.items():
            if key in page.meta:
                _check(found, tech.name, patterns, page.meta[key], budget)
        if tech.script_src and page.scripts:
            _check(found, tech.name, tech.script_src, page.scripts, budget)
        if tech.url:
            _check(found, tech.name, tech.url, [page.url], budget)
    if page.html:
        for tech in db.techs.values():
            if tech.html:
                _check(found, tech.name, tech.html, [page.html], budget)
    # what the found technologies imply, transitively
    queue = list(found)
    while queue:
        tech = db.techs.get(queue.pop())
        for implied, confidence in tech.implies if tech else []:
            if implied in db.techs:
                new = implied not in found
                det = found.setdefault(implied, Detection(implied))
                det.add(confidence * found[tech.name].confidence // 100, None)
                if new:
                    queue.append(implied)
    for det in list(found.values()):
        tech = db.techs.get(det.name)
        for excluded in tech.excludes if tech else []:
            found.pop(excluded, None)
    changed = True
    while changed:  # drop what needs something that was not found
        changed = False
        cats = {c for name in found for c in db.techs[name].cats}
        for name in list(found):
            tech = db.techs[name]
            if any(r not in found for r in tech.requires) or any(c not in cats for c in tech.requires_category):
                del found[name]
                changed = True
    return [d for d in found.values() if d.confidence >= MIN_CONFIDENCE and (d.direct or d.name not in QUIET_IMPLIED)]


def ordered(db: Database, found: list[Detection]) -> list[Detection]:
    def key(d: Detection) -> tuple[int, str]:
        cats = db.techs[d.name].cats
        priority = min((db.categories.get(c, ("", 9))[1] for c in cats), default=9)
        return priority, d.name.lower()

    return sorted(found, key=key)


# ---------------------------------------------------------------- tracking ids
TRACKERS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"googletagmanager\.com/gtag/js\?id=((?:G|UA|AW|DC)-[A-Z0-9-]{4,20})"), "{}"),
    (re.compile(r"""gtag\(\s{0,20}['"]config['"]\s{0,20},\s{0,20}['"]((?:G|UA|AW)-[A-Z0-9-]{4,20})['"]"""), "{}"),
    (re.compile(r"\b(GTM-[A-Z0-9]{4,9})\b"), "{}"),
    (re.compile(r"""['"](UA-\d{4,10}-\d{1,4})['"]"""), "{}"),
    (re.compile(r"\b(ca-pub-\d{10,20})\b"), "{}"),
    (re.compile(r"""fbq\(\s{0,20}['"]init['"]\s{0,20},\s{0,20}['"](\d{10,20})['"]"""), "Meta pixel {}"),
)


def tracking_ids(text: str) -> list[str]:
    out: list[str] = []
    for pattern, shape in TRACKERS:
        for m in pattern.finditer(text[:600_000]):
            value = shape.format(m.group(1))
            if value not in out:
                out.append(value)
            if len(out) >= 12:
                return out
    return out


@dataclass
class Fingerprint:
    names: list[str]  # technologies, with versions
    ids: list[str]  # tracking ids
    unchecked: int = 0  # patterns not run to the end within the time limits


def fingerprint(res: Fetched, budget: float | None = None) -> Fingerprint:
    """What a fetched page runs on. Blocking, and takes up to about budget seconds (PAGE_BUDGET):
    run it off the loop."""
    db = database()
    spent = Budget(PAGE_BUDGET if budget is None else budget)
    page = page_facts(res)
    names = [f"{d.name} {d.version}" if d.version else d.name for d in ordered(db, detect(db, page, spent))]
    ids = tracking_ids(res.text()) if res.is_html else []
    return Fingerprint(names, ids, spent.unchecked)


@register(
    "tech",
    "Technology fingerprint",
    {"domain"},
    "Software the website runs on (server, CMS, frameworks, analytics) and its tracking IDs, from its headers and HTML",
    when=lambda e: is_domain(e.value.strip().rstrip(".")),
)
async def technologies(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    try:
        res = await homepage(ctx, domain)
    except FetchError as exc:
        raise SourceError(str(exc)) from None
    if not lands_on_site(res, domain):
        out = Result()
        out.note = "The site redirects elsewhere, so what runs there says nothing about this domain"
        return out
    # error pages count too: a firewall's block page still names the firewall and the server
    found = await blocking.run_blocking(fingerprint, res, timeout=PAGE_BUDGET + 10.0)
    notes = []
    if found.unchecked:
        notes.append(f"{plural(found.unchecked, 'pattern')} could not be checked in time on this page")
    if not found.names and not found.ids:
        if not res.ok:
            raise SourceError(f"The site answered HTTP {res.status}")
        return Result(note="; ".join(notes) or None)
    out = Result()
    if not res.ok:
        notes.insert(0, f"Read from the site's HTTP {res.status} answer")
    shown = found.names[:MAX_SHOWN]
    out.annotate(
        entity,
        props={
            "technologies": ", ".join(shown) + (f" and {len(found.names) - MAX_SHOWN} more" if len(found.names) > MAX_SHOWN else ""),
            "trackers": ", ".join(found.ids),
        },
    )
    out.note = "; ".join(notes) or None
    return out
