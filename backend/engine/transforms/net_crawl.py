"""robots.txt and sitemap.xml: the paths a site asks crawlers to stay out of, and the hosts its
sitemaps link to. Reads at most robots.txt and three sitemap files, all on the site itself."""
from __future__ import annotations

import asyncio
import html
import re
import time
import zlib
from dataclasses import dataclass, field

from .. import blocking
from ..hosts import host_of, is_domain, registrable_domain, within
from ..net import Fetched, FetchError, same_site
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from ._util import finding, plural, time_allowed
from .domain import require_domain

MAX_ROBOTS = 256 * 1024
MAX_SITEMAP = 1024 * 1024
MAX_SITEMAPS = 3  # files fetched, a sitemap index included
MAX_LOCS = 20_000
MAX_PATHS_SHOWN = 20
MAX_PATH_LEADS = 8
MAX_HOSTS = 15
MAX_LOC = 2048  # characters in one <loc>
BUDGET = 4.0  # the source's budget, as a multiple of the request timeout
# A <loc> element is found by its tags alone and its text sliced out between them: a sitemap
# comes from the site being looked at, and a pattern spanning the text could be made to backtrack.
_LOC_OPEN = re.compile(r"<(?:\w{1,30}:)?loc>", re.IGNORECASE)
_LOC_CLOSE = re.compile(r"</(?:\w{1,30}:)?loc>", re.IGNORECASE)
# robots.txt paths that are worth a look: admin areas, backups, configuration, staging
_SENSITIVE = re.compile(
    r"(?:^|[/_.-])(?:admin\w*|administrator|login|signin|backups?|config\w*|secrets?|private|internal|staging|"
    r"tests?|debug|phpmyadmin|cpanel|wp-admin|cgi-bin|uploads?|exports?|dumps?|old|tmp|temp|api)(?=$|[/_.?*$-])"
    r"|\.(?:bak|sql|env|git|zip|tar|gz|old)(?=$|[/?*$])",
    re.IGNORECASE,
)


@dataclass
class Robots:
    disallow: list[str] = field(default_factory=list)
    allow: list[str] = field(default_factory=list)
    sitemaps: list[str] = field(default_factory=list)


def looks_like_html(res: Fetched) -> bool:
    head = res.body[:512].lstrip().lower()
    return res.is_html or head.startswith((b"<!doctype html", b"<html"))


def parse_robots(text: str) -> Robots:
    out = Robots()
    for line in text.splitlines()[:5000]:
        line = line.split("#", 1)[0].strip()
        key, sep, value = line.partition(":")
        if not sep:
            continue
        key, value = key.strip().lower(), value.strip()
        if key == "sitemap":
            if value.lower().startswith(("http://", "https://")) and value not in out.sitemaps:
                out.sitemaps.append(value)
        elif key in ("disallow", "allow") and value.startswith("/") and value != "/":
            target = out.disallow if key == "disallow" else out.allow
            if value not in target and len(value) <= 300:
                target.append(value)
    return out


def sitemap_body(res: Fetched) -> str:
    """The sitemap's text, inflating a .xml.gz file (with the same size cap)."""
    return sitemap_body_bytes(res.body)


def sitemap_body_bytes(body: bytes) -> str:
    if body[:2] == b"\x1f\x8b":
        try:
            z = zlib.decompressobj(zlib.MAX_WBITS | 16)
            body = z.decompress(body, MAX_SITEMAP)
        except zlib.error:
            return ""
    return body.decode("utf-8", errors="replace")


def sitemap_locs(text: str) -> tuple[list[str], bool]:
    """(the URLs in <loc> elements, whether this is a sitemap index of other sitemaps). Takes
    time in proportion to the text whatever it holds."""
    index = "<sitemapindex" in text[:4096].lower()
    locs = []
    for m in _LOC_OPEN.finditer(text):
        # the next "<" ends the text; the opening tags themselves hold one, so no search runs far
        end = text.find("<", m.end())
        if end < 0:
            break
        value = text[m.end() : end].strip()
        if value and len(value) <= MAX_LOC and _LOC_CLOSE.match(text, end):
            locs.append(html.unescape(value).strip())
            if len(locs) >= MAX_LOCS:
                break
    return locs, index


def read_sitemap(body: bytes) -> tuple[list[str], bool]:
    """sitemap_locs() of a fetched sitemap, inflated if need be. Blocking: run it off the loop."""
    return sitemap_locs(sitemap_body_bytes(body))


def https_on_site(url: str, domain: str) -> str | None:
    """url as an https address when it is on domain's own site, else None."""
    host = host_of(url)
    if not host or not within(host, registrable_domain(domain)):
        return None
    if url.lower().startswith("http://"):
        url = "https://" + url[7:]
    return url if url.lower().startswith("https://") else None


def path_url(domain: str, path: str) -> str | None:
    """A concrete address for a robots.txt path; None for patterns (* or $)."""
    if "*" in path or "$" in path:
        return None
    return f"https://{domain}{path}"


@dataclass
class Fetches:
    """The files one run of the source asks for, within its own deadline."""

    ctx: Ctx
    domain: str
    deadline: float
    failures: list[FetchError] = field(default_factory=list)
    cut: bool = False  # a fetch, or the next one, was given up to stay within the deadline

    def left(self) -> float:
        return self.deadline - time.monotonic()

    async def get(self, url: str, max_bytes: int, accept: str) -> Fetched | None:
        """The file at url, or None. Never waits past the deadline, so what was read before is kept."""
        request = self.ctx.net.get(url, headers={"Accept": accept}, policy=same_site(self.domain), max_bytes=max_bytes)
        try:
            res = await asyncio.wait_for(request, timeout=max(0.1, self.left()))
        except FetchError as exc:
            self.failures.append(exc)
            return None
        except asyncio.TimeoutError:
            self.cut = True
            self.failures.append(FetchError(f"{self.domain} did not answer in time", kind="timeout"))
            return None
        if not res.ok or res.blocked_redirect:
            return None
        return res


@register(
    "robots",
    "robots.txt and sitemaps",
    {"domain"},
    "Paths the site asks search engines to skip (robots.txt) and the hosts its sitemaps link to",
    when=lambda e: is_domain(e.value.strip().rstrip(".")),
    budget=BUDGET,
)
async def robots_and_sitemaps(entity: Entity, ctx: Ctx) -> Result:
    domain = require_domain(entity)
    # stop asking a while before the runner would stop the source, and keep what was read
    fetches = Fetches(ctx, domain, time.monotonic() + time_allowed(ctx, BUDGET) * 0.85 - 1.0)
    failures = fetches.failures
    robots = Robots()
    robots_res = await fetches.get(f"https://{domain}/robots.txt", MAX_ROBOTS, "text/plain,*/*;q=0.5")
    have_robots = robots_res is not None and not looks_like_html(robots_res)
    if have_robots:
        assert robots_res is not None
        robots = parse_robots(robots_res.text())

    queue = [u for u in (https_on_site(s, domain) for s in robots.sitemaps) if u] or [f"https://{domain}/sitemap.xml"]
    fetched = 0
    pages: list[str] = []
    seen_maps: set[str] = set()
    while queue and fetched < MAX_SITEMAPS and not fetches.cut:
        url = queue.pop(0)
        if url in seen_maps:
            continue
        if fetches.left() < 1.0:
            fetches.cut = True
            break
        seen_maps.add(url)
        fetched += 1
        res = await fetches.get(url, MAX_SITEMAP, "application/xml,text/xml;q=0.9,*/*;q=0.5")
        if res is None or looks_like_html(res):
            continue
        locs, index = await blocking.run_blocking(read_sitemap, res.body, timeout=max(5.0, ctx.settings.timeout))
        if index:
            queue.extend(u for u in (https_on_site(loc, domain) for loc in locs) if u and u not in seen_maps)
        else:
            pages.extend(locs[: MAX_LOCS - len(pages)])

    if not have_robots and not pages:
        if failures and len(failures) == 1 + fetched:  # every request failed: the site is unreachable
            raise SourceError(str(failures[0]))
        return Result()

    out = Result()
    hosts: dict[str, str] = {}  # host -> how it was found
    for url in robots.sitemaps:
        host = host_of(url)
        if host and host != domain and is_domain(host):
            hosts.setdefault(host, "sitemap host")
    for url in pages:
        host = host_of(url)
        if host and host != domain and is_domain(host):
            hosts.setdefault(host, "linked in sitemap")
    for host, label in list(hosts.items())[:MAX_HOSTS]:
        out.link(
            entity,
            Entity(
                type="domain",
                value=host,
                label=host,
                confidence="likely",
                method="robots.txt" if label == "sitemap host" else "sitemap.xml",
            ),
            "subdomain" if within(host, domain) and label == "linked in sitemap" else label,
        )

    sensitive = [p for p in robots.disallow if _SENSITIVE.search(p)]
    leads = [u for u in (path_url(domain, p) for p in sensitive) if u][:MAX_PATH_LEADS]
    for url in leads:
        out.link(
            entity,
            Entity(type="url", value=url, label=url, confidence="unverified", method="robots.txt Disallow line", url=url),
            "disallowed in robots.txt",
        )
    findings = []
    if sensitive:
        shown = ", ".join(sensitive[:5]) + (f" and {len(sensitive) - 5} more" if len(sensitive) > 5 else "")
        findings.append(finding("Sensitive paths in robots.txt", f"robots.txt names {shown}", "low", "robots.txt"))
    props = {
        "disallowed_paths": ", ".join(robots.disallow[:MAX_PATHS_SHOWN])
        + (f" and {len(robots.disallow) - MAX_PATHS_SHOWN} more" if len(robots.disallow) > MAX_PATHS_SHOWN else ""),
        "sitemap_pages": str(len(pages)) if pages else None,
        "sitemaps": ", ".join(robots.sitemaps[:3]) if robots.sitemaps else None,
    }
    if findings or any(props.values()):
        out.annotate(entity, findings=findings, props=props)
    notes = []
    if len(hosts) > MAX_HOSTS:
        notes.append(f"Showing {MAX_HOSTS} of {plural(len(hosts), 'linked host')}")
    if len(pages) >= MAX_LOCS:
        notes.append(f"Read the first {MAX_LOCS:,} sitemap entries")
    if fetches.cut:
        notes.append("Stopped reading sitemaps to stay within the time limit")
    out.note = "; ".join(notes) or None
    return out

