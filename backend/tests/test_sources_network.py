"""Hardening of the network sources: hostile pages and sitemaps, the shared thread pool, services
that say stop, shared certificates. Offline: canned answers only.

Only fictional names (example.com, example.org, daniel-hart.example) and documentation addresses
(203.0.113.0/24, 198.51.100.0/24) appear here.
"""
import asyncio
import ipaddress
import json
import time

import httpx
import pytest
import regex
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes

from engine import blocking
from engine.net import Fetched
from engine.registry import SourceError, SourceLimited
from engine.transforms import _util, domain, ip, net_asn, net_certs, net_common, net_crawl, net_favicon, net_greynoise, net_reverse_ip, net_subdomains, net_tech
from engine.transforms.domain import CtCertificate, crtsh_certificates, link_certificates


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(domain, "HACKERTARGET_PACE", 0.0)
    monkeypatch.setattr(net_subdomains, "RATE", 100_000)
    monkeypatch.setattr(net_certs, "PACE", 0.0)
    # documentation addresses stand in for public ones here
    monkeypatch.setattr(ip, "public_ip", lambda v: ipaddress.ip_address(v.strip()))


class LoopWatch:
    """The longest time the event loop went without running a 10 ms timer, while in use."""

    def __init__(self) -> None:
        self.worst = 0.0
        self._task: asyncio.Task | None = None

    async def _tick(self) -> None:
        last = time.perf_counter()
        while True:
            await asyncio.sleep(0.01)
            now = time.perf_counter()
            self.worst = max(self.worst, now - last - 0.01)
            last = now

    async def __aenter__(self) -> "LoopWatch":
        self._task = asyncio.create_task(self._tick())
        await asyncio.sleep(0)
        return self

    async def __aexit__(self, *exc: object) -> None:
        assert self._task is not None
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass


def html_page(body: str | bytes, status: int = 200, **headers: str) -> httpx.Response:
    data = body.encode() if isinstance(body, str) else body
    return httpx.Response(status, content=data[: 512 * 1024], headers={"content-type": "text/html; charset=utf-8", **headers})


# ---------------------------------------------------------------- sitemaps
HOSTILE_LOC = "<loc>" + " " * 2040 + "<"  # took 2.7 s each with the old pattern


def test_sitemap_reading_takes_linear_time_on_hostile_input():
    for size in (64 * 1024, 1024 * 1024):
        text = (HOSTILE_LOC * (size // len(HOSTILE_LOC) + 1))[:size]
        started = time.perf_counter()
        assert net_crawl.sitemap_locs(text) == ([], False)
        assert time.perf_counter() - started < 0.5
    # also unclosed opening tags with no "<" after them, and namespaced ones
    for text in ("<loc>" + "a" * 1_000_000, "<image:loc>" * 150_000, "<loc>x</" * 100_000):
        started = time.perf_counter()
        net_crawl.sitemap_locs(text)
        assert time.perf_counter() - started < 0.5


def test_sitemap_locs_still_reads_ordinary_sitemaps():
    text = (
        '<?xml version="1.0"?><urlset xmlns:x="urn:x">'
        "<url><loc>https://example.com/a</loc></url>"
        "<url><loc>\n   https://example.com/b?x=1&amp;y=2   \n</loc></url>"
        "<url><x:loc>https://shop.example.com/c</x:loc></url>"
        "<url><LOC>https://example.org/d</LOC></url>"
        "<url><loc></loc></url>"
        "<url><loc>https://example.com/no-close-tag<url>"
        f"<url><loc>https://example.com/{'a' * 3000}</loc></url>"
        "</urlset>"
    )
    locs, index = net_crawl.sitemap_locs(text)
    assert locs == ["https://example.com/a", "https://example.com/b?x=1&y=2", "https://shop.example.com/c", "https://example.org/d"]
    assert not index
    assert net_crawl.sitemap_locs("<sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap></sitemapindex>") == (
        ["https://example.com/s1.xml"],
        True,
    )


async def test_hostile_sitemap_does_not_stall_the_engine():
    sitemap = ("<urlset>" + HOSTILE_LOC * 500).encode()  # about 1 MB

    def handler(request):
        if request.url.path == "/sitemap.xml":
            return httpx.Response(200, content=sitemap, headers={"content-type": "application/xml"})
        return httpx.Response(404)

    async with make_ctx(handler) as ctx, LoopWatch() as watch:
        started = time.perf_counter()
        result = await net_crawl.robots_and_sitemaps(ent("domain", "example.com"), ctx)
        took = time.perf_counter() - started
    assert result.entities == [] and took < 2.0
    assert watch.worst < 0.1, f"event loop stalled {watch.worst:.3f} s"


async def test_a_slow_sitemap_keeps_what_robots_txt_said(monkeypatch):
    monkeypatch.setattr(net_crawl, "time_allowed", lambda ctx, budget: 2.0)  # deadline 0.7 s

    async def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /admin/\nSitemap: https://example.com/slow.xml\n", headers={"content-type": "text/plain"})
        await asyncio.sleep(5)
        return httpx.Response(200, text="<urlset></urlset>", headers={"content-type": "application/xml"})

    root = ent("domain", "example.com")
    started = time.perf_counter()
    async with make_ctx(handler) as ctx:
        result = await net_crawl.robots_and_sitemaps(root, ctx)
    assert time.perf_counter() - started < 2.0
    (note,) = [e for e in result.entities if e.id == root.id]
    assert note.props["disallowed_paths"] == "/admin/"
    assert [u.value for u in by_type(result.entities, "url")] == ["https://example.com/admin/"]
    assert "time limit" in result.note


async def test_favicon_does_not_wait_past_its_deadline(monkeypatch):
    monkeypatch.setattr(net_favicon, "time_allowed", lambda ctx, budget: 2.0)
    icon = bytes(range(256)) * 3

    async def handler(request):
        if request.url.path == "/":
            return html_page('<link rel="icon" href="/slow.png"><link rel="icon" href="/good.png">')
        if request.url.path == "/slow.png":
            await asyncio.sleep(5)
        if request.url.path == "/good.png":
            return httpx.Response(200, content=icon, headers={"content-type": "image/png"})
        return httpx.Response(404)

    started = time.perf_counter()
    async with make_ctx(handler) as ctx:
        result = await net_favicon.favicon(ent("domain", "example.com"), ctx)
    assert time.perf_counter() - started < 2.0
    assert result.entities == [] and "time limit" in result.note

    async def quick(request):
        if request.url.path == "/":
            await asyncio.sleep(5)  # a slow home page does not hold up /favicon.ico
        if request.url.path == "/favicon.ico":
            return httpx.Response(200, content=icon, headers={"content-type": "image/x-icon"})
        return httpx.Response(404)

    started = time.perf_counter()
    async with make_ctx(quick) as ctx:
        result = await net_favicon.favicon(ent("domain", "example.com"), ctx)
    assert time.perf_counter() - started < 1.0
    (found,) = by_type(result.entities, "hash")
    assert found.value == "1836528006"


def test_html_tag_scanning_takes_linear_time():
    for text in ("<link " * 100_000, "<meta " + "a" * 500_000, "<link href=" + '"' * 500_000, ("<link " + "a" * 1990 + ">") * 250, "<" * 500_000):
        started = time.perf_counter()
        for tag in _util.html_tags(text, "link"):
            _util.tag_attrs(tag)
        for tag in _util.html_tags(text, "meta"):
            _util.tag_attrs(tag)
        assert time.perf_counter() - started < 0.5
    tags = list(_util.html_tags('<LINK rel="icon" href=/a.png><link\nrel=\'icon\' href="b&amp;c"><linker href=x>', "link"))
    assert [_util.tag_attrs(t) for t in tags] == [{"rel": "icon", "href": "/a.png"}, {"rel": "icon", "href": "b&c"}]


def test_inner_html_takes_linear_time_and_matches_the_first_closed_element():
    opening = '<div class="x"'
    hostile = '<div class="x">' * 40_000
    started = time.perf_counter()
    assert _util.inner_html(hostile, opening, "</div>", 2000) is None
    assert time.perf_counter() - started < 0.2
    text = '<div class="x" id=1>' + "a" * 3000 + '</div><div class="x">two</div>'
    assert _util.inner_html(text, opening, "</div>", 2000) == ("two", len(text))
    assert _util.inner_html(text, opening, "</div>", 5000)[0] == "a" * 3000


# ---------------------------------------------------------------- technology fingerprint
DEMO_HOME = """<!doctype html><html><head><title>Example Shop</title>
<meta name="generator" content="WordPress 6.4.2">
<link rel="icon" href="/icon.png">
<script src="https://example.com/wp-includes/js/jquery/jquery.min.js?ver=3.7.1"></script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-EXAMPLE123"></script>
</head><body>GTM-ABCD123 <a href="/wp-content/themes/x">x</a></body></html>"""
DEMO_HEADERS = {"server": "nginx/1.25.3", "x-powered-by": "PHP/8.2.1", "set-cookie": "wordpress_test_cookie=1; path=/"}

# pages built to make the bundled patterns backtrack (the reviewers' cases)
HOSTILE_PAGES = {
    "link href a.": ('<link href="' + "a." * 999 + "\n") * 300,
    "script src a/": ('<script src="' + "a/" * 999 + "\n") * 250,
    "div id a-": ('<div id="' + "a-" * 999 + "\n") * 250,
    "script spaces": ("<script " + " " * 1990 + "\n") * 250,
    "lt run": "<" * 500_000,
    "meta open": "<meta " * 100_000,
}


def test_every_bundled_pattern_compiles_under_regex():
    db = net_tech.database()
    assert db.skipped == 0 and len(db.techs) > 2000
    patterns = [p for t in db.techs.values() for p in t.html + t.script_src + t.url]
    patterns += [p for t in db.techs.values() for field in (t.headers, t.cookies, t.meta) for ps in field.values() for p in ps]
    compiled = [p.regex for p in patterns if p.regex is not None]
    assert len(compiled) > 3000 and all(isinstance(r, regex.Pattern) for r in compiled)


async def test_the_demo_page_still_gives_the_same_technologies():
    async with make_ctx(routes({"example.com/": html_page(DEMO_HOME, **DEMO_HEADERS)})) as ctx:
        result = await net_tech.technologies(ent("domain", "example.com"), ctx)
    (note,) = result.entities
    assert note.props["technologies"] == "WordPress 6.4.2, MySQL, PHP 8.2.1, Nginx 1.25.3, Google Analytics, jQuery"
    assert note.props["trackers"] == "G-EXAMPLE123, GTM-ABCD123"
    assert result.note is None


def test_a_pattern_that_takes_too_long_is_skipped():
    slow = net_tech.Pattern(regex=net_tech.compile_pattern(r"(a|aa)+$"))
    budget = net_tech.Budget(5.0)
    started = time.perf_counter()
    assert slow.match("a" * 40 + "b", budget) is None
    assert time.perf_counter() - started < net_tech.PATTERN_TIMEOUT + 0.2
    assert budget.timed_out == 1
    spent = net_tech.Budget(0.0)
    assert slow.match("aaa", spent) is None and spent.skipped == 1  # nothing left: not even tried


async def test_hostile_pages_neither_stall_the_engine_nor_overrun(monkeypatch):
    monkeypatch.setattr(net_tech, "PAGE_BUDGET", 1.5)
    net_tech.database()
    for label, body in HOSTILE_PAGES.items():
        async with make_ctx(routes({"example.com/": html_page(body)})) as ctx, LoopWatch() as watch:
            started = time.perf_counter()
            await net_tech.technologies(ent("domain", "example.com"), ctx)
            took = time.perf_counter() - started
        assert took < 1.5 + 1.0, f"{label}: {took:.2f} s"
        assert watch.worst < 0.1, f"{label}: event loop stalled {watch.worst:.3f} s"


async def test_a_page_that_runs_out_of_budget_says_so_and_keeps_the_header_answers(monkeypatch):
    monkeypatch.setattr(net_tech, "PAGE_BUDGET", 0.5)
    body = HOSTILE_PAGES["link href a."]
    async with make_ctx(routes({"example.com/": html_page(body, server="nginx/1.25.3")})) as ctx:
        result = await net_tech.technologies(ent("domain", "example.com"), ctx)
    (note,) = result.entities
    assert "Nginx 1.25.3" in note.props["technologies"]
    assert "could not be checked in time" in result.note


# ---------------------------------------------------------------- subdomain brute force
class CountingResolver(FakeResolver):
    """Holds each lookup for a while and records the most in flight at once."""

    def __init__(self, hold: float = 0.02):
        super().__init__()
        self.hold = hold
        self.now = 0
        self.most = 0

    async def query(self, name, rtype):
        self.calls.append((name, rtype))
        self.now += 1
        self.most = max(self.most, self.now)
        try:
            await asyncio.sleep(self.hold)
            return []
        finally:
            self.now -= 1


async def test_brute_force_keeps_three_lookups_in_flight_for_the_whole_engine(monkeypatch):
    monkeypatch.setattr(net_subdomains, "wordlist", lambda name: tuple(f"w{i}" for i in range(60)))
    resolver = CountingResolver()
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        await asyncio.gather(
            net_subdomains.subdomains(ent("domain", "example.com"), ctx),
            net_subdomains.subdomains(ent("domain", "example.org"), ctx),
        )
    assert resolver.most == net_subdomains.PARALLEL == 3
    assert len(resolver.calls) == 2 * (60 + 2)


async def test_brute_force_leaves_the_shared_pool_to_other_sources(monkeypatch):
    class SlowSystemLikeResolver(FakeResolver):
        # like the system resolver against slow name servers: each lookup holds a pool thread
        async def query(self, name, rtype):
            await blocking.run_blocking(time.sleep, 0.3, timeout=5.0)
            return []

    monkeypatch.setattr(net_subdomains, "wordlist", lambda name: tuple(f"w{i}" for i in range(40)))
    async with make_ctx(routes({}), resolver=SlowSystemLikeResolver()) as ctx:
        task = asyncio.ensure_future(net_subdomains.subdomains(ent("domain", "example.com"), ctx))
        await asyncio.sleep(0.5)
        waits = []
        for _ in range(5):  # another source's DNS lookup or TLS check
            started = time.perf_counter()
            await blocking.run_blocking(lambda: None, timeout=5.0)
            waits.append(time.perf_counter() - started)
            await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert max(waits) < 0.1, waits


# ---------------------------------------------------------------- RIPEstat
def ripe(data):
    return json_response({"status": "ok", "data": data, "messages": []})


async def test_as_neighbours_of_a_big_network_are_read(monkeypatch):
    rows = [{"asn": 64500 + (i % 12), "type": "left" if i % 2 else "right", "power": i % 50, "v4_peers": 1, "v6_peers": 0} for i in range(9000)]
    big = {"resource": "64496", "neighbour_counts": {"left": 4500, "right": 4500, "unique": 9000}, "neighbours": rows}
    assert len(json.dumps(big)) > 512 * 1024

    def handler(request):
        if request.url.path.endswith("/asn-neighbours/data.json"):
            return ripe(big)
        if request.url.path.endswith("/as-overview/data.json"):
            return ripe({"holder": "EXAMPLENET-AS - Example Net B.V.", "announced": True})
        return httpx.Response(404)

    root = ent("asn", "AS64496")
    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(root, ctx)
    note = next(e for e in result.entities if e.id == root.id)
    assert note.props["peers"] == "9000"
    assert len(by_type(result.entities, "asn")) > 1 and result.note is None

    # past the larger cap, the neighbours that arrived whole are still read
    monkeypatch.setattr(net_asn, "NEIGHBOURS_MAX_BYTES", 200 * 1024)
    big["neighbour_counts"] = None
    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(root, ctx)
    note = next(e for e in result.entities if e.id == root.id)
    assert note.props["peers"].endswith("+") and int(note.props["peers"][:-1]) > 1000
    assert len(by_type(result.entities, "asn")) > 1


# ---------------------------------------------------------------- certificates
def test_crtsh_link_uses_the_der_form_of_the_serial():
    assert net_common.crtsh_serial_url("8fedcba987654321") == "https://crt.sh/?serial=008fedcba987654321"
    assert net_common.crtsh_serial_url("fedcba987654321") == "https://crt.sh/?serial=0fedcba987654321"
    assert net_common.crtsh_serial_url("4ab0c5e11") == "https://crt.sh/?serial=04ab0c5e11"


def test_ct_answers_that_are_not_lists_are_readable_errors():
    for body in (b"null", b"5", b"true", b'{"a": 1}', b'"text"'):
        res = Fetched(url="https://crt.sh/", status=200, headers=httpx.Headers({"content-type": "application/json"}), body=body)
        with pytest.raises(SourceError, match="could not read"):
            domain.parse_ct_rows(res)


def _crt_row(serial, names):
    return {"id": int(serial, 16), "serial_number": serial, "common_name": names[0], "name_value": "\n".join(names), "not_before": "2026-03-02T00:00:00", "issuer_name": "O=Example Trust"}


def test_a_shared_certificate_does_not_feed_its_other_sites_into_the_run():
    few = ["example.com", "www.example.com", "example.org", "daniel-hart.example"]
    many = ["example.com", *(f"customer{i}.example.net" for i in range(12))]
    certs = crtsh_certificates([_crt_row("0a", few), _crt_row("0b", many)], "example.com")
    from engine.registry import Result

    out = Result()
    root = ent("domain", "example.com")
    notes = link_certificates(out, root, certs, "named on the same certificate (crt.sh)")
    linked = {e.value for e in by_type(out.entities, "domain")}
    assert linked == {"example.org", "daniel-hart.example"}  # the ordinary certificate's pivots only
    assert len(by_type(out.entities, "certificate")) == 2
    (note,) = notes
    assert "12 other sites" in note and "customer0.example.net" in note and "not linked" in note
    shared = next(c for c in certs if c.entity.value == "b")
    assert "customer11.example.net" in shared.entity.props["names"]  # still recorded on the certificate
    assert isinstance(shared, CtCertificate)


async def test_several_shared_certificates_give_one_short_note():
    rows = []
    for serial in ("0b", "0c", "0d", "0e", "0f"):  # a CDN's rotating certificates, all shared
        rows.append(_crt_row(serial, ["example.com", *(f"customer{i}.example.net" for i in range(40))]))
    async with make_ctx(routes({"crt.sh/": json_response(rows)})) as ctx:
        result = await domain.crtsh(ent("domain", "example.com"), ctx)
    assert result.note.count("other sites") == 1 and result.note.count("customer0.example.net") == 1
    assert "5 certificates also name 40 other sites" in result.note and "and 35 more" in result.note
    assert len(result.note) < 300  # 1178 characters when each certificate had its own sentence


async def test_crtsh_source_notes_a_shared_certificate():
    many = ["example.com", *(f"customer{i}.example.net" for i in range(11))]
    async with make_ctx(routes({"crt.sh/": json_response([_crt_row("0b", many)])})) as ctx:
        result = await domain.crtsh(ent("domain", "example.com"), ctx)
    assert not [d for d in by_type(result.entities, "domain") if d.value.endswith(".example.net")]
    assert "11 other sites" in result.note


def test_a_shared_certificate_served_by_the_site_links_only_its_own_names():
    tls = domain.TlsInfo(
        issuer="Example Trust",
        not_before="2026-01-02T00:00:00Z",
        not_after="2026-04-02T00:00:00Z",
        names=["example.com", "www.example.com", *(f"customer{i}.example.net" for i in range(15))],
        serial="0C",
        subject="example.com",
    )
    root = ent("domain", "example.com")
    out = domain.web_result(root, "example.com", None, tls)
    assert {d.value for d in by_type(out.entities, "domain") if d.id != root.id} == {"www.example.com"}
    assert "15 other sites" in out.note


# ---------------------------------------------------------------- services that said stop
async def test_greynoise_is_not_asked_again_in_a_run_once_it_says_stop():
    hits = []

    def handler(request):
        hits.append(request.url.path)
        return httpx.Response(429, text="slow down")

    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited):
            await net_greynoise.greynoise(ent("ip", "203.0.113.7"), ctx)
        with pytest.raises(SourceLimited, match="lookups a day"):
            await net_greynoise.greynoise(ent("ip", "203.0.113.8"), ctx)
    assert len(hits) == 1
    async with make_ctx(handler) as ctx:  # a new run asks again
        with pytest.raises(SourceLimited):
            await net_greynoise.greynoise(ent("ip", "203.0.113.9"), ctx)
    assert len(hits) == 2


async def test_hackertarget_is_not_asked_again_in_a_run_once_its_quota_is_used(monkeypatch):
    hits = []

    def handler(request):
        hits.append(request.url.path)
        return httpx.Response(200, text="API count exceeded - Increase Quota with Membership")

    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited, match="used up"):
            await domain.hackertarget(ent("domain", "example.com"), ctx)
        with pytest.raises(SourceLimited, match="used up"):
            await net_reverse_ip.reverse_ip(ent("ip", "203.0.113.7"), ctx)
        with pytest.raises(SourceLimited):
            await domain.hackertarget(ent("domain", "example.org"), ctx)
    assert hits == ["/hostsearch/"]


async def test_certspotter_is_not_asked_again_in_a_run_once_it_says_stop():
    hits = []

    def handler(request):
        hits.append(request.url.params["domain"])
        return httpx.Response(429, headers={"retry-after": "60"})

    async with make_ctx(handler) as ctx:
        for name in ("example.com", "example.org"):
            with pytest.raises(SourceLimited, match="60 seconds"):
                await net_certs.certspotter(ent("domain", name), ctx)
    assert hits == ["example.com"]


# ---------------------------------------------------------------- reverse IP
def test_reverse_ip_parsing_takes_linear_time():
    text = "\n".join(f"site{i}.example.com" for i in range(40_000))[: 512 * 1024]
    started = time.perf_counter()
    names = net_reverse_ip.parse_reverse_ip(text + "\nSITE1.example.com.\nnot a name\n")
    assert time.perf_counter() - started < 0.3
    assert len(names) == 20_000 and names[:2] == ["site0.example.com", "site1.example.com"]


# ---------------------------------------------------------------- packaging and descriptions
def test_the_engine_loads_without_the_regex_module():
    import subprocess
    import sys
    from pathlib import Path

    code = "import sys; sys.modules['regex'] = None; import engine.transforms; from engine.registry import REGISTRY; print('tech' in REGISTRY)"
    done = subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr[-2000:]
    assert done.stdout.strip() == "True"


def test_without_the_regex_module_the_technology_source_says_why(monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "regex", None)
    monkeypatch.setattr(net_tech, "_DB", None)
    with pytest.raises(SourceError, match="regex module"):
        net_tech.database()


def test_brute_force_descriptions_promise_no_fixed_rate():
    from engine.registry import REGISTRY

    for name in ("subdomains", "subdomains_large"):
        text = REGISTRY[name].description
        assert "at most 20 lookups a second" in text, text
    assert "stops at the time limit" in REGISTRY["subdomains_large"].description
