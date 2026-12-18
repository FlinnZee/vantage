"""Network group (2.1): IP address and AS number sources against canned answers. Offline.

Addresses are from the documentation ranges (203.0.113.0/24, 198.51.100.0/24) and AS numbers
from the documentation set (AS64496-AS64511), so the public-address check is patched per test.
"""
import ipaddress

import httpx
import pytest
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes

from engine.registry import SourceError, SourceLimited, SourceSkipped
from engine.resolver import DnsError
from engine.transforms import domain, ip, net_asn, net_blocklists, net_greynoise, net_reverse_ip


@pytest.fixture(autouse=True)
def documentation_addresses_count_as_public(monkeypatch):
    monkeypatch.setattr(ip, "public_ip", lambda v: ipaddress.ip_address(v.strip()))
    monkeypatch.setattr(domain, "HACKERTARGET_PACE", 0.0)


def described(result, root):
    """Every entity a source adds (not its notes about the input) says how sure it is and how it was found."""
    for e in result.entities:
        if e.id != root.id:
            assert e.confidence in ("confirmed", "likely", "unverified"), e
            assert e.method, e


def ripe(data, status="ok"):
    return json_response({"status": status, "status_code": 200, "data": data, "messages": []})


# ---------------------------------------------------------------- RIPEstat
AS_OVERVIEW = {
    "type": "as",
    "resource": "64500",
    "block": {"resource": "64496-64511", "desc": "Assigned by RIPE NCC", "name": "documentation"},
    "holder": "EXAMPLENET-AS - Example Net B.V.",
    "announced": True,
}


async def test_ripestat_address_to_network_holder_and_org():
    calls = []

    def handler(request):
        calls.append(request.url.path)
        assert request.url.params["sourceapp"] == "vantage"
        if request.url.path.endswith("/network-info/data.json"):
            return ripe({"asns": ["64500"], "prefix": "203.0.113.0/24"})
        if request.url.path.endswith("/as-overview/data.json"):
            assert request.url.params["resource"] == "AS64500"
            return ripe(AS_OVERVIEW)
        return httpx.Response(404)

    root = ent("ip", "203.0.113.7")
    other = ent("ip", "203.0.113.8")
    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(root, ctx)
        await net_asn.ripestat_lookup(other, ctx)
    (asn,) = by_type(result.entities, "asn")
    assert asn.value == "AS64500" and asn.label == "AS64500 (Example Net B.V.)"
    assert asn.props["registry"] == "RIPE NCC" and asn.props["handle"] == "EXAMPLENET-AS"
    assert "prefix" not in asn.props  # the address's prefix, not the network's: it stays on the address
    assert asn.url == "https://stat.ripe.net/AS64500" and asn.confidence == "confirmed"
    (org,) = by_type(result.entities, "org")
    assert org.value == "Example Net B.V."
    edges = {(e.source, e.target, e.label) for e in result.edges}
    assert ("ip:203.0.113.7", "asn:as64500", "announced by") in edges
    assert ("asn:as64500", "org:example net b.v.", "held by") in edges
    note = next(e for e in result.entities if e.id == root.id)
    assert note.props["prefix"] == "203.0.113.0/24"
    assert calls.count("/data/as-overview/data.json") == 1  # asked once per run for both addresses
    described(result, root)


async def test_ripestat_as_number_details_and_neighbours():
    answers = {
        "as-overview": AS_OVERVIEW,
        "routing-status": {"announced_space": {"v4": {"prefixes": 12, "ips": 3072}, "v6": {"prefixes": 3}}, "observed_neighbours": 9},
        "announced-prefixes": {"prefixes": [{"prefix": "203.0.113.0/24"}, {"prefix": "198.51.100.0/24"}, {"prefix": "2001:db8::/32"}]},
        "asn-neighbours": {
            "neighbour_counts": {"left": 2, "right": 1, "unique": 3, "uncertain": 0},
            "neighbours": [
                {"asn": 64501, "type": "left", "power": 40},
                {"asn": 64502, "type": "right", "power": 3},
                {"asn": 64503, "type": "uncertain", "power": 10},
            ],
        },
        "rir-stats-country": {"located_resources": [{"resource": "64500", "location": "NL"}]},
    }

    def handler(request):
        call = request.url.path.split("/")[2]
        return ripe(answers[call]) if call in answers else httpx.Response(404)

    root = ent("asn", "AS64500")
    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(root, ctx)
    note = next(e for e in result.entities if e.id == root.id)
    assert note.label == "AS64500 (Example Net B.V.)"
    assert note.props["prefixes_v4"] == "12" and note.props["prefixes_v6"] == "3" and note.props["peers"] == "3"
    assert note.props["country"] == "NL" and note.props["holder"] == "Example Net B.V."
    assert note.props["prefixes"] == "203.0.113.0/24, 198.51.100.0/24, 2001:db8::/32"
    peers = [(e.target, e.label) for e in result.edges if e.target.startswith("asn:")]
    assert peers == [("asn:as64501", "upstream"), ("asn:as64503", "neighbour"), ("asn:as64502", "downstream")]
    assert all(p.confidence == "likely" for p in by_type(result.entities, "asn") if p.id != root.id)
    assert [o.value for o in by_type(result.entities, "org")] == ["Example Net B.V."]
    described(result, root)


async def test_ripestat_unknown_as_number_is_empty_and_errors_are_reported():
    def nothing(request):
        return ripe({})

    async with make_ctx(nothing) as ctx:
        assert (await net_asn.ripestat_lookup(ent("asn", "AS64511"), ctx)).entities == []

    def failing(request):
        return json_response({"status": "error", "messages": [["error", "Resource is not valid"]], "data": {}})

    async with make_ctx(failing) as ctx:
        with pytest.raises(SourceError, match="Resource is not valid"):
            await net_asn.ripestat_lookup(ent("asn", "AS64511"), ctx)
    async with make_ctx(lambda r: httpx.Response(429)) as ctx:
        with pytest.raises(SourceLimited):
            await net_asn.ripestat_lookup(ent("ip", "203.0.113.7"), ctx)


async def test_ripestat_keeps_the_network_when_the_holder_lookup_fails():
    def handler(request):
        if "network-info" in request.url.path:
            return ripe({"asns": [64500], "prefix": "203.0.113.0/24"})
        return httpx.Response(503)

    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(ent("ip", "203.0.113.7"), ctx)
    (asn,) = by_type(result.entities, "asn")
    assert asn.label == "AS64500" and result.note.startswith("The holder of 1 network")


async def test_ripestat_as_number_keeps_what_answered():
    def handler(request):
        if "as-overview" in request.url.path:
            return ripe(AS_OVERVIEW)
        raise httpx.ConnectError("refused", request=request)

    async with make_ctx(handler) as ctx:
        result = await net_asn.ripestat_lookup(ent("asn", "AS64500"), ctx)
    assert result.entities[0].props["holder"] == "Example Net B.V."
    assert result.note.startswith("4 RIPEstat lookups failed")
    async with make_ctx(lambda r: (_ for _ in ()).throw(httpx.ConnectError("refused", request=r))) as ctx:
        with pytest.raises(Exception, match="could not connect"):
            await net_asn.ripestat_lookup(ent("asn", "AS64500"), ctx)


def test_holder_names():
    assert net_asn.holder_name("GOOGLE - Google LLC") == ("Google LLC", "GOOGLE")
    assert net_asn.holder_name("Example Net B.V.") == ("Example Net B.V.", None)
    assert net_asn.holder_name(None) == (None, None)


async def test_private_address_is_skipped(monkeypatch):
    monkeypatch.setattr(ip, "public_ip", lambda v: None)
    async with make_ctx(routes({})) as ctx:
        with pytest.raises(SourceSkipped):
            await net_asn.ripestat_lookup(ent("ip", "10.0.0.1"), ctx)


async def test_ip_geolocation_links_the_as_number():
    handler = routes(
        {"ipwho.is/203.0.113.7": json_response({"success": True, "city": "Example", "country": "Netherlands", "latitude": 52.0, "longitude": 4.9, "connection": {"asn": 64500, "org": "Example Net B.V."}})}
    )
    root = ent("ip", "203.0.113.7")
    async with make_ctx(handler) as ctx:
        result = await ip.ip_geo(root, ctx)
    (asn,) = by_type(result.entities, "asn")
    # the number only: "Example Net B.V." holds the address block, which says little about who holds the network
    assert asn.value == "AS64500" and asn.label == "AS64500" and asn.confidence == "likely"
    assert "holder" not in asn.props
    assert any(e.label == "announced by" and e.target == asn.id for e in result.edges)


async def test_ripestat_names_the_network_whichever_source_answers_first():
    from engine.runner import merge_into

    geo = routes({"ipwho.is/203.0.113.7": json_response({"success": True, "city": "Example", "country": "Netherlands", "latitude": 52.0, "longitude": 4.9, "connection": {"asn": 64500, "org": "Example Hosting Ltd"}})})

    def ripe_handler(request):
        if request.url.path.endswith("/network-info/data.json"):
            return ripe({"asns": ["64500"], "prefix": "203.0.113.0/24"})
        if request.url.path.endswith("/as-overview/data.json"):
            return ripe(AS_OVERVIEW)
        return httpx.Response(404)

    root = ent("ip", "203.0.113.7")
    async with make_ctx(geo) as ctx:
        (first,) = by_type((await ip.ip_geo(root, ctx)).entities, "asn")
    async with make_ctx(ripe_handler) as ctx:
        (second,) = by_type((await net_asn.ripestat_lookup(root, ctx)).entities, "asn")
    merge_into(first, second)
    assert first.label == "AS64500 (Example Net B.V.)" and first.props["holder"] == "Example Net B.V."
    assert first.confidence == "confirmed"


# ---------------------------------------------------------------- GreyNoise
async def test_greynoise_scanner():
    data = {"ip": "203.0.113.7", "noise": True, "riot": False, "classification": "malicious", "name": "unknown", "link": "https://viz.greynoise.io/ip/203.0.113.7", "last_seen": "2026-12-01", "message": "Success"}
    root = ent("ip", "203.0.113.7")
    async with make_ctx(routes({"api.greynoise.io/v3/community/203.0.113.7": json_response(data)})) as ctx:
        result = await net_greynoise.greynoise(root, ctx)
    (note,) = result.entities
    assert note.findings[0].label == "Scans the internet" and note.findings[0].severity == "high"
    assert note.props["scanning"] == "malicious" and "scanner_name" not in note.props
    assert note.props["scan_details"] == "https://viz.greynoise.io/ip/203.0.113.7"
    assert note.times[0].label == "Last seen scanning" and note.times[0].at == "2026-12-01"


async def test_greynoise_business_service_not_seen_and_limited():
    riot = {"ip": "203.0.113.8", "noise": False, "riot": True, "classification": "benign", "name": "Example CDN", "last_seen": "2026-12-01"}
    async with make_ctx(routes({"api.greynoise.io/v3/community/203.0.113.8": json_response(riot)})) as ctx:
        result = await net_greynoise.greynoise(ent("ip", "203.0.113.8"), ctx)
    finding = result.entities[0].findings[0]
    assert finding.label == "Known business service" and finding.severity == "info" and "Example CDN" in finding.value
    assert result.entities[0].times == [] and result.entities[0].props["business_service"] == "Example CDN"
    missing = json_response({"ip": "203.0.113.9", "noise": False, "riot": False, "message": "IP not observed"}, status=404)
    async with make_ctx(routes({"api.greynoise.io/v3/community/203.0.113.9": missing})) as ctx:
        assert (await net_greynoise.greynoise(ent("ip", "203.0.113.9"), ctx)).entities == []
    async with make_ctx(lambda r: json_response({"message": "rate limit"}, status=429)) as ctx:
        with pytest.raises(SourceLimited):
            await net_greynoise.greynoise(ent("ip", "203.0.113.9"), ctx)


def test_greynoise_takes_ipv4_only():
    t = net_greynoise.greynoise
    assert t is not None
    from engine.registry import REGISTRY

    assert REGISTRY["greynoise"].applies_to(ent("ip", "203.0.113.7"))
    assert not REGISTRY["greynoise"].applies_to(ent("ip", "2001:db8::1"))


# ---------------------------------------------------------------- DNS blocklists
def test_blocklist_query_names():
    assert net_blocklists.query_name("203.0.113.7", "zen.spamhaus.org") == "7.113.0.203.zen.spamhaus.org"


async def test_blocklists_read_codes_and_ignore_rewritten_answers():
    resolver = FakeResolver(
        {
            ("7.113.0.203.zen.spamhaus.org", "A"): ["127.0.0.4", "127.0.0.10"],
            ("7.113.0.203.bl.spamcop.net", "A"): [],
            ("7.113.0.203.psbl.surriel.com", "A"): DnsError("timed out"),
            ("7.113.0.203.bl.mailspike.net", "A"): ["198.51.100.53"],  # a resolver that answers every name
            ("7.113.0.203.dnsbl.dronebl.org", "A"): ["127.0.0.9"],
        }
    )
    root = ent("ip", "203.0.113.7")
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await net_blocklists.dnsbl(root, ctx)
    (note,) = result.entities
    found = {(f.label, f.severity) for f in note.findings}
    assert found == {("Listed on Spamhaus ZEN", "high"), ("Listed on Spamhaus ZEN", "info"), ("Listed on DroneBL", "high")}
    assert any("XBL" in f.value and "127.0.0.4" in f.value for f in note.findings)
    assert any("open HTTP proxy" in f.value for f in note.findings)
    assert note.props["blocklists"] == "Spamhaus ZEN, DroneBL"
    assert result.note == "1 list could not be checked"
    assert ("7.113.0.203.zen.spamhaus.org", "A") in resolver.calls


async def test_blocklists_policy_only_and_public_resolver_refusal():
    resolver = FakeResolver({("7.113.0.203.zen.spamhaus.org", "A"): ["127.0.0.11"]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await net_blocklists.dnsbl(ent("ip", "203.0.113.7"), ctx)
    assert result.entities[0].findings[0].severity == "info" and "blocklists" not in result.entities[0].props
    refused = FakeResolver({("7.113.0.203.zen.spamhaus.org", "A"): ["127.255.255.254"]})
    async with make_ctx(routes({}), resolver=refused) as ctx:
        result = await net_blocklists.dnsbl(ent("ip", "203.0.113.7"), ctx)
    assert result.entities == []
    assert result.note == "Not on any of the 4 lists that answered; Spamhaus ZEN gave no answer because it does not answer public DNS resolvers"


async def test_blocklists_all_failing_is_an_error():
    resolver = FakeResolver({(net_blocklists.query_name("203.0.113.7", bl.zone), "A"): DnsError("x") for bl in net_blocklists.BLOCKLISTS})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        with pytest.raises(SourceError):
            await net_blocklists.dnsbl(ent("ip", "203.0.113.7"), ctx)


# ---------------------------------------------------------------- reverse IP
async def test_reverse_ip_links_domains():
    text = "example.com\nwww.example.com\nexample.org\nnot a domain\n"
    root = ent("ip", "203.0.113.7")
    async with make_ctx(routes({"api.hackertarget.com/reverseiplookup/": httpx.Response(200, text=text)})) as ctx:
        result = await net_reverse_ip.reverse_ip(root, ctx)
    assert [d.value for d in by_type(result.entities, "domain")] == ["example.com", "www.example.com", "example.org"]
    assert all(d.confidence == "likely" for d in by_type(result.entities, "domain"))
    assert {e.label for e in result.edges} == {"hosts"}
    described(result, root)


async def test_reverse_ip_shared_hosting_is_capped_and_unverified():
    text = "\n".join(f"site{i}.example" for i in range(60))
    async with make_ctx(routes({"api.hackertarget.com/reverseiplookup/": httpx.Response(200, text=text)})) as ctx:
        result = await net_reverse_ip.reverse_ip(ent("ip", "203.0.113.7"), ctx)
    domains = by_type(result.entities, "domain")
    assert len(domains) == 40 and all(d.confidence == "unverified" for d in domains)
    assert result.note == "Showing 40 of 60 domains"
    (note,) = by_type(result.entities, "ip")
    assert note.findings[0].label == "Shared hosting" and note.props["domains_on_address"] == "60"


async def test_reverse_ip_empty_and_quota():
    async with make_ctx(routes({"api.hackertarget.com/reverseiplookup/": httpx.Response(200, text="No DNS A records found for 203.0.113.7")})) as ctx:
        assert (await net_reverse_ip.reverse_ip(ent("ip", "203.0.113.7"), ctx)).entities == []
    async with make_ctx(routes({"api.hackertarget.com/reverseiplookup/": httpx.Response(200, text="API count exceeded - Increase Quota with Membership")})) as ctx:
        with pytest.raises(SourceLimited):
            await net_reverse_ip.reverse_ip(ent("ip", "203.0.113.7"), ctx)
