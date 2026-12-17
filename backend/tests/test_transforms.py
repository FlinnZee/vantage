"""Real transforms against canned answers. No test here touches the network."""
import httpx
import pytest
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes

from engine.registry import SourceError, SourceLimited, SourceSkipped
from engine.resolver import DnsError
from engine.transforms import crypto, domain, email, github, ip, mail, phone, rdap
from engine.transforms._util import iso_time

# ---------------------------------------------------------------- github
OCTOCAT = {
    "login": "octocat",
    "type": "User",
    "name": "The Octocat",
    "company": "@github",
    "blog": "https://github.blog",
    "location": "San Francisco",
    "email": "Octo@Example.com",
    "twitter_username": "octo_tw",
    "html_url": "https://github.com/octocat",
    "avatar_url": "https://avatars.githubusercontent.com/u/583231?v=4",
    "followers": 100,
    "public_repos": 8,
    "created_at": "2011-01-25T18:44:36Z",
}


async def test_github_profile():
    handler = routes({"api.github.com/users/octocat": json_response(OCTOCAT)})
    async with make_ctx(handler) as ctx:
        result = await github.github_profile(ent("username", "octocat"), ctx)
    (gh,) = [e for e in result.entities if e.type == "account" and e.label == "GitHub"]
    assert gh.confidence == "confirmed" and gh.method == "GitHub API"
    assert gh.url == "https://github.com/octocat" and gh.avatar.startswith("https://avatars.")
    assert gh.times[0].label == "GitHub account created" and gh.times[0].at == "2011-01-25T18:44:36Z"
    (person,) = by_type(result.entities, "person")
    assert person.label == "The Octocat"
    assert by_type(result.entities, "org")[0].value == "github"
    assert by_type(result.entities, "location")[0].confidence == "likely"
    assert by_type(result.entities, "email")[0].value == "octo@example.com"
    assert by_type(result.entities, "domain")[0].value == "github.blog"
    assert [u.value for u in by_type(result.entities, "username")] == ["octo_tw"]
    assert {e.label for e in result.edges} >= {"account", "identity", "works at", "location", "email", "website", "handle"}


async def test_github_missing_user_is_empty_and_rate_limit_is_limited():
    async with make_ctx(routes({})) as ctx:
        assert (await github.github_profile(ent("username", "nobody"), ctx)).entities == []
    limited = routes({"api.github.com/users/octocat": httpx.Response(403, headers={"x-ratelimit-remaining": "0"})})
    async with make_ctx(limited) as ctx:
        with pytest.raises(SourceLimited):
            await github.github_profile(ent("username", "octocat"), ctx)


def test_github_only_accepts_valid_logins():
    t = github.github_profile
    assert github._is_login(ent("username", "octo-cat"))
    assert not github._is_login(ent("username", "john.doe"))
    assert not github._is_login(ent("username", "-bad"))
    assert t is not None


async def test_commit_emails_from_events():
    events = [
        {
            "type": "PushEvent",
            "repo": {"name": "octocat/hello"},
            "payload": {
                "commits": [
                    {"author": {"email": "octo@example.com", "name": "Octo"}},
                    {"author": {"email": "octo@example.com", "name": "Octo"}},
                    {"author": {"email": "583231+octocat@users.noreply.github.com", "name": "Octo"}},
                ]
            },
        },
        {"type": "WatchEvent"},
    ]
    handler = routes({"api.github.com/users/octocat/events/public": json_response(events)})
    async with make_ctx(handler) as ctx:
        result = await github.github_emails(ent("username", "octocat"), ctx)
    (mailbox,) = by_type(result.entities, "email")
    assert mailbox.value == "octo@example.com" and mailbox.confidence == "confirmed"
    assert mailbox.method == "public commit metadata" and mailbox.props["commits"] == "2"
    assert any(edge.label == "commit email" for edge in result.edges)


async def test_commit_emails_fall_back_to_patches():
    sha = "a" * 40
    events = [{"type": "PushEvent", "repo": {"name": "octocat/hello"}, "payload": {"head": sha}}]
    patch = f"From {sha} Mon Sep 17 00:00:00 2001\nFrom: Octo Cat <octo@example.com>\nDate: x\n"
    handler = routes(
        {
            "api.github.com/users/octocat/events/public": json_response(events),
            f"github.com/octocat/hello/commit/{sha}.patch": httpx.Response(200, text=patch),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await github.github_emails(ent("username", "octocat"), ctx)
    assert [e.value for e in by_type(result.entities, "email")] == ["octo@example.com"]


# ---------------------------------------------------------------- email
ANALYTICS = {
    "ExposedBreaches": {
        "breaches_details": [
            {
                "breach": "ExampleShop",
                "xposed_date": "2021",
                "xposed_data": "Email addresses;Names;Passwords",
                "xposed_records": 120000,
                "domain": "exampleshop.example",
                "password_risk": "plaintext",
            },
            {"breach": "Forum", "xposed_date": "2016", "xposed_data": "Email addresses;Usernames"},
        ]
    }
}


async def test_breaches_from_analytics():
    handler = routes({"api.xposedornot.com/v1/breach-analytics": json_response(ANALYTICS)})
    async with make_ctx(handler) as ctx:
        result = await email.xposedornot(ent("email", "a@example.com"), ctx)
    shop, forum = by_type(result.entities, "breach")
    assert shop.value == "ExampleShop" and shop.findings[0].severity == "high"
    assert shop.findings[0].value == "ExampleShop (2021)"
    assert shop.props["exposed"] == "email addresses, names, passwords" and shop.props["records"] == "120,000"
    assert shop.times[0].at == "2021"
    assert forum.findings[0].severity == "medium"
    serialised = str([e.to_dict() for e in result.entities])
    assert "plaintext" not in serialised


async def test_breaches_fall_back_to_check_email():
    handler = routes(
        {
            "api.xposedornot.com/v1/breach-analytics": httpx.Response(502),
            "api.xposedornot.com/v1/check-email/a@example.com": json_response({"breaches": [["Adobe", "LinkedIn"]]}),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await email.xposedornot(ent("email", "a@example.com"), ctx)
    assert [b.value for b in result.entities] == ["Adobe", "LinkedIn"]


async def test_check_email_quotes_the_address():
    paths = []

    def handler(request):
        paths.append(request.url.raw_path.decode())
        if request.url.path.startswith("/v1/breach-analytics"):
            return httpx.Response(502)
        return json_response({"breaches": [["Adobe"]]})

    async with make_ctx(handler) as ctx:
        await email.xposedornot(ent("email", "a%2f..%2fx@example.com"), ctx)
    assert paths[-1] == "/v1/check-email/a%252f..%252fx@example.com"


async def test_no_breaches():
    handler = routes({"api.xposedornot.com/v1/breach-analytics": json_response({"Error": "Not found"}, 404)})
    async with make_ctx(handler) as ctx:
        assert (await email.xposedornot(ent("email", "a@example.com"), ctx)).entities == []


async def test_email_recon_on_a_company_domain():
    resolver = FakeResolver({("corp.example", "MX"): ["aspmx.l.google.com", "alt1.aspmx.l.google.com"]})
    handler = routes({"www.gravatar.com/avatar/" + email.sha256_hex("jane.doe@corp.example"): httpx.Response(200)})
    async with make_ctx(handler, resolver=resolver) as ctx:
        result = await email.email_recon(ent("email", "jane.doe@corp.example"), ctx)
    assert by_type(result.entities, "domain")[0].value == "corp.example"
    assert by_type(result.entities, "org")[0].value == "Google Workspace"
    (guess,) = by_type(result.entities, "username")
    assert guess.value == "jane.doe" and guess.confidence == "unverified"
    assert any(e.avatar for e in by_type(result.entities, "email"))


async def test_email_recon_on_free_mail_and_role_accounts():
    async with make_ctx(routes({})) as ctx:
        result = await email.email_recon(ent("email", "info@gmail.com"), ctx)
    assert by_type(result.entities, "domain") == [] and by_type(result.entities, "username") == []
    assert by_type(result.entities, "email")[0].props["mail_provider"].startswith("gmail.com")


async def test_gravatar_profile_v3():
    profile = {
        "profile_url": "https://gravatar.com/janedoe",
        "display_name": "Jane Doe",
        "avatar_url": "https://0.gravatar.com/avatar/x",
        "location": "Colombo",
        "verified_accounts": [
            {"service_label": "GitHub", "url": "https://github.com/jdoe-dev", "is_hidden": False},
            {"service_label": "Hidden", "url": "https://example.com/h", "is_hidden": True},
        ],
        "links": [{"label": "Blog", "url": "https://jane.example"}],
    }
    handler = routes({"api.gravatar.com/v3/profiles/" + email.sha256_hex("jane@corp.example"): json_response(profile)})
    async with make_ctx(handler) as ctx:
        result = await email.gravatar_profile(ent("email", "jane@corp.example"), ctx)
    accounts = {a.label: a for a in by_type(result.entities, "account")}
    assert set(accounts) == {"Gravatar", "GitHub"}
    assert accounts["GitHub"].confidence == "confirmed" and accounts["GitHub"].props["username"] == "jdoe-dev"
    assert by_type(result.entities, "username")[0].value == "jdoe-dev"
    assert by_type(result.entities, "person")[0].label == "Jane Doe"
    assert by_type(result.entities, "location")[0].value == "Colombo"
    assert by_type(result.entities, "url")[0].value == "https://jane.example"


async def test_gravatar_legacy_fallback():
    legacy = {"entry": [{"profileUrl": "https://gravatar.com/jd", "displayName": "jd", "accounts": [{"url": "https://x.com/jd_x", "username": "jd_x", "verified": "false", "shortname": "twitter"}]}]}
    handler = routes(
        {
            "api.gravatar.com/v3/profiles/" + email.sha256_hex("jd@corp.example"): httpx.Response(401),
            f"en.gravatar.com/{email.md5_hex('jd@corp.example')}.json": json_response(legacy),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await email.gravatar_profile(ent("email", "jd@corp.example"), ctx)
    linked = [a for a in by_type(result.entities, "account") if a.label != "Gravatar"]
    assert linked[0].confidence == "likely" and by_type(result.entities, "username")[0].value == "jd_x"
    assert by_type(result.entities, "person") == []  # "jd" is a handle, not a full name


async def test_disposable_domains():
    result = await email.disposable_email(ent("email", "x@mailinator.com"), None)
    assert result.entities[0].findings[0].severity == "medium"
    assert (await email.disposable_email(ent("email", "x@corp.example"), None)).entities == []
    assert len(email.DISPOSABLE) >= 140


# ---------------------------------------------------------------- mail security
async def test_mail_security_findings():
    resolver = FakeResolver({("corp.example", "TXT"): ["v=spf1 include:_spf.google.com ~all"], ("_dmarc.corp.example", "TXT"): []})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await mail.mail_security(ent("domain", "corp.example"), ctx)
    findings = {f.label: f for f in result.entities[0].findings}
    assert findings["No DMARC record"].severity == "medium"
    assert "No SPF record" not in findings

    resolver = FakeResolver({("corp.example", "TXT"): ["v=spf1 -all"], ("_dmarc.corp.example", "TXT"): ["v=DMARC1; p=reject; rua=mailto:x@corp.example"]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await mail.mail_security(ent("email", "a@corp.example"), ctx)
    assert [f.severity for f in result.entities[0].findings] == ["info"]
    assert mail.spf_findings("d", ["v=spf1 +all"])[0].severity == "high"
    assert mail.dmarc_findings("d", ["v=DMARC1; p=none"])[0].severity == "low"


def test_mail_security_applies_to_company_domains_only():
    assert mail._applies(ent("email", "a@corp.example"))
    assert not mail._applies(ent("email", "a@gmail.com"))
    assert mail._applies(ent("domain", "corp.example"))
    assert not mail._applies(ent("domain", "www.corp.example"))


# ---------------------------------------------------------------- ip
async def test_ip_geo_falls_back_and_flags_hosting():
    handler = routes(
        {
            "ipwho.is/203.0.113.7": httpx.Response(500),
            "ipapi.co/203.0.113.7/json/": json_response(
                {"city": "Frankfurt", "region": "Hesse", "country_name": "Germany", "country_code": "DE", "latitude": 50.11, "longitude": 8.68, "asn": "AS14061", "org": "DigitalOcean, LLC"}
            ),
        }
    )
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceSkipped):
            await ip.ip_geo(ent("ip", "10.0.0.1"), ctx)
    # 203.0.113.0/24 is documentation space, so patch the public check for this one test
    async with make_ctx(handler) as ctx:
        original = ip.public_ip
        ip.public_ip = lambda v: v
        try:
            result = await ip.ip_geo(ent("ip", "203.0.113.7"), ctx)
        finally:
            ip.public_ip = original
    (place,) = by_type(result.entities, "location")
    assert place.geo.precision == "city" and place.geo.lat == 50.11 and place.confidence == "likely"
    assert by_type(result.entities, "org")[0].props["asn"] == "AS14061"
    ip_note = by_type(result.entities, "ip")[0]
    assert ip_note.geo is not None and ip_note.findings[0].label == "Hosting or datacenter network"


async def test_ip_geo_both_down_is_an_error():
    handler = routes({"ipwho.is/8.8.8.8": httpx.Response(429), "ipapi.co/8.8.8.8/json/": httpx.Response(429)})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited):
            await ip.ip_geo(ent("ip", "8.8.8.8"), ctx)


async def test_internetdb():
    data = {"ports": [443, 22, 80], "vulns": [f"CVE-2023-{i:04d}" for i in range(20)], "tags": ["vpn", "cloud"], "cpes": ["cpe:/a:nginx:nginx:1.18"], "hostnames": ["dns.google"]}
    handler = routes({"internetdb.shodan.io/8.8.8.8": json_response(data)})
    async with make_ctx(handler) as ctx:
        result = await ip.internetdb(ent("ip", "8.8.8.8"), ctx)
    (svc,) = by_type(result.entities, "service")
    assert svc.label == "3 open ports" and svc.props["ports"] == "22, 80, 443"
    vulns = [f for f in svc.findings if f.label == "Possible vulnerability (version based)"]
    assert len(vulns) == 15 and all(f.severity == "high" for f in vulns)
    assert any(f.label == "More possible vulnerabilities" for f in svc.findings)
    note = by_type(result.entities, "ip")[0]
    assert [f.label for f in note.findings] == ["VPN endpoint"]
    assert by_type(result.entities, "domain")[0].value == "dns.google"


async def test_tor_exit_list_is_cached():
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(200, text="185.220.101.1\n8.8.4.4\n# comment\n")

    ip.TOR_CACHE.clear()
    async with make_ctx(handler) as ctx:
        hit = await ip.tor_exit(ent("ip", "185.220.101.1"), ctx)
        miss = await ip.tor_exit(ent("ip", "1.1.1.1"), ctx)
    ip.TOR_CACHE.clear()
    assert hit.entities[0].findings[0].severity == "high" and miss.entities == []
    assert len(calls) == 1


async def test_empty_tor_exit_list_is_not_cached():
    answers = iter(["", "185.220.101.1\n"])
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(200, text=next(answers))

    ip.TOR_CACHE.clear()
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceError):
            await ip.tor_exit(ent("ip", "185.220.101.1"), ctx)
        hit = await ip.tor_exit(ent("ip", "185.220.101.1"), ctx)
    ip.TOR_CACHE.clear()
    assert len(calls) == 2 and hit.entities[0].props["tor_exit"] == "yes"


async def test_reverse_dns():
    resolver = FakeResolver({("8.8.8.8", "PTR"): ["dns.google."]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await ip.reverse_dns(ent("ip", "8.8.8.8"), ctx)
    assert [e.value for e in result.entities] == ["dns.google"]


# ---------------------------------------------------------------- domain
async def test_dns_records_and_parent_domain():
    resolver = FakeResolver(
        {
            ("www.corp.example", "A"): ["93.184.216.34"],
            ("www.corp.example", "AAAA"): DnsError("timed out"),
            ("www.corp.example", "MX"): [],
            ("www.corp.example", "NS"): ["ns1.corp.example"],
        }
    )
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await domain.domain_dns(ent("domain", "www.corp.example"), ctx)
    assert by_type(result.entities, "ip")[0].method == "A record"
    assert "corp.example" in [d.value for d in by_type(result.entities, "domain")]
    assert result.note and "AAAA" in result.note


async def test_crtsh_filters_on_dot_boundaries_and_caps():
    rows = [
        {"name_value": "example.com\n*.example.com\nwww.example.com", "not_before": "2015-03-01T00:00:00"},
        {"name_value": "evilexample.com\nexample.com.evil.net\nmail.example.com", "not_before": "2019-01-01T00:00:00"},
        {"name_value": "\n".join(f"h{i}.example.com" for i in range(50)), "not_before": "2020-01-01T00:00:00"},
    ]
    handler = routes({"crt.sh/": json_response(rows)})
    async with make_ctx(handler) as ctx:
        result = await domain.crtsh(ent("domain", "example.com"), ctx)
    subs = [e.value for e in by_type(result.entities, "domain") if e.value != "example.com"]
    assert len(subs) == 40
    assert all(s.endswith(".example.com") for s in subs)
    assert "evilexample.com" not in subs and "example.com.evil.net" not in subs
    assert result.note.startswith("Showing 40 of 52")
    root = next(e for e in result.entities if e.value == "example.com")
    assert root.times[0].label == "First certificate issued" and root.times[0].at == "2015-03-01T00:00:00Z"


async def test_hackertarget_quota_is_limited():
    handler = routes({"api.hackertarget.com/hostsearch/": httpx.Response(200, text="API count exceeded - Increase Quota with Membership")})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited):
            await domain.hackertarget(ent("domain", "example.com"), ctx)


async def test_hackertarget_hosts():
    text = "example.com,93.184.216.34\nwww.example.com,93.184.216.34\nevil-example.com,1.2.3.4\n"
    handler = routes({"api.hackertarget.com/hostsearch/": httpx.Response(200, text=text)})
    async with make_ctx(handler) as ctx:
        result = await domain.hackertarget(ent("domain", "example.com"), ctx)
    assert [d.value for d in by_type(result.entities, "domain")] == ["www.example.com"]
    assert by_type(result.entities, "ip")[0].value == "93.184.216.34"


async def test_website_headers_redirects_and_tls(monkeypatch):
    def handler(request):
        if request.url.host == "corp.example":
            return httpx.Response(301, headers={"location": "https://www.corp.example/home"})
        return httpx.Response(200, text="<title>Corp &amp; Co</title>", headers={"content-type": "text/html", "server": "nginx"})

    monkeypatch.setattr(domain, "fetch_tls", lambda d, t: domain.TlsInfo(error="certificate has expired", expired=True))
    async with make_ctx(handler) as ctx:
        result = await domain.website(ent("domain", "corp.example"), ctx)
    note = result.entities[0]
    assert note.props["title"] == "Corp & Co" and note.props["server"] == "nginx"
    assert note.url == "https://www.corp.example/home"
    labels = {f.label: f.severity for f in note.findings}
    assert labels == {"No HSTS header": "low", "No Content-Security-Policy": "medium", "TLS certificate expired": "high"}


async def test_wayback():
    rows = [["timestamp"], ["20050301120000"], ["20101010101010"], ["20240101000000"]]
    handler = routes({"web.archive.org/cdx/search/cdx": json_response(rows)})
    async with make_ctx(handler) as ctx:
        result = await domain.wayback(ent("domain", "example.com"), ctx)
    root = next(e for e in result.entities if e.type == "domain")
    assert [(t.label, t.at) for t in root.times] == [
        ("First archived snapshot", "2005-03-01T12:00:00Z"),
        ("Latest archived snapshot", "2024-01-01T00:00:00Z"),
    ]
    assert root.props["archived_days"] == "3"
    assert by_type(result.entities, "url")[0].value == "https://web.archive.org/web/20050301120000/example.com/"


async def test_wayback_answer_that_is_not_a_list_is_an_error():
    handler = routes({"web.archive.org/cdx/search/cdx": json_response({"error": "busy"})})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceError):
            await domain.wayback(ent("domain", "example.com"), ctx)


# ---------------------------------------------------------------- rdap
RDAP_DOMAIN = {
    "events": [
        {"eventAction": "registration", "eventDate": "1995-08-14T04:00:00Z"},
        {"eventAction": "expiration", "eventDate": "2030-08-13T04:00:00Z"},
    ],
    "status": ["client transfer prohibited"],
    "nameservers": [{"ldhName": "A.IANA-SERVERS.NET"}],
    "entities": [
        {
            "roles": ["registrar"],
            "vcardArray": ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Example Registrar, Inc."]]],
            "publicIds": [{"type": "IANA Registrar ID", "identifier": "376"}],
            "entities": [{"roles": ["abuse"], "vcardArray": ["vcard", [["email", {}, "text", "abuse@registrar.example"]]]}],
        },
        {"roles": ["registrant"], "vcardArray": ["vcard", [["fn", {}, "text", "REDACTED FOR PRIVACY"]]]},
    ],
}


async def test_rdap_domain():
    handler = routes({"rdap.org/domain/example.com": json_response(RDAP_DOMAIN)})
    async with make_ctx(handler) as ctx:
        result = await rdap.rdap(ent("domain", "example.com"), ctx)
    (registrar,) = by_type(result.entities, "org")
    assert registrar.value == "Example Registrar, Inc." and registrar.props["iana_id"] == "376"
    assert registrar.props["abuse_email"] == "abuse@registrar.example"
    assert by_type(result.entities, "person") == []  # redacted registrant is not an entity
    root = by_type(result.entities, "domain")[0]
    assert ("Domain registered", "1995-08-14T04:00:00Z") in [(t.label, t.at) for t in root.times]
    assert any(f.label == "Registrant hidden" for f in root.findings)


def test_rdap_newly_registered_and_ip():
    from datetime import datetime, timezone

    now = datetime(2026, 1, 10, tzinfo=timezone.utc).timestamp()
    findings = rdap.domain_findings("new.example", {"registration": "2026-01-01T00:00:00Z", "expiration": "2026-01-20T00:00:00Z"}, now)
    assert {f.label for f in findings} == {"Newly registered domain", "Domain expires soon"}
    data = {"name": "GOOGLE", "handle": "NET-8-8-8-0-2", "startAddress": "8.8.8.0", "endAddress": "8.8.8.255", "entities": [{"roles": ["registrant"], "vcardArray": ["vcard", [["fn", {}, "text", "Google LLC"], ["kind", {}, "text", "org"]]]}]}
    result = rdap.ip_result(ent("ip", "8.8.8.8"), data)
    (owner,) = by_type(result.entities, "org")
    assert owner.value == "Google LLC" and owner.props["range"] == "8.8.8.0 - 8.8.8.255"


# ---------------------------------------------------------------- phone
async def test_phone_needs_a_country_code():
    with pytest.raises(SourceError, match=r"Add the country code, e.g. \+94"):
        await phone.phone(ent("phone", "0771234567"), None)


async def test_phone_details():
    result = await phone.phone(ent("phone", "+94 77 123 4567"), None)
    note = by_type(result.entities, "phone")[0]
    assert note.props["country"] == "Sri Lanka" and note.props["line_type"] == "mobile"
    assert note.geo.precision == "country"
    (place,) = by_type(result.entities, "location")
    assert place.geo.lat == 7.0 and place.geo.precision == "country"
    assert phone.phone.__name__ == "phone"


# ---------------------------------------------------------------- crypto
ETH_ADDR = "0x" + "ab" * 20
BTC_ADDR = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT"


async def test_ethplorer_error_is_not_a_zero_balance():
    handler = routes({f"api.ethplorer.io/getAddressInfo/{ETH_ADDR}": json_response({"error": {"code": 104, "message": "Invalid address format"}}, 400)})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceError, match="Invalid address format"):
            await crypto.crypto(ent("crypto", ETH_ADDR), ctx)


async def test_ethereum_wallet():
    handler = routes(
        {
            f"api.ethplorer.io/getAddressInfo/{ETH_ADDR}": json_response({"ETH": {"balance": 1.5, "totalIn": 3, "totalOut": 1.5}, "countTxs": 12, "tokens": [{"tokenInfo": {"symbol": "USDT"}}]}),
            f"api.ethplorer.io/getAddressTransactions/{ETH_ADDR}": json_response([{"timestamp": 1700000000}]),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await crypto.crypto(ent("crypto", ETH_ADDR), ctx)
    note = result.entities[0]
    assert note.props["balance"] == "1.5 ETH" and note.props["transactions"] == "12" and note.props["tokens"] == "USDT"
    assert note.times[0].label == "Latest transaction"
    assert note.url == f"https://etherscan.io/address/{ETH_ADDR}"


async def test_bitcoin_falls_back_to_blockstream():
    handler = routes(
        {
            f"blockchain.info/rawaddr/{BTC_ADDR}": httpx.Response(429),
            f"blockstream.info/api/address/{BTC_ADDR}": json_response({"chain_stats": {"funded_txo_sum": 150000000, "spent_txo_sum": 50000000, "tx_count": 4}}),
            f"blockstream.info/api/address/{BTC_ADDR}/txs": json_response([{"status": {"block_time": 1600000000}}]),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await crypto.crypto(ent("crypto", BTC_ADDR), ctx)
    note = result.entities[0]
    assert note.props["balance"] == "1 BTC" and note.props["transactions"] == "4"
    assert "Blockstream" in result.note


async def test_bitcoin_all_down_is_an_error_not_zero():
    handler = routes({f"blockchain.info/rawaddr/{BTC_ADDR}": httpx.Response(429)})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited):
            await crypto.crypto(ent("crypto", BTC_ADDR), ctx)


async def test_bitcoin_first_and_latest_times():
    def rawaddr(request):
        if request.url.params.get("offset"):
            return json_response({"txs": [{"time": 1300000000}]})
        return json_response({"final_balance": 0, "total_received": 1000, "total_sent": 1000, "n_tx": 5, "txs": [{"time": 1600000000}]})

    handler = routes({f"blockchain.info/rawaddr/{BTC_ADDR}": rawaddr})
    async with make_ctx(handler) as ctx:
        result = await crypto.crypto(ent("crypto", BTC_ADDR), ctx)
    times = {t.label: t.at for t in result.entities[0].times}
    assert times == {"First transaction": "2011-03-13T07:06:40Z", "Latest transaction": "2020-09-13T12:26:40Z"}


@pytest.mark.parametrize(
    "value, unit, expected",
    [
        (1500000000, "s", "2017-07-14T02:40:00Z"),
        (1500000000000, "ms", "2017-07-14T02:40:00Z"),
        ("20050301120000", "s", "2005-03-01T12:00:00Z"),
        ("2011-01-25T18:44:36Z", "s", "2011-01-25T18:44:36Z"),
        ("2020-02-30", "s", None),
        ("2019", "s", "2019"),
        ("Tue, 15 Nov 1994 08:12:31 GMT", "s", "1994-11-15T08:12:31Z"),
        # non-ASCII digits pass str.isdigit() but are not numbers
        ("²", "s", None),
        ("١٢٣", "s", None),
        (True, "s", None),
        ("x" * 100, "s", None),
    ],
)
def test_iso_time(value, unit, expected):
    assert iso_time(value, unit) == expected
