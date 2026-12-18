"""Network group (2.1): shared helpers and how the new sources are registered. Offline."""
import asyncio
import base64
import json

import httpx
import pytest
from conftest import FakeResolver, json_response, make_ctx, routes

from engine import resolver as resolver_mod
from engine.registry import REGISTRY
from engine.settings import SettingsStore
from engine.transforms import net_common
from engine.types import ENTITY_TYPES

NEW_SOURCES = {
    "ripestat": {"ip", "asn"},
    "greynoise": {"ip"},
    "dnsbl": {"ip"},
    "reverse_ip": {"ip"},
    "dns_details": {"domain"},
    "certspotter": {"domain"},
    "crtsh_certificate": {"certificate"},
    "robots": {"domain"},
    "tech": {"domain"},
    "favicon": {"domain"},
    "subdomains": {"domain"},
    "subdomains_large": {"domain"},
}
ACTIVE = {"subdomains", "subdomains_large"}

# Self-signed, made for these tests: serial 04ab0c5e11, CN example.org, issuer O=Example Trust,
# names example.org, www.example.org, *.example.org, example.net, valid 2025-03-02 to 2025-05-31.
CERT_ORG = (
    "MIIBkDCCATagAwIBAgIFBKsMXhEwCgYIKoZIzj0EAwIwQDELMAkGA1UEBhMCVVMxFjAUBgNVBAoMDUV4YW1wbGUgVHJ1c3QxGTAXBgNVBAMMEEV4"
    "YW1wbGUgVHJ1c3QgUjEwHhcNMjUwMzAyMDAwMDAwWhcNMjUwNTMxMDAwMDAwWjAWMRQwEgYDVQQDDAtleGFtcGxlLm9yZzBZMBMGByqGSM49AgEG"
    "CCqGSM49AwEHA0IABHQDrpCpe6mOgBMVOgbuVpL3NZ8Es+D00no4Ye0L69BuACXuDfz3z/Uqu+WYU9ol6Tl9DEHM0Ka/pi9ihQK58v6jRzBFMEMG"
    "A1UdEQQ8MDqCC2V4YW1wbGUub3Jngg93d3cuZXhhbXBsZS5vcmeCDSouZXhhbXBsZS5vcmeCC2V4YW1wbGUubmV0MAoGCCqGSM49BAMCA0gAMEUC"
    "IQDKQfqQQJxscZmO4N1W8EV1sQrjng2rK0F8k01HVv0tmgIgPWyhoSL5f+eZPW6I4PeF6/2OzrkqenWYbda+w9jwdD8="
)
# Serial 8fedcba987654321 (the top bit is set, so DER stores a leading zero byte), CN www.example.com,
# valid 2051-01-02 to 2051-04-02 (GeneralizedTime).
CERT_COM = (
    "MIIBkjCCATmgAwIBAgIJAI/ty6mHZUMhMAoGCCqGSM49BAMCMEAxCzAJBgNVBAYTAlVTMRYwFAYDVQQKDA1FeGFtcGxlIFRydXN0MRkwFwYDVQQD"
    "DBBFeGFtcGxlIFRydXN0IFIxMCIYDzIwNTEwMTAyMDAwMDAwWhgPMjA1MTA0MDIwMDAwMDBaMBoxGDAWBgNVBAMMD3d3dy5leGFtcGxlLmNvbTBZ"
    "MBMGByqGSM49AgEGCCqGSM49AwEHA0IABHQDrpCpe6mOgBMVOgbuVpL3NZ8Es+D00no4Ye0L69BuACXuDfz3z/Uqu+WYU9ol6Tl9DEHM0Ka/pi9i"
    "hQK58v6jPjA8MDoGA1UdEQQzMDGCD3d3dy5leGFtcGxlLmNvbYILZXhhbXBsZS5jb22CEWFkYS1xdWlsbC5leGFtcGxlMAoGCCqGSM49BAMCA0cA"
    "MEQCIH5Pf5mY3yCd01nM2o29pfbOka6NiPDTlaT3EZCwXgWKAiAu1aDEJiyF0vTFwAFb2812K8YqxBUuD7lVD/MBBdr+hQ=="
)


# ---------------------------------------------------------------- registration
def test_new_sources_are_registered_with_plain_descriptions():
    for sid, accepts in NEW_SOURCES.items():
        t = REGISTRY[sid]
        assert set(t.accepts) == accepts and set(t.accepts) <= set(ENTITY_TYPES)
        assert t.network and t.needs_key is None
        assert t.active == (sid in ACTIVE), sid
        assert 20 < len(t.description) < 160 and not t.description.endswith(".")
        assert "AI" not in t.description.split()


def test_active_sources_start_switched_off():
    known = list(REGISTRY)
    store = SettingsStore(None, known, [sid for sid, t in REGISTRY.items() if t.active])
    assert ACTIVE <= set(store.current.disabled_sources)
    assert not ({"ripestat", "tech", "favicon"} & set(store.current.disabled_sources))


def test_wordlists_and_fingerprints_are_bundled_with_their_licences():
    data = net_common.__file__.rsplit("transforms", 1)[0] + "data/"
    for name in ("technologies.json", "technologies.LICENSE.txt", "subdomains-small.txt", "subdomains-large.txt", "subdomains.LICENSE.txt"):
        with open(data + name, encoding="utf-8") as fh:
            text = fh.read()
        assert text.strip()
        if name.endswith("LICENSE.txt"):
            assert "MIT License" in text and "Permission is hereby granted" in text
    db = json.load(open(data + "technologies.json", encoding="utf-8"))
    assert "MIT" in db["source"] and len(db["technologies"]) > 2000


# ---------------------------------------------------------------- murmurhash3
@pytest.mark.parametrize(
    "data, seed, expected",
    [
        (b"", 0, 0),
        (b"", 1, 0x514E28B7),
        (b"aaaa", 0x9747B28C, 0x5A97808A),
        (b"Hello, world!", 0x9747B28C, 0x24884CBA),
        (b"The quick brown fox jumps over the lazy dog", 0x9747B28C, 0x2FA826CD),
    ],
)
def test_murmur3_known_vectors(data, seed, expected):
    assert net_common.murmur3_32(data, seed) & 0xFFFFFFFF == expected


def test_murmur3_is_signed_like_mmh3_and_favicon_hash_matches_shodan():
    assert net_common.murmur3_32(b"foo") == -156908512  # mmh3.hash("foo")
    # mmh3.hash(base64.encodebytes(body)), computed with the mmh3 package
    assert net_common.favicon_hash(bytes(range(256)) * 3) == 1836528006
    assert net_common.favicon_hash(b"\x00\x00\x01\x00" + b"daniel-hart favicon" * 10) == 155712347


# ---------------------------------------------------------------- certificates
@pytest.mark.parametrize(
    "raw, value",
    [("04:AB:0c", "4ab0c"), ("04 ab 0c", "4ab0c"), ("0004AB0C", "4ab0c"), ("00", "0"), (0x4AB0C, "4ab0c"), ("xyz", None), ("", None), (None, None)],
)
def test_serial_value(raw, value):
    assert net_common.serial_value(raw) == value


def test_der_reader_takes_serial_names_and_both_time_formats():
    org = net_common.read_der_certificate(base64.b64decode(CERT_ORG))
    assert (org.serial, org.subject_cn, org.issuer) == ("4ab0c5e11", "example.org", "Example Trust")
    assert (org.valid_from, org.valid_until) == ("2025-03-02T00:00:00Z", "2025-05-31T00:00:00Z")
    com = net_common.read_der_certificate(base64.b64decode(CERT_COM))
    assert com.serial == "8fedcba987654321"  # the DER padding byte is not part of the serial
    assert com.valid_from == "2051-01-02T00:00:00Z"
    with pytest.raises(net_common.DerError):
        net_common.read_der_certificate(b"\x30\x05\x02\x01")
    with pytest.raises(net_common.DerError):
        net_common.read_der_certificate(b"not a certificate")


def test_certificate_entity_follows_the_contract():
    e = net_common.certificate_entity(
        serial="4ab0c5e11",
        common_name="example.org",
        issuer="Example Trust",
        names=["example.org", "www.example.org"],
        valid_from="2025-03-02T00:00:00Z",
        valid_until="2025-05-31T00:00:00Z",
        fingerprint="ab" * 32,
        log="crt.sh",
        method="test",
    )
    assert e.id == "certificate:4ab0c5e11" and e.label == "example.org (issued 2025-03-02)"
    assert e.props["names"] == "example.org, www.example.org" and e.props["valid_until"] == "2025-05-31"
    assert [t.label for t in e.times] == ["Certificate issued", "Certificate expires"]
    assert e.confidence == "confirmed" and e.url == "https://crt.sh/?serial=04ab0c5e11"
    assert net_common.issuer_from_dn("C=US, O=Example Trust, CN=Example Trust R1") == "Example Trust"
    assert net_common.issuer_from_dn("CN=Example Root") == "Example Root"


def test_caa_text_reads_the_generic_form():
    raw = "\\# 19 00 05 69 73 73 75 65 65 78 61 6d 70 6c 65 2e 6f 72 67"
    assert net_common.caa_text(raw) == '0 issue "example.org"'
    assert net_common.caa_text('0 issue "example.org"') == '0 issue "example.org"'
    assert net_common.caa_text("\\# 1 00") == "\\# 1 00"


# ---------------------------------------------------------------- once per run, pacing, DoH
async def test_once_per_run_shares_one_answer_and_survives_a_caller_giving_up():
    calls = []

    async def work():
        calls.append(1)
        await asyncio.sleep(0.05)
        return "answer"

    async with make_ctx(routes({})) as ctx:
        quitter = asyncio.ensure_future(net_common.once_per_run(ctx, "k", work))
        await asyncio.sleep(0.01)
        quitter.cancel()
        assert await net_common.once_per_run(ctx, "k", work) == "answer"
        assert await net_common.once_per_run(ctx, "k", work) == "answer"
    async with make_ctx(routes({})) as other_run:
        assert await net_common.once_per_run(other_run, "k", work) == "answer"
    assert len(calls) == 2  # once per run


async def test_shared_answers_go_away_with_their_run():
    import gc
    import weakref

    async with make_ctx(routes({"example.com/": httpx.Response(200, text="<p>hi</p>")})) as ctx:
        page = await net_common.homepage(ctx, "example.com")
        assert page.ok
        gone = weakref.ref(ctx.net)
    del ctx, page
    gc.collect()
    assert gone() is None


async def test_once_per_run_shares_errors_without_unretrieved_warnings():
    async def boom():
        raise ValueError("nope")

    async with make_ctx(routes({})) as ctx:
        for _ in range(2):
            with pytest.raises(ValueError):
                await net_common.once_per_run(ctx, "bad", boom)


async def test_pacer_spaces_requests():
    p = net_common.Pacer(0.02)
    loop = asyncio.get_running_loop()
    start = loop.time()
    for _ in range(4):
        await p.wait()
    assert loop.time() - start >= 0.055
    assert net_common.pacer("x", 0.5) is net_common.pacer("x", 0.5)


async def test_dns_query_asks_doh_itself_for_types_the_resolver_lacks():
    seen = []

    def doh(request):
        seen.append((request.url.params["name"], request.url.params["type"]))
        rtype = request.url.params["type"]
        answers = {
            "SOA": [{"type": 6, "data": "ns1.example.com. hostmaster.example.com. 2025030201 7200 3600 1209600 3600"}],
            "CAA": [{"type": 257, "data": "\\# 19 00 05 69 73 73 75 65 65 78 61 6d 70 6c 65 2e 6f 72 67"}],
            "DS": [],
        }[rtype]
        return json_response({"Status": 0, "Answer": answers})

    async with make_ctx(routes({"cloudflare-dns.com/dns-query": doh})) as ctx:
        ctx.dns = resolver_mod.DohResolver(ctx.net)
        soa = await net_common.dns_query(ctx, "example.com", "SOA")
        caa = await net_common.dns_query(ctx, "example.com", "CAA")
        ds = await net_common.dns_query(ctx, "example.com", "DS")
    assert soa == ["ns1.example.com. hostmaster.example.com. 2025030201 7200 3600 1209600 3600"]
    assert caa == ['0 issue "example.org"'] and ds == []
    assert seen == [("example.com", "SOA"), ("example.com", "CAA"), ("example.com", "DS")]


async def test_dns_query_uses_the_engine_resolver_otherwise():
    resolver = FakeResolver({("example.com", "SOA"): ["a. b. 1 2 3 4 5"]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        assert await net_common.dns_query(ctx, "example.com", "SOA") == ["a. b. 1 2 3 4 5"]


async def test_doh_errors_are_dns_errors():
    async with make_ctx(routes({"cloudflare-dns.com/dns-query": json_response({"Status": 2})})) as ctx:
        ctx.dns = resolver_mod.DohResolver(ctx.net)
        with pytest.raises(resolver_mod.DnsError):
            await net_common.dns_query(ctx, "example.com", "SOA")
    async with make_ctx(routes({"cloudflare-dns.com/dns-query": httpx.Response(500)})) as ctx:
        ctx.dns = resolver_mod.DohResolver(ctx.net)
        with pytest.raises(resolver_mod.DnsError):
            await net_common.dns_query(ctx, "example.com", "CAA")
