import httpx
import pytest
from conftest import ent, json_response, make_ctx

from engine.registry import SourceError, SourceLimited
from engine.transforms import footprint as fp


@pytest.mark.parametrize("name", ["john.doe", "john_doe", "J-D", "a", "x" * 40])
def test_valid_usernames(name):
    assert fp.valid_username(name)


@pytest.mark.parametrize(
    "name",
    ["evil.example#", "x@169.254.169.254#", "a:8080", "host:443", "../etc", "a/b", "...", "-_-", "x" * 41, "", "a b", "a%2fb", "a?b", "ü"],
)
def test_hostile_usernames_are_rejected(name):
    assert not fp.valid_username(name)
    assert fp.build_url("https://github.com/{u}", name) is None
    assert fp.build_url("https://{u}.substack.com", name) is None


def test_build_url_for_path_and_host_templates():
    assert fp.build_url("https://github.com/{u}", "john.doe") == "https://github.com/john.doe"
    assert fp.build_url("https://example.org/api?user={u}&x=1", "a_b") == "https://example.org/api?user=a_b&x=1"
    assert fp.build_url("https://{u}.substack.com", "JohnDoe") == "https://johndoe.substack.com"
    # dots, underscores and edge hyphens are not valid in a DNS label
    for name in ("john.doe", "john_doe", "-john", "john-"):
        assert fp.build_url("https://{u}.substack.com", name) is None


@pytest.mark.parametrize(
    "url, ok",
    [
        ("https://x.substack.com/", True),
        ("https://substack.com/", True),
        ("https://evil.example#.substack.com", False),
        ("https://x@169.254.169.254#.substack.com", False),
        ("https://substack.com.evil.example/", False),
        ("https://evilsubstack.com/", False),
        ("https://x.substack.com:8443/", True),
    ],
)
def test_host_check_after_formatting(url, ok):
    assert fp.host_ok(url, "substack.com") is ok


def test_fixed_host_rules():
    assert fp.fixed_host("https://{u}.substack.com") == "substack.com"
    assert fp.fixed_host("https://www.reddit.com/user/{u}/about.json") == "www.reddit.com"
    for bad in ("http://github.com/{u}", "https://x{u}.com", "https://a.{u}.com", "https://{u}.{u}.com"):
        with pytest.raises(ValueError):
            fp.fixed_host(bad)


def test_bundled_site_list():
    assert 60 <= len(fp.SITES) <= 90
    names = [s.name for s in fp.SITES]
    assert len(names) == len(set(names))
    for site in fp.SITES:
        assert site.url.startswith("https://") and site.check.startswith("https://")
        for template in (site.url, site.check):
            url = fp.build_url(template, "probe")
            if url is not None:
                assert fp.host_ok(url, fp.fixed_host(template))


def site(**kw) -> fp.Site:
    return fp.parse_site({"category": "Test", **kw})


async def run_scan(sites, handler, username="probe"):
    async with make_ctx(handler) as ctx:
        checks = await fp.scan(ctx.net, sites, username, deadline=5)
    return checks, fp.summarise(ent("username", username), username, checks)


async def test_present_marker_confirms_and_reads_extras():
    s = site(
        name="Api",
        url="https://api.example/u/{u}",
        check="https://api.example/v1/{u}",
        present=['"login":'],
        created=["created", "s"],
        avatar="avatar_url",
    )
    handler = lambda r: json_response({"login": "probe", "created": 1500000000, "avatar_url": "https://cdn.example/a.png"})
    checks, result = await run_scan([s], handler)
    (account,) = result.entities
    assert account.type == "account" and account.confidence == "confirmed"
    assert account.method == "public profile API"
    assert account.value == "https://api.example/u/probe" and account.url == account.value
    assert account.times[0].at == "2017-07-14T02:40:00Z"
    assert account.avatar == "https://cdn.example/a.png"
    assert account.props["username"] == "probe" and account.props["platform"] == "Api"
    assert result.edges[0].label == "account"


async def test_missing_present_marker_is_not_reported():
    s = site(name="Api", url="https://api.example/{u}", present=["g_rgProfileData"])
    _, result = await run_scan([s], lambda r: httpx.Response(200, text="<html>The specified profile could not be found.</html>"))
    assert result.entities == []


def page(title="Profile", body="hello", status=200):
    return httpx.Response(status, text=f"<html><head><title>{title}</title></head><body>{body}</body></html>", headers={"content-type": "text/html"})


async def test_status_only_site_outcomes():
    s = site(name="Plain", url="https://plain.example/{u}")
    cases = [
        (lambda r: page(), "likely"),
        (lambda r: page(status=404), None),
        (lambda r: page(title="Page Not Found"), None),
        (lambda r: page(body="Sorry, this page isn't available."), None),
        # i18n strings inside scripts are not the page saying "not found"
        (lambda r: page(body='<script>var t={"nf":"Page not found"}</script>Welcome'), "likely"),
    ]
    for handler, expected in cases:
        _, result = await run_scan([s], handler)
        got = result.entities[0].confidence if result.entities else None
        assert got == expected, handler


async def test_redirect_away_from_the_profile_is_not_a_hit():
    s = site(name="Plain", url="https://plain.example/{u}")

    def handler(request):
        if request.url.path == "/probe":
            return httpx.Response(302, headers={"location": "https://plain.example/login?next=/probe"})
        return page(title="Log in")

    _, result = await run_scan([s], handler)
    assert result.entities == []


async def test_redirect_that_keeps_the_name_is_followed():
    s = site(name="Plain", url="https://plain.example/{u}")

    def handler(request):
        if request.url.host == "plain.example":
            return httpx.Response(301, headers={"location": "https://www.plain.example/Probe/"})
        return page()

    _, result = await run_scan([s], handler)
    assert result.entities and result.entities[0].confidence == "likely"


async def test_redirects_never_leave_the_site():
    s = site(name="Plain", url="https://plain.example/{u}")
    hosts = []

    def handler(request):
        hosts.append(request.url.host)
        return httpx.Response(302, headers={"location": "https://169.254.169.254/latest/meta-data/probe"})

    _, result = await run_scan([s], handler)
    assert result.entities == []
    assert hosts == ["plain.example"]


async def test_absent_marker_site():
    s = site(name="Tg", url="https://tg.example/{u}", absent=["<title>Tg Messenger</title>"])
    _, result = await run_scan([s], lambda r: httpx.Response(200, text="<title>Tg Messenger</title>"))
    assert result.entities == []
    _, result = await run_scan([s], lambda r: page(title="Tg: Contact @probe"))
    assert result.entities[0].confidence == "likely"
    assert result.entities[0].method == "no not-found marker on the profile page"


async def test_username_pattern_skips_sites():
    s = site(name="Strict", url="https://strict.example/{u}", regex="^[a-z]{10,}$")
    calls = []
    checks, result = await run_scan([s, site(name="Plain", url="https://plain.example/{u}")], lambda r: calls.append(r.url.host) or page())
    assert checks[0].state == "skipped"
    assert calls == ["plain.example"]
    assert result.note is None


async def test_unchecked_sites_are_counted_not_fatal():
    sites = [site(name=f"S{i}", url=f"https://s{i}.example/{{u}}") for i in range(7)]

    def handler(request):
        host = request.url.host
        if host == "s0.example":
            return page()
        if host == "s1.example":
            return httpx.Response(403)
        if host == "s2.example":
            return httpx.Response(503)
        if host == "s3.example":
            return httpx.Response(429)
        if host == "s4.example":
            raise httpx.ConnectTimeout("slow")
        return page(status=404)

    _, result = await run_scan(sites, handler)
    assert len(result.entities) == 1
    assert result.note == "4 of 7 sites could not be checked"


async def test_rate_limited_everywhere_is_limited():
    sites = [site(name=f"S{i}", url=f"https://s{i}.example/{{u}}") for i in range(5)]
    with pytest.raises(SourceLimited):
        await run_scan(sites, lambda r: httpx.Response(429))


async def test_nothing_reachable_is_an_error():
    sites = [site(name=f"S{i}", url=f"https://s{i}.example/{{u}}") for i in range(3)]

    def handler(request):
        raise httpx.ConnectError("down")

    with pytest.raises(SourceError):
        await run_scan(sites, handler)


async def test_transform_rejects_bad_usernames():
    async with make_ctx(lambda r: page()) as ctx:
        with pytest.raises(SourceError):
            await fp.footprint(ent("username", "evil.example#"), ctx)


@pytest.mark.parametrize(
    "url, name, in_host, expected",
    [
        ("https://plain.example/probe", "probe", False, True),
        ("https://plain.example/Probe/", "probe", False, True),
        ("https://www.youtube.com/@probe", "probe", False, True),
        ("https://launchpad.net/~probe", "probe", False, True),
        ("https://news.ycombinator.com/user?id=probe", "probe", False, True),
        ("https://plain.example/login?next=/probe", "probe", False, False),
        ("https://plain.example/probes", "probe", False, False),
        # a one-letter name must not match just because the letter appears somewhere
        ("https://sourceforge.net/about", "a", False, False),
        ("https://www.kaggle.com/", "www", False, False),
        ("https://probe.substack.com/", "probe", True, True),
        # "sub" is not the publication just because it is inside "substack"
        ("https://substack.com/?no_pub=sub", "sub", True, False),
    ],
)
def test_stays_on_profile_needs_the_whole_name(url, name, in_host, expected):
    assert fp.stays_on_profile(url, name, in_host=in_host) is expected


async def test_host_site_redirected_to_its_home_page_is_not_a_hit():
    s = site(name="Blog", url="https://{u}.blog.example")

    def handler(request):
        if request.url.host == "sub.blog.example":
            return httpx.Response(302, headers={"location": "https://blog.example/?missing=sub"})
        return page(title="Start your blog")

    _, result = await run_scan([s], handler, username="sub")
    assert result.entities == []


# ---------------------------------------------------------------- WhatsMyName
import asyncio  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import time  # noqa: E402
from collections import Counter  # noqa: E402

from engine.net import PER_HOST  # noqa: E402
from engine.registry import REGISTRY  # noqa: E402
from engine.settings import Settings  # noqa: E402


def wmn(**kw) -> dict:
    base = {
        "name": "Example Site",
        "uri_check": "https://example.org/u/{account}",
        "e_code": 200,
        "e_string": "profile-header",
        "m_code": 404,
        "m_string": "Not Found",
        "known": ["someone"],
        "cat": "social",
    }
    base.update(kw)
    return base


def test_bundled_whatsmyname_list_is_filtered_and_attributed():
    raw = json.loads(fp.WMN_PATH.read_text(encoding="utf-8"))
    by_name = {s["name"]: s for s in raw["sites"]}
    assert len(fp.WMN_SITES) >= 400
    for site in fp.WMN_SITES:
        entry = by_name[site.name]
        assert entry["cat"] != fp.NSFW and entry.get("valid", True) is not False
        assert not entry.get("post_body") and not entry.get("protection")
        assert {k.lower() for k in entry.get("headers", {})} <= {"accept", "accept-language"}
        assert site.check.startswith("https://") and site.url.startswith("https://")
        assert site.rule is not None and site.listed_by == "WhatsMyName"
    assert "HudsonRock" not in {s.name for s in fp.WMN_SITES}
    skipped = fp.WMN_SKIPPED
    assert skipped["NSFW"] == sum(1 for s in raw["sites"] if s["cat"] == fp.NSFW)
    own_hosts = {fp._bare_host(t) for s in fp.SITES for t in (s.url, s.check)}
    assert not any(fp._bare_host(s.url) in own_hosts for s in fp.WMN_SITES)
    assert str(len(fp.WMN_SITES)) in REGISTRY["whatsmyname"].description
    assert REGISTRY["footprint"].description == f"Looks for a profile with exactly this username on {len(fp.SITES)} sites"
    # the attribution names the licence, the authors and this exact copy of the file
    notice = (fp.WMN_PATH.parent / "ATTRIBUTION.md").read_text(encoding="utf-8")
    assert "CC BY-SA 4.0" in notice and "Micah Hoffman" in notice and "WhatsMyName" in notice
    assert hashlib.sha256(fp.WMN_PATH.read_bytes()).hexdigest() in notice
    assert raw["license"][0].startswith("Copyright")


@pytest.mark.parametrize(
    "entry, reason",
    [
        (wmn(valid=False), "marked not valid"),
        (wmn(cat="xx NSFW xx"), "NSFW"),
        (wmn(post_body='{"u":"{account}"}', headers={"Content-Type": "application/json"}), "needs a POST request"),
        (wmn(protection=["cloudflare"]), "anti-automation protection"),
        (wmn(headers={"User-Agent": "Mozilla/5.0 (X11; Linux) Firefox/128.0"}), "needs special request headers"),
        (wmn(headers={"Cookie": "accept_rules=true;"}), "needs special request headers"),
        (wmn(uri_check="http://example.org/u/{account}"), "plain http"),
        (wmn(uri_check="https://cavalier.hudsonrock.com/api/search?username={account}"), "leaked data"),
    ],
)
def test_whatsmyname_entries_left_out(entry, reason):
    with pytest.raises(fp.Skip, match=reason):
        fp.parse_wmn(entry)


def test_whatsmyname_entry_parsing():
    s = fp.parse_wmn(wmn(uri_pretty="https://example.org/@{account}", headers={"Accept": "application/json"}, strip_bad_char="."))
    assert s.check == "https://example.org/u/{u}" and s.url == "https://example.org/@{u}" and s.category == "Social"
    assert s.rule.accept == "application/json" and s.rule.strip == "."
    with pytest.raises(ValueError):
        fp.parse_wmn(wmn(uri_check="https://{account}.{account}.example.org/"))
    with pytest.raises(ValueError):
        fp.parse_wmn(wmn(e_code=200, m_code=200, e_string="x", m_string="x"))


def test_duplicates_of_own_sites_are_dropped():
    own = [site(name="Plain", url="https://www.plain.example/{u}")]
    extra = [
        fp.parse_wmn(wmn(name="plain", uri_check="https://other.example/{account}")),
        fp.parse_wmn(wmn(name="Mirror", uri_check="https://plain.example/api/{account}")),
        fp.parse_wmn(wmn(name="New", uri_check="https://new.example/{account}")),
    ]
    assert [s.name for s in fp.without_duplicates(extra, own)] == ["New"]


async def rule_result(entry: dict, response, username="probe"):
    calls = []

    def handler(request):
        calls.append(request)
        return response(request) if callable(response) else response

    async with make_ctx(handler) as ctx:
        checks = await fp.scan(ctx.net, [fp.parse_wmn(entry)], username, deadline=5)
    found = [c for c in checks if c.state == "found"]
    result = fp.summarise(ent("username", username), username, found)
    return checks[0], result, calls


async def test_whatsmyname_rules():
    found_page = page(body='<div class="profile-header">probe</div>')
    check, result, _ = await rule_result(wmn(), found_page)
    (account,) = result.entities
    assert check.state == "found" and account.confidence == "likely" and account.method == "WhatsMyName check on the profile page"
    assert account.value == "https://example.org/u/probe" and account.props["site_list"] == "WhatsMyName"

    api = wmn(uri_check="https://api.example.org/users/{account}", uri_pretty="https://example.org/{account}", e_string='"id":')
    check, result, _ = await rule_result(api, json_response({"id": 1}))
    assert result.entities[0].confidence == "confirmed" and result.entities[0].value == "https://example.org/probe"
    # a third-party tracker's answer is not the site's own word
    tracker = wmn(uri_check="https://tracker.example.net/{account}", uri_pretty="https://example.org/{account}", e_string='"id":')
    check, result, _ = await rule_result(tracker, json_response({"id": 1}))
    assert result.entities[0].confidence == "likely"

    outcomes = [
        (page(status=404, body="Not Found"), "absent"),
        (page(body="nothing to see"), "absent"),
        # the missing marker only counts with the missing status (404 here)
        (page(body="profile-header Not Found"), "found"),
        (httpx.Response(429), "limited"),
        (httpx.Response(403), "unchecked"),
        (page(title="Just a moment...", body="cf-chl-widget"), "unchecked"),
    ]
    for response, expected in outcomes:
        check, _, _ = await rule_result(wmn(), response)
        assert check.state == expected, (response, check.state)
    # same status for both and both markers on the page: the missing marker wins
    both = wmn(m_code=200, m_string="Not Found")
    check, _, _ = await rule_result(both, page(body="profile-header Not Found"))
    assert check.state == "absent"


async def test_whatsmyname_rules_read_the_first_answer_only():
    entry = wmn(uri_check="https://osu.example/users/{account}", e_code=302, e_string="", m_code=404, m_string="User not found")
    check, result, calls = await rule_result(entry, httpx.Response(302, headers={"location": "https://osu.example/users/12345"}))
    assert check.state == "found" and len(calls) == 1
    check, _, calls = await rule_result(entry, page(status=404, body="User not found"))
    assert check.state == "absent" and len(calls) == 1


async def test_whatsmyname_requests_use_our_user_agent_and_strip_characters():
    entry = wmn(strip_bad_char=".", headers={"Accept": "application/json", "Accept-Language": "en"})
    check, _, calls = await rule_result(entry, page(body="profile-header"), username="daniel.hart")
    (request,) = calls
    assert request.url.path == "/u/danielhart" and check.profile == "https://example.org/u/danielhart"
    assert request.headers["user-agent"] == Settings().user_agent
    assert request.headers["accept"] == "application/json" and request.headers["accept-language"] == "en"


def test_scan_limit_leaves_room_for_other_sources():
    assert fp.scan_limit(16) == 12 and fp.scan_limit(32) == 24 and fp.scan_limit(64) == fp.MAX_PARALLEL_CHECKS == 32
    assert fp.scan_limit(4) == 3 and fp.scan_limit(1) == 2


async def test_scan_stays_within_its_limits_and_is_fast_at_full_size():
    """Every bundled site against an engine answering in 20 ms: one request per site, never
    more than scan_limit() in flight or PER_HOST on one host, done in a couple of seconds."""
    live = Counter()
    peak = {"all": 0, "host": 0}
    requests = Counter()

    async def handler(request):
        host = request.url.host
        requests[str(request.url)] += 1
        live["all"] += 1
        live[host] += 1
        peak["all"] = max(peak["all"], live["all"])
        peak["host"] = max(peak["host"], live[host])
        try:
            await asyncio.sleep(0.02)
            return httpx.Response(404, text="Not Found")
        finally:
            live["all"] -= 1
            live[host] -= 1

    settings = Settings(timeout=5.0, concurrency=16)
    async with make_ctx(handler, settings=settings) as ctx:
        started = time.monotonic()
        checks = await fp.scan(ctx.net, fp.SITES + fp.WMN_SITES, "daniel-hart", deadline=30)
        took = time.monotonic() - started
    attempted = [c for c in checks if c.state != "skipped"]
    assert len(attempted) >= 500 and all(c.state == "absent" for c in attempted)
    assert peak["all"] <= fp.scan_limit(16) and peak["host"] <= PER_HOST
    # one request per site, each to its own address with its query intact
    assert max(requests.values()) == 1 and sum(requests.values()) == len(attempted)
    assert "https://archive.org/advancedsearch.php?q=daniel-hart&output=json" in requests
    assert took < 5, took


async def test_a_slow_site_counts_as_unchecked_without_holding_up_the_rest():
    slow = site(name="Slow", url="https://slow.example/{u}")
    fast = [site(name=f"F{i}", url=f"https://f{i}.example/{{u}}") for i in range(5)]

    async def handler(request):
        if request.url.host == "slow.example":
            await asyncio.sleep(10)
        return page()

    async with make_ctx(handler) as ctx:
        started = time.monotonic()
        checks = await fp.scan(ctx.net, [slow, *fast], "probe", deadline=5, per_site=0.2)
    assert time.monotonic() - started < 2
    assert checks[0].state == "unchecked" and all(c.state == "found" for c in checks[1:])


async def test_a_data_update_can_swap_the_list(tmp_path):
    before = (fp.WMN_SITES, fp.WMN_SKIPPED)
    path = tmp_path / "wmn-data.json"
    path.write_text(json.dumps({"license": [], "authors": ["x"], "categories": ["social"], "sites": [wmn(), wmn(cat="xx NSFW xx", name="N")]}))
    try:
        assert fp.use_wmn(path) == 1
        assert [s.name for s in fp.WMN_SITES] == ["Example Site"] and fp.WMN_SKIPPED["NSFW"] == 1
        assert fp.use_wmn(tmp_path / "missing.json") == 0 and len(fp.WMN_SITES) == 1

        async with make_ctx(lambda r: page(body='<div class="profile-header">x</div>')) as ctx:
            result = await fp.whatsmyname(ent("username", "daniel-hart"), ctx)
        (account,) = result.entities
        assert account.value == "https://example.org/u/daniel-hart" and account.props["site_list"] == "WhatsMyName"
    finally:
        fp.WMN_SITES, fp.WMN_SKIPPED = before


def test_whatsmyname_sites_get_a_shorter_wait():
    assert fp.wmn_site_timeout(10) == 6 and fp.wmn_site_timeout(3) == 4 and fp.wmn_site_timeout(30) == 18


async def test_check_urls_keep_their_query():
    s = site(name="Api", url="https://api.example/u/{u}", check="https://api.example/v1/users?name={u}&kind=x", present=['"id":'])
    seen = []

    def handler(request):
        seen.append(str(request.url))
        return json_response({"id": 1})

    checks, _ = await run_scan([s], handler)
    assert seen == ["https://api.example/v1/users?name=probe&kind=x"] and checks[0].state == "found"


async def test_sites_not_reached_in_time_are_named_in_the_note():
    sites = [site(name=f"S{i}", url=f"https://s{i}.example/{{u}}") for i in range(6)]

    async def handler(request):
        await asyncio.sleep(0.15)
        return page()

    async with make_ctx(handler) as ctx:
        checks = await fp.scan(ctx.net, sites, "probe", deadline=0.25, parallel=2)
    result = fp.summarise(ent("username", "probe"), "probe", checks)
    assert len(result.entities) == 2 and sum(c.late for c in checks) == 4
    assert result.note.startswith("4 of 6 sites could not be checked, 4 of them because time ran out")


async def test_both_site_lists_share_one_limit_per_run():
    """footprint and whatsmyname run side by side in a run; together they stay within
    scan_limit(), so the run's other sources keep a quarter of the request slots."""
    live = {"n": 0, "peak": 0}

    async def handler(request):
        live["n"] += 1
        live["peak"] = max(live["peak"], live["n"])
        try:
            await asyncio.sleep(0.01)
            return httpx.Response(404)
        finally:
            live["n"] -= 1

    own = [site(name=f"A{i}", url=f"https://a{i}.example/{{u}}") for i in range(40)]
    listed = [fp.parse_wmn(wmn(name=f"B{i}", uri_check=f"https://b{i}.example/{{account}}")) for i in range(40)]
    async with make_ctx(handler, settings=Settings(timeout=5.0, concurrency=8)) as ctx:
        await asyncio.gather(fp.scan(ctx.net, own, "probe", deadline=10), fp.scan(ctx.net, listed, "probe", deadline=10))
    assert live["peak"] == fp.scan_limit(8) == 6


def test_whatsmyname_profiles_meet_other_sources_on_one_node():
    twitch = fp.parse_wmn(wmn(uri_check="https://tracker.example.net/{account}", uri_pretty="https://twitch.tv/{account}/"))
    tiktok = fp.parse_wmn(wmn(uri_check="https://www.tiktok.com/@{account}?lang=en"))
    keep = fp.parse_wmn(wmn(uri_check="https://example.org/user?id={account}&lang=en"))
    assert fp.build_url(twitch.url, "daniel_hart") == "https://twitch.tv/daniel_hart"
    assert fp.build_url(tiktok.url, "daniel.hart") == "https://www.tiktok.com/@daniel.hart"
    assert tiktok.check.endswith("?lang=en")  # what is asked for stays as the list wrote it
    assert keep.url == "https://example.org/user?id={u}&lang=en"
