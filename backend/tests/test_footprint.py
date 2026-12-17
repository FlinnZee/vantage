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
