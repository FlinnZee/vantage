"""Network group (2.1): domain and certificate sources against canned answers. Offline.

Only fictional names (example.com, example.org, example.net, daniel-hart.example) and
documentation addresses (203.0.113.0/24, 198.51.100.0/24) appear here.
"""
import base64
import gzip
import hashlib

import httpx
import pytest
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes
from test_net_sources import CERT_COM, CERT_ORG

from engine.registry import REGISTRY, SourceError, SourceLimited
from engine.resolver import DnsError
from engine.transforms import domain, net_certs, net_crawl, net_dns, net_favicon, net_subdomains, net_tech


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(domain, "HACKERTARGET_PACE", 0.0)
    monkeypatch.setattr(net_subdomains, "RATE", 100_000)
    monkeypatch.setattr(net_certs, "PACE", 0.0)


def described(result, root):
    for e in result.entities:
        if e.id != root.id:
            assert e.confidence in ("confirmed", "likely", "unverified"), e
            assert e.method, e


def edges(result):
    return {(e.source, e.target, e.label) for e in result.edges}


# ---------------------------------------------------------------- DNS details
async def test_dns_details_full_set():
    resolver = FakeResolver(
        {
            ("example.com", "TXT"): [
                "v=spf1 include:_spf.example.net -all",
                "google-site-verification=abc123",
                "MS=ms12345678",
                "atlassian-domain-verification=xyz",
            ],
            ("example.com", "SOA"): ["ns1.example.net. host\\.master.example.com. 2025030201 7200 3600 1209600 3600"],
            ("example.com", "CAA"): ['0 issue "ca.example.net"', '0 issuewild ";"', '0 iodef "mailto:security@example.com"'],
            ("example.com", "DS"): ["370 13 2 BE74359954660069D5C63D200C39F5603827D7DD02B56F120EE9F3A86764247C"],
            ("example.com", "DNSKEY"): ["257 3 13 mdsswUyr3DPW132mOi8V9xESWE8jTo0dxCjjnopKl+GqJxpVXckHAeF+KkxLbxILfDLUT0rAK9iUzy1L53eKGQ=="],
        }
    )
    root = ent("domain", "example.com")
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await net_dns.dns_details(root, ctx)
    (note,) = result.entities
    p = note.props
    assert p["verified_with"] == "Google, Microsoft 365, Atlassian"
    assert p["text_records"].startswith("v=spf1 include:_spf.example.net -all | google-site-verification=abc123")
    assert p["primary_name_server"] == "ns1.example.net" and p["zone_contact"] == "host.master@example.com" and p["zone_serial"] == "2025030201"
    assert p["certificate_authorities"] == "ca.example.net" and p["wildcard_certificate_authorities"] == "nobody" and p["certificate_reports_to"] == "mailto:security@example.com"
    assert p["zone_signing"] == "DNSSEC, ECDSA P-256"
    assert [(t.label, t.at) for t in note.times] == [("DNS zone updated", "2025-03-02")]
    assert note.findings == [] and result.note is None


async def test_dns_details_for_a_host_inherits_caa_and_skips_dnssec():
    resolver = FakeResolver(
        {
            ("www.example.com", "TXT"): [],
            ("www.example.com", "SOA"): [],
            ("www.example.com", "CAA"): [],
            ("example.com", "CAA"): ['0 issue "example.org"'],
        }
    )
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await net_dns.dns_details(ent("domain", "www.example.com"), ctx)
    assert result.entities[0].props == {"certificate_authorities": "example.org (from example.com)"}
    assert not any(kind in ("DS", "DNSKEY") for _, kind in resolver.calls)


async def test_dns_details_flags_an_incomplete_chain_and_reports_failures():
    resolver = FakeResolver(
        {
            ("example.org", "TXT"): DnsError("timed out"),
            ("example.org", "SOA"): ["ns1.example.org. admin.example.org. 7 7200 3600 1209600 3600"],
            ("example.org", "CAA"): [],
            ("example.org", "DS"): [],
            ("example.org", "DNSKEY"): ["257 3 8 AwEAAc=="],
        }
    )
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await net_dns.dns_details(ent("domain", "example.org"), ctx)
    note = result.entities[0]
    assert note.props["zone_signing"].startswith("DNSSEC keys published")
    assert note.findings[0].label == "DNSSEC chain incomplete" and note.findings[0].severity == "low"
    assert note.times == []  # serial 7 is not a date
    assert result.note.startswith("TXT:")
    all_down = FakeResolver({("example.org", k): DnsError("down") for k in ("TXT", "SOA", "CAA")})
    async with make_ctx(routes({}), resolver=all_down) as ctx:
        with pytest.raises(SourceError):
            await net_dns.dns_details(ent("domain", "example.org"), ctx)


def test_dns_helpers():
    assert net_dns.serial_date("2025030201") == "2025-03-02"
    assert net_dns.serial_date("2099010101") is None and net_dns.serial_date("2025133101") is None
    assert net_dns.verified_services(["docusign=1", "unrelated", "Stripe-Verification=x"]) == ["DocuSign", "Stripe"]
    assert net_dns.dnssec_state([], []) == ("not signed", [])


# ---------------------------------------------------------------- crt.sh certificates and SAN pivots
CRT_ROWS = [
    {
        "id": 9001,
        "issuer_name": "C=US, O=Example Trust, CN=Example Trust R1",
        "common_name": "example.org",
        "name_value": "example.org\nwww.example.org\n*.example.org\nexample.net",
        "serial_number": "04ab0c5e11",
        "not_before": "2025-03-02T00:00:00",
        "not_after": "2025-05-31T00:00:00",
    },
    {  # the precertificate of the same certificate
        "id": 9000,
        "issuer_name": "C=US, O=Example Trust, CN=Example Trust R1",
        "common_name": "example.org",
        "name_value": "example.org\nwww.example.org",
        "serial_number": "04ab0c5e11",
        "not_before": "2025-03-02T00:00:00",
        "not_after": "2025-05-31T00:00:00",
    },
    {
        "id": 8000,
        "issuer_name": "C=US, O=Example Trust, CN=Example Trust R1",
        "common_name": "mail.example.org",
        "name_value": "mail.example.org",
        "serial_number": "0a",
        "not_before": "2024-01-01T00:00:00",
        "not_after": "2024-03-31T00:00:00",
    },
]


async def test_crtsh_reports_certificates_and_their_outside_names():
    root = ent("domain", "example.org")
    async with make_ctx(routes({"crt.sh/": json_response(CRT_ROWS)})) as ctx:
        result = await domain.crtsh(root, ctx)
    certs = by_type(result.entities, "certificate")
    assert [c.value for c in certs] == ["4ab0c5e11", "a"]  # newest first, one per serial
    newest = certs[0]
    assert newest.label == "example.org (issued 2025-03-02)" and newest.props["issuer"] == "Example Trust"
    assert newest.props["names"] == "example.org, www.example.org, example.net" and newest.props["log"] == "crt.sh"
    assert newest.url == "https://crt.sh/?id=9001" and newest.confidence == "confirmed"
    e = edges(result)
    assert ("domain:example.org", "certificate:4ab0c5e11", "certificate") in e
    assert ("certificate:4ab0c5e11", "domain:example.net", "names") in e
    assert not any(t == "domain:www.example.org" and s.startswith("certificate:") for s, t, _ in e)  # already a subdomain
    pivot = next(d for d in by_type(result.entities, "domain") if d.value == "example.net")
    assert pivot.confidence == "likely"
    described(result, root)


# ---------------------------------------------------------------- Cert Spotter
def issuance(der_b64, names, nb, na, sha):
    return {"id": "1", "dns_names": names, "issuer": {"friendly_name": "Example Trust"}, "not_before": nb, "not_after": na, "cert_sha256": sha, "cert_der": der_b64}


async def test_certspotter_certificates_subdomains_and_pivots():
    rows = [
        issuance(CERT_ORG, ["example.org", "www.example.org", "*.example.org", "example.net"], "2025-03-02T00:00:00Z", "2025-05-31T00:00:00Z", "AB" * 32),
        issuance(CERT_ORG, ["example.org"], "2025-03-02T00:00:00Z", "2025-05-31T00:00:00Z", "AB" * 32),  # repeated
        {"id": "3", "dns_names": ["shop.example.org"], "not_before": "2024-01-01T00:00:00Z"},  # no certificate body
    ]
    seen = {}

    def handler(request):
        seen.update({k: request.url.params.get_list(k) for k in request.url.params})
        return json_response(rows)

    root = ent("domain", "example.org")
    async with make_ctx(routes({"api.certspotter.com/v1/issuances": handler})) as ctx:
        result = await net_certs.certspotter(root, ctx)
    assert seen["expand"] == ["dns_names", "issuer", "cert_der"] and seen["include_subdomains"] == ["true"]
    (cert,) = by_type(result.entities, "certificate")
    assert cert.value == "4ab0c5e11" and cert.id == "certificate:4ab0c5e11"  # the same node crt.sh makes
    assert cert.props["fingerprint"] == "ab" * 32 and cert.props["issuer"] == "Example Trust" and cert.props["log"] == "Cert Spotter"
    subs = sorted(d.value for d in by_type(result.entities, "domain") if d.value.endswith(".example.org"))
    assert subs == ["shop.example.org", "www.example.org"]
    assert ("certificate:4ab0c5e11", "domain:example.net", "names") in edges(result)
    described(result, root)


async def test_certspotter_serial_with_the_top_bit_set_matches_crtsh():
    rows = [issuance(CERT_COM, ["www.example.com", "example.com", "daniel-hart.example"], "2051-01-02T00:00:00Z", "2051-04-02T00:00:00Z", None)]
    async with make_ctx(routes({"api.certspotter.com/v1/issuances": json_response(rows)})) as ctx:
        result = await net_certs.certspotter(ent("domain", "example.com"), ctx)
    (cert,) = by_type(result.entities, "certificate")
    assert cert.value == "8fedcba987654321" and cert.label == "www.example.com (issued 2051-01-02)"
    assert ("certificate:8fedcba987654321", "domain:daniel-hart.example", "names") in edges(result)


async def test_certspotter_limited_and_unreadable():
    limited = httpx.Response(429, headers={"retry-after": "120"}, text="rate limited")
    async with make_ctx(routes({"api.certspotter.com/v1/issuances": limited})) as ctx:
        with pytest.raises(SourceLimited, match="120 seconds"):
            await net_certs.certspotter(ent("domain", "example.org"), ctx)
    async with make_ctx(routes({"api.certspotter.com/v1/issuances": httpx.Response(200, text="<html>")})) as ctx:
        with pytest.raises(SourceError):
            await net_certs.certspotter(ent("domain", "example.org"), ctx)


def test_certspotter_takes_registrable_domains_only():
    assert REGISTRY["certspotter"].applies_to(ent("domain", "example.org"))
    assert not REGISTRY["certspotter"].applies_to(ent("domain", "www.example.org"))


# ---------------------------------------------------------------- a certificate's names (expanding a certificate)
async def test_certificate_names_by_serial():
    queries = []

    def handler(request):
        queries.append(request.url.params["serial"])
        return json_response(CRT_ROWS[:1])

    root = ent("certificate", "4ab0c5e11")
    async with make_ctx(routes({"crt.sh/": handler})) as ctx:
        result = await net_certs.certificate_names(root, ctx)
    assert queries == ["04ab0c5e11"]  # whole bytes
    note = next(e for e in result.entities if e.id == root.id)
    assert note.label == "example.org (issued 2025-03-02)" and note.props["valid_until"] == "2025-05-31"
    assert [d.value for d in by_type(result.entities, "domain")] == ["example.org", "www.example.org", "example.net"]
    assert {label for _, _, label in edges(result)} == {"names"}
    described(result, root)


async def test_certificate_names_asks_for_the_der_form_first():
    queries = []

    def handler(request):
        serial = request.url.params["serial"]
        queries.append(serial)
        if serial == "008fedcba987654321":
            return json_response([{"id": 1, "serial_number": "008fedcba987654321", "common_name": "www.example.com", "name_value": "www.example.com\ndaniel-hart.example", "not_before": "2051-01-02T00:00:00"}])
        return json_response([])

    async with make_ctx(routes({"crt.sh/": handler})) as ctx:
        result = await net_certs.certificate_names(ent("certificate", "8fedcba987654321"), ctx)
    assert queries == ["008fedcba987654321"]  # one request: the form crt.sh keeps
    assert [d.value for d in by_type(result.entities, "domain")] == ["www.example.com", "daniel-hart.example"]
    queries.clear()
    async with make_ctx(routes({"crt.sh/": handler})) as ctx:
        await net_certs.certificate_names(ent("certificate", "9fedcba987654321"), ctx)
    assert queries == ["009fedcba987654321", "9fedcba987654321"]  # then the bare bytes
    async with make_ctx(routes({"crt.sh/": json_response([])})) as ctx:
        assert (await net_certs.certificate_names(ent("certificate", "abc"), ctx)).entities == []
    assert not REGISTRY["crtsh_certificate"].applies_to(ent("certificate", "not-hex"))


# ---------------------------------------------------------------- website: shared page and the served certificate
async def test_website_links_the_served_certificate_and_its_names(monkeypatch):
    tls = domain.TlsInfo(
        issuer="Example Trust",
        not_before="2051-01-02T00:00:00Z",
        not_after="2051-04-02T00:00:00Z",
        names=["www.example.com", "example.com", "daniel-hart.example"],
        serial="8FEDCBA987654321",
        subject="www.example.com",
        fingerprint="90c066db69cf673576df49c8a7307099fb7bec08b224c5b9a6627ab1ae5258e5",
    )
    monkeypatch.setattr(domain, "fetch_tls", lambda d, t: tls)
    handler = routes({"www.example.com/": httpx.Response(200, text="<title>Notes</title>", headers={"content-type": "text/html"})})
    root = ent("domain", "www.example.com")
    async with make_ctx(handler) as ctx:
        result = await domain.website(root, ctx)
    assert result.entities[0].props["title"] == "Notes"  # the note about the site still comes first
    (cert,) = by_type(result.entities, "certificate")
    assert cert.value == "8fedcba987654321" and cert.label == "www.example.com (issued 2051-01-02)"
    assert cert.props["fingerprint"].startswith("90c066") and cert.props["log"] == "Served by the site"
    names = {d.value: d.confidence for d in by_type(result.entities, "domain") if d.id != root.id}
    assert names == {"example.com": "confirmed", "daniel-hart.example": "likely"}
    assert ("certificate:8fedcba987654321", "domain:daniel-hart.example", "names") in edges(result)
    described(result, root)


def test_parse_peer_cert_reads_serial_and_subject():
    info = domain.parse_peer_cert(
        {
            "subject": ((("commonName", "example.org"),),),
            "issuer": ((("organizationName", "Example Trust"),),),
            "serialNumber": "04AB0C5E11",
            "subjectAltName": (("DNS", "example.org"), ("DNS", "www.example.org")),
            "notBefore": "Mar  2 00:00:00 2025 GMT",
            "notAfter": "May 31 00:00:00 2025 GMT",
        }
    )
    assert (info.serial, info.subject, info.issuer) == ("04AB0C5E11", "example.org", "Example Trust")
    assert info.not_before == "2025-03-02T00:00:00Z" and info.names == ["example.org", "www.example.org"]


async def test_home_page_is_fetched_once_for_website_technologies_and_favicon(monkeypatch):
    monkeypatch.setattr(domain, "fetch_tls", lambda d, t: domain.TlsInfo())
    hits = []

    def handler(request):
        hits.append(request.url.path)
        if request.url.path == "/":
            return httpx.Response(200, text="<html><head><meta name='generator' content='WordPress 6.4.2'></head></html>", headers={"content-type": "text/html"})
        if request.url.path == "/favicon.ico":
            return httpx.Response(200, content=b"\x00\x00\x01\x00icon", headers={"content-type": "image/x-icon"})
        return httpx.Response(404)

    async with make_ctx(handler) as ctx:
        root = ent("domain", "example.com")
        await domain.website(root, ctx)
        await net_tech.technologies(root, ctx)
        await net_favicon.favicon(root, ctx)
    assert hits.count("/") == 1


# ---------------------------------------------------------------- technology fingerprint
PAGE = """<!doctype html><html><head>
<title>Daniel Hart notes</title>
<meta name="generator" content="WordPress 6.4.2">
<link rel='stylesheet' href='https://example.com/wp-content/themes/notes/style.css'>
<script src="https://example.com/wp-includes/js/wp-embed.min.js"></script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-EXAMPLE123"></script>
<script>gtag('config', 'G-EXAMPLE123'); var t = 'GTM-ABC1234';</script>
<script>fbq('init', '123456789012345');</script>
</head><body><ins data-ad-client="ca-pub-1234567890123456"></ins></body></html>"""


async def test_technology_fingerprint_reads_headers_and_html():
    headers = {"content-type": "text/html; charset=utf-8", "server": "nginx/1.25.3", "x-powered-by": "PHP/8.2.1", "set-cookie": "wordpress_test_cookie=WP; path=/"}
    root = ent("domain", "example.com")
    async with make_ctx(routes({"example.com/": httpx.Response(200, text=PAGE, headers=headers)})) as ctx:
        result = await net_tech.technologies(root, ctx)
    (note,) = result.entities
    techs = note.props["technologies"].split(", ")
    for expected in ("WordPress 6.4.2", "PHP 8.2.1", "Nginx 1.25.3", "MySQL", "Google Analytics"):
        assert expected in techs, techs
    assert "C" not in techs  # implied by Nginx, and noise
    assert techs.index("WordPress 6.4.2") < techs.index("Nginx 1.25.3")  # CMS before web server
    assert note.props["trackers"] == "G-EXAMPLE123, GTM-ABC1234, ca-pub-1234567890123456, Meta pixel 123456789012345"


async def test_technology_fingerprint_skips_other_sites_and_errors():
    redirect = {
        "example.com/": httpx.Response(301, headers={"location": "https://parked.example.net/"}),
        "parked.example.net/": httpx.Response(200, text=PAGE, headers={"content-type": "text/html"}),
    }
    async with make_ctx(routes(redirect)) as ctx:
        result = await net_tech.technologies(ent("domain", "example.com"), ctx)
    assert result.entities == [] and "redirects elsewhere" in result.note
    async with make_ctx(routes({"example.com/": httpx.Response(503)})) as ctx:
        with pytest.raises(SourceError):
            await net_tech.technologies(ent("domain", "example.com"), ctx)
    blocked = httpx.Response(403, text="<html>Attention required</html>", headers={"content-type": "text/html", "server": "cloudflare", "cf-ray": "8a1b2c3d4e5f-AMS"})
    async with make_ctx(routes({"example.com/": blocked})) as ctx:
        result = await net_tech.technologies(ent("domain", "example.com"), ctx)
    assert "Cloudflare" in result.entities[0].props["technologies"] and result.note == "Read from the site's HTTP 403 answer"
    async with make_ctx(routes({"example.com/": httpx.Response(200, text="<p>plain</p>", headers={"content-type": "text/html"})})) as ctx:
        assert (await net_tech.technologies(ent("domain", "example.com"), ctx)).entities == []


def test_fingerprint_database_compiles_completely():
    db = net_tech.database()
    assert db.skipped == 0 and len(db.techs) > 2000
    assert db.categories[1][0] == "CMS"


def test_version_templates():
    import re

    m = re.search(r"(\d+)\.(\d+)", "v 6.4")
    assert net_tech.resolve_version("\\1.\\2", m) == "6.4"
    assert net_tech.resolve_version("\\1?Next:", re.search(r"(next)?x", "x")) is None
    assert net_tech.resolve_version("\\1?Next:", re.search(r"(next)?x", "nextx")) == "Next"


def test_html_is_cut_like_wappalyzer_does():
    text = "\n".join("x" * 5000 for _ in range(4000))
    cut = net_tech.cut_html(text).split("\n")
    assert len(cut) == 3000 and max(len(line) for line in cut) == 2000


# ---------------------------------------------------------------- favicon
ICON = bytes(range(256)) * 3  # its Shodan hash is 1836528006


async def test_favicon_hash_from_favicon_ico():
    handler = routes(
        {
            "example.com/": httpx.Response(200, text="<html></html>", headers={"content-type": "text/html"}),
            "example.com/favicon.ico": httpx.Response(200, content=ICON, headers={"content-type": "image/x-icon"}),
        }
    )
    root = ent("domain", "example.com")
    async with make_ctx(handler) as ctx:
        result = await net_favicon.favicon(root, ctx)
    (h,) = by_type(result.entities, "hash")
    assert h.value == "1836528006" and h.label == "favicon of example.com"
    assert h.props["algorithm"] == "mmh3" and h.props["of"] == "favicon" and h.props["md5"] == hashlib.md5(ICON).hexdigest()
    assert h.url == "https://www.shodan.io/search?query=http.favicon.hash%3A1836528006"
    assert ("domain:example.com", "hash:1836528006", "favicon") in edges(result)
    described(result, root)


async def test_favicon_falls_back_to_the_declared_icon_and_data_uris():
    page = '<html><head><link rel="apple-touch-icon" href="/touch.png"><link rel="shortcut icon" href="/static/icon.png"></head></html>'
    handler = routes(
        {
            "example.com/": httpx.Response(200, text=page, headers={"content-type": "text/html"}),
            "example.com/favicon.ico": httpx.Response(200, text="<!doctype html><p>not found</p>", headers={"content-type": "text/html"}),
            "example.com/static/icon.png": httpx.Response(200, content=ICON, headers={"content-type": "image/png"}),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await net_favicon.favicon(ent("domain", "example.com"), ctx)
    (h,) = by_type(result.entities, "hash")
    assert h.value == "1836528006" and h.props["found_at"] == "https://example.com/static/icon.png"
    inline = f'<link rel="icon" href="data:image/png;base64,{base64.b64encode(ICON).decode()}">'
    async with make_ctx(routes({"example.org/": httpx.Response(200, text=inline, headers={"content-type": "text/html"})})) as ctx:
        result = await net_favicon.favicon(ent("domain", "example.org"), ctx)
    assert by_type(result.entities, "hash")[0].props["found_at"] == "embedded in the page"
    async with make_ctx(routes({})) as ctx:
        assert (await net_favicon.favicon(ent("domain", "example.net"), ctx)).entities == []


# ---------------------------------------------------------------- robots.txt and sitemaps
ROBOTS = """User-agent: *
Disallow: /admin/
Disallow: /backup.sql
Disallow: /search
Disallow: /private*
Allow: /public
# Disallow: /commented
Sitemap: https://example.com/sitemap_index.xml
Sitemap: https://cdn.example.net/sitemap.xml
"""
INDEX = """<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>https://example.com/posts.xml.gz</loc></sitemap>
<sitemap><loc>https://elsewhere.example.org/evil.xml</loc></sitemap>
</sitemapindex>"""
POSTS = """<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>https://example.com/a?x=1&amp;y=2</loc></url>
<url><loc>https://blog.example.com/hello</loc></url>
<url><loc>https://shop.example.org/item</loc></url>
</urlset>"""


async def test_robots_and_sitemaps():
    hits = []

    def handler(request):
        hits.append(f"{request.url.host}{request.url.path}")
        table = {
            "/robots.txt": httpx.Response(200, text=ROBOTS, headers={"content-type": "text/plain"}),
            "/sitemap_index.xml": httpx.Response(200, text=INDEX, headers={"content-type": "application/xml"}),
            "/posts.xml.gz": httpx.Response(200, content=gzip.compress(POSTS.encode()), headers={"content-type": "application/octet-stream"}),
        }
        return table.get(request.url.path, httpx.Response(404)) if request.url.host == "example.com" else httpx.Response(500)

    root = ent("domain", "example.com")
    async with make_ctx(handler) as ctx:
        result = await net_crawl.robots_and_sitemaps(root, ctx)
    assert hits == ["example.com/robots.txt", "example.com/sitemap_index.xml", "example.com/posts.xml.gz"]
    note = next(e for e in result.entities if e.id == root.id)
    assert note.props["disallowed_paths"] == "/admin/, /backup.sql, /search, /private*"
    assert note.props["sitemap_pages"] == "3"
    assert note.findings[0].label == "Sensitive paths in robots.txt" and "/search" not in note.findings[0].value
    urls = [u.value for u in by_type(result.entities, "url")]
    assert urls == ["https://example.com/admin/", "https://example.com/backup.sql"]  # patterns are not addresses
    assert all(u.confidence == "unverified" for u in by_type(result.entities, "url"))
    e = edges(result)
    assert ("domain:example.com", "domain:cdn.example.net", "sitemap host") in e
    assert ("domain:example.com", "domain:blog.example.com", "subdomain") in e
    assert ("domain:example.com", "domain:shop.example.org", "linked in sitemap") in e
    assert not any("elsewhere" in t for _, t, _ in e)  # a sitemap on another site is never fetched
    described(result, root)


async def test_robots_soft_404_and_no_files():
    html = httpx.Response(200, text="<!DOCTYPE html><html>Page not found</html>", headers={"content-type": "text/html"})
    async with make_ctx(lambda r: html) as ctx:
        assert (await net_crawl.robots_and_sitemaps(ent("domain", "example.com"), ctx)).entities == []
    async with make_ctx(routes({})) as ctx:
        assert (await net_crawl.robots_and_sitemaps(ent("domain", "example.com"), ctx)).entities == []


def unreachable(request):
    raise httpx.ConnectError("connection refused", request=request)


async def test_unreachable_site_is_an_error_not_an_empty_answer():
    async with make_ctx(unreachable) as ctx:
        with pytest.raises(SourceError, match="could not connect"):
            await net_crawl.robots_and_sitemaps(ent("domain", "example.com"), ctx)
        with pytest.raises(SourceError, match="could not connect"):
            await net_favicon.favicon(ent("domain", "example.com"), ctx)


def test_robots_parser():
    r = net_crawl.parse_robots("Disallow: /\nDisallow:\nSitemap: ftp://x\nDISALLOW: /Admin\n")
    assert r.disallow == ["/Admin"] and r.sitemaps == []


# ---------------------------------------------------------------- subdomain brute force
async def test_brute_force_finds_names_and_ignores_wildcards():
    class Resolver(FakeResolver):
        async def query(self, name, rtype):
            self.calls.append((name, rtype))
            if name.endswith("-check.example.com"):
                return ["198.51.100.99"]  # wildcard
            return {"www.example.com": ["203.0.113.10"], "mail.example.com": ["203.0.113.11", "10.0.0.5"], "vpn.example.com": ["198.51.100.99"]}.get(name, [])

    resolver = Resolver()
    root = ent("domain", "example.com")
    import ipaddress

    async with make_ctx(routes({}), resolver=resolver) as ctx:
        original = net_subdomains.public_ip
        net_subdomains.public_ip = lambda v: ipaddress.ip_address(v) if v.startswith(("203.", "198.")) else None
        try:
            result = await net_subdomains.brute_force(root, ctx, ("www", "mail", "vpn", "dev"), 5.0)
        finally:
            net_subdomains.public_ip = original
    assert sorted(d.value for d in by_type(result.entities, "domain")) == ["mail.example.com", "www.example.com"]
    assert sorted(i.value for i in by_type(result.entities, "ip")) == ["203.0.113.10", "203.0.113.11"]
    assert "wildcard DNS" in result.note
    assert len([c for c in resolver.calls if not c[0].endswith("-check.example.com")]) == 4
    described(result, root)


async def test_brute_force_gives_up_when_dns_fails_and_stops_in_time(monkeypatch):
    failing = FakeResolver()

    async def down(name, rtype):
        raise DnsError("timed out")

    failing.query = down
    async with make_ctx(routes({}), resolver=failing) as ctx:
        with pytest.raises(SourceError):
            await net_subdomains.brute_force(ent("domain", "example.com"), ctx, tuple(f"w{i}" for i in range(100)), 5.0)

    class Clock:
        now = 0.0

        def monotonic(self):
            self.now += 1.0
            return self.now

    monkeypatch.setattr(net_subdomains, "time", Clock())
    async with make_ctx(routes({}), resolver=FakeResolver()) as ctx:
        result = await net_subdomains.brute_force(ent("domain", "example.com"), ctx, tuple(f"w{i}" for i in range(1000)), 1.0)
    assert result.note.startswith("Stopped after") and "of 1,000 names" in result.note


def test_brute_force_lists_and_scope():
    small, large = net_subdomains.wordlist("subdomains-small.txt"), net_subdomains.wordlist("subdomains-large.txt")
    assert len(small) == net_subdomains.SMALL_SIZE and small[0] == "www" and set(small) <= set(large)
    assert round(len(large), -2) == net_subdomains.LARGE_SIZE
    assert all(w and w == w.lower() and " " not in w for w in large)
    assert REGISTRY["subdomains"].applies_to(ent("domain", "example.com"))
    assert not REGISTRY["subdomains"].applies_to(ent("domain", "www.example.com"))
    assert REGISTRY["subdomains"].active and REGISTRY["subdomains_large"].active
