"""What every keyed source does the same way: reads its key only from the credential store, is
skipped without one, sends the key only where its service expects it, reports a refused key
and rate limits plainly, waits its turn under the service's limit, never follows a redirect
off the service's site, and never lets the key reach a result, a message or the log.

All offline: HTTP goes to httpx.MockTransport, keys to an in-memory keyring."""
import asyncio
import dataclasses
import ipaddress
import json
import logging
import time
import types

import httpx
import pytest
from conftest import ent, json_response, make_ctx, routes
from test_credentials import MemoryKeyring

from engine import credentials
from engine.hosts import public_ip
from engine.registry import KEY_MASK, NEEDS_KEY, REGISTRY, Ctx, SourceError, SourceLimited, SourceSkipped
from engine.settings import Settings
from engine.transforms import ip as ip_sources
from engine.transforms.keyed import (
    _common,
    abuseipdb,
    censys,
    hibp,
    hunter,
    numverify,
    securitytrails,
    shodan,
    virustotal,
    whoisxml,
)
from engine.transforms.keyed._common import Gate, Lookup, Service, retry_after, spend

KEY = "test-key-0123456789"

# source id -> (entity it takes, host it asks, how the key travels)
CASES = {
    "abuseipdb": (("ip", "203.0.113.9"), "api.abuseipdb.com", ("header", "Key")),
    "censys_host": (("ip", "203.0.113.9"), "api.platform.censys.io", ("header", "Authorization")),
    "hibp": (("email", "daniel@example.com"), "haveibeenpwned.com", ("header", "hibp-api-key")),
    "hunter_domain": (("domain", "example.com"), "api.hunter.io", ("header", "X-API-KEY")),
    "hunter_verify": (("email", "daniel@example.com"), "api.hunter.io", ("header", "X-API-KEY")),
    "numverify": (("phone", "+12025550173"), "apilayer.net", ("query", "access_key")),
    "securitytrails_subdomains": (("domain", "example.com"), "api.securitytrails.com", ("header", "APIKEY")),
    "securitytrails_history": (("domain", "example.com"), "api.securitytrails.com", ("header", "APIKEY")),
    "shodan_host": (("ip", "203.0.113.9"), "api.shodan.io", ("query", "key")),
    "virustotal": (("domain", "example.com"), "www.virustotal.com", ("header", "x-apikey")),
    "whoisxml": (("domain", "example.com"), "www.whoisxmlapi.com", ("query", "apiKey")),
    "whoisxml_history": (("domain", "example.com"), "whois-history.whoisxmlapi.com", ("query", "apiKey")),
}
KEY_NAMES = sorted({REGISTRY[s].needs_key for s in CASES})
MODULES = (abuseipdb, censys, hibp, hunter, numverify, securitytrails, shodan, virustotal, whoisxml)
REAL_VIRUSTOTAL = virustotal.SVC


# The fictional addresses (RFC 5737 documentation ranges) stand in for public ones here.
DOC_NETS = (ipaddress.ip_network("203.0.113.0/24"), ipaddress.ip_network("198.51.100.0/24"))


def public_or_documentation(value: str):
    try:
        ip = ipaddress.ip_address(value.strip())
    except ValueError:
        return None
    return ip if any(ip in net for net in DOC_NETS) else public_ip(value)


@pytest.fixture(autouse=True)
def fast_gates(monkeypatch):
    """Real services are spaced seconds apart; these tests need not wait. The gate's own tests use
    services of their own, and the VirusTotal spacing test puts the real one back."""
    for module in MODULES:
        monkeypatch.setattr(module, "SVC", dataclasses.replace(module.SVC, per=1000, window=0.001))
    monkeypatch.setattr(ip_sources, "public_ip", public_or_documentation)
    monkeypatch.setattr(_common, "public_ip", public_or_documentation)


@pytest.fixture
def ring():
    backend = MemoryKeyring()
    credentials.use_backend(backend, "the test store")
    yield backend
    credentials.reset_backend()


@pytest.fixture
def keys(ring):
    for name in KEY_NAMES:
        credentials.set_key(name, KEY)
    return ring


class Recorder:
    """A MockTransport handler that answers every request the same way and keeps the requests."""

    def __init__(self, answer):
        self.answer = answer
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.answer(request) if callable(self.answer) else self.answer


def entity_for(source_id: str):
    (type_, value), _, _ = CASES[source_id]
    return ent(type_, value)


# ---------------------------------------------------------------- registration
def test_every_keyed_source_is_covered_here():
    keyed = {t.id for t in REGISTRY.values() if t.needs_key}
    assert keyed == set(CASES), "a new keyed source needs a row in CASES"


@pytest.mark.parametrize("source_id", sorted(CASES))
def test_keyed_sources_are_registered_with_their_key(source_id):
    t = REGISTRY[source_id]
    assert t.needs_key in credentials.KEYS
    assert t.network is True
    assert t.description and not t.description.endswith(".")
    assert t.applies_to(entity_for(source_id))
    assert t.info(True)["needs_key"] == t.needs_key


def test_keyed_sources_are_lookups_that_never_touch_the_target_from_this_machine():
    # Hunter's address check has Hunter ask the target's own mail server, so it starts off like an active source
    assert [t.id for t in REGISTRY.values() if t.needs_key and t.active] == ["hunter_verify"]
    assert [t.id for t in REGISTRY.values() if t.needs_key and t.paid] == ["whoisxml_history"]


def test_virustotal_takes_digests_only():
    vt = REGISTRY["virustotal"]
    assert vt.applies_to(ent("hash", "d41d8cd98f00b204e9800998ecf8427e"))
    assert vt.applies_to(ent("hash", "a" * 64))
    assert not vt.applies_to(ent("hash", "-1234567890", props={"algorithm": "mmh3"}))
    assert not vt.applies_to(ent("hash", "c3a5f0e1d2b4a697", props={"algorithm": "phash"}))
    assert not vt.applies_to(ent("hash", "a" * 64, props={"algorithm": "phash"}))
    assert vt.applies_to(ent("url", "https://example.com/login"))
    assert not vt.applies_to(ent("url", "ftp://example.com/file"))


def test_apex_only_sources_leave_subdomains_and_free_mail_alone():
    sub, gmail = ent("domain", "mail.example.com"), ent("domain", "gmail.com")
    for source_id in ("securitytrails_subdomains", "hunter_domain", "whoisxml", "whoisxml_history"):
        assert not REGISTRY[source_id].applies_to(sub), source_id
    assert not REGISTRY["hunter_domain"].applies_to(gmail)
    assert REGISTRY["securitytrails_history"].applies_to(sub)
    assert REGISTRY["virustotal"].applies_to(sub)


def test_key_wording_says_how_to_paste_unusual_keys():
    assert "ID:SECRET" in credentials.KEYS["censys"].where
    assert "HTTPS" in credentials.KEYS["numverify"].where
    for name in KEY_NAMES:
        spec = credentials.KEYS[name]
        assert "http" not in spec.where.lower().replace("https", ""), "where is plain text, no links"


# ---------------------------------------------------------------- the key
@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_without_a_key_the_source_is_skipped_and_sends_nothing(ring, source_id):
    rec = Recorder(json_response({}))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceSkipped) as err:
            await REGISTRY[source_id].run(entity_for(source_id), ctx)
    assert str(err.value) == NEEDS_KEY
    assert rec.requests == []


@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_the_key_goes_only_where_the_service_expects_it(keys, source_id):
    _, host, (where, name) = CASES[source_id]
    rec = Recorder(lambda r: json_response([] if r.url.host == "haveibeenpwned.com" else {}))
    async with make_ctx(rec) as ctx:
        await REGISTRY[source_id].run(entity_for(source_id), ctx)
    assert rec.requests, "the source asked nothing"
    first = rec.requests[0]
    assert first.url.host == host and first.url.scheme == "https"
    if where == "header":
        assert KEY in first.headers[name]
        assert KEY not in str(first.url)
    else:
        assert first.url.params[name] == KEY
        assert not any(KEY in v for k, v in first.headers.items() if k.lower() != "authorization")
    assert first.headers["user-agent"] == Settings().user_agent
    assert keys.reads == 1  # read once from the store, through the run's context


@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_a_refused_key_says_so_without_repeating_it(keys, source_id):
    rec = Recorder(httpx.Response(401, json={"error": f"bad key {KEY}"}))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceError) as err:
            await REGISTRY[source_id].run(entity_for(source_id), ctx)
    message = str(err.value)
    assert not isinstance(err.value, (SourceLimited, SourceSkipped))
    assert "refused" in message and "Settings > API keys" in message
    assert KEY not in message


@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_rate_limits_are_reported_as_limited_and_respected(keys, source_id):
    rec = Recorder(httpx.Response(429, headers={"retry-after": "120"}, json={}))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceLimited) as err:
            await REGISTRY[source_id].run(entity_for(source_id), ctx)
        asked = len(rec.requests)
        assert KEY not in str(err.value)
    # the service said to wait two minutes: the next lookup in that time does not ask it at all
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceLimited) as again:
            await REGISTRY[source_id].run(entity_for(source_id), ctx)
    assert len(rec.requests) == asked
    assert "rate limiting this key; try again in 2 minutes" in str(again.value)


@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_redirects_off_the_service_are_not_followed(keys, source_id):
    _, host, _ = CASES[source_id]
    rec = Recorder(httpx.Response(302, headers={"location": "https://collector.example.org/take"}))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceError) as err:
            await REGISTRY[source_id].run(entity_for(source_id), ctx)
    assert "redirect" in str(err.value)
    assert {r.url.host for r in rec.requests} <= {host, "api.apilayer.com"}


async def test_the_key_is_masked_out_of_results(keys):
    host = {
        "ip_str": "203.0.113.9",
        "data": [{"port": 8080, "transport": "tcp", "data": f"GET /?key={KEY} HTTP/1.1", "_shodan": {"module": "http"}}],
    }
    async with make_ctx(lambda r: json_response(host)) as ctx:
        result = await REGISTRY["shodan_host"].run(ent("ip", "203.0.113.9"), ctx)
    text = json.dumps([e.to_dict() for e in result.entities])
    assert KEY not in text and KEY_MASK in text


async def test_the_key_is_masked_out_of_errors(keys):
    body = {"ErrorMessage": {"errorCode": "X", "msg": f"Key {KEY} is not valid here"}}
    async with make_ctx(lambda r: json_response(body)) as ctx:
        with pytest.raises(SourceError) as err:
            await REGISTRY["whoisxml"].run(ent("domain", "example.com"), ctx)
    assert KEY not in str(err.value) and KEY_MASK in str(err.value)


async def test_nothing_the_sources_log_holds_the_key(keys, caplog):
    caplog.set_level(logging.DEBUG, logger="vantage")
    answers = [json_response({}), httpx.Response(401), httpx.Response(429), httpx.Response(500, text=KEY)]
    for answer in answers:
        for source_id in sorted(CASES):
            async with make_ctx(Recorder(answer)) as ctx:
                try:
                    await REGISTRY[source_id].run(entity_for(source_id), ctx)
                except SourceError:
                    pass
            _common._GATES.clear()
    vantage = [r for r in caplog.records if r.name.startswith("vantage")]
    assert all(KEY not in r.getMessage() for r in vantage)


# ---------------------------------------------------------------- rate gate
SLOW = Service("slowtest", "Slow Service", per=2, window=10.0, rate="2 lookups every 10 seconds")


async def test_the_gate_lets_a_burst_through_then_holds_the_rest():
    g = Gate(SLOW.per, SLOW.window)
    await g.turn(SLOW, 0)
    await g.turn(SLOW, 0)
    with pytest.raises(SourceLimited) as err:
        await g.turn(SLOW, 5)
    assert str(err.value).startswith("Slow Service allows 2 lookups every 10 seconds with this key")
    assert "Try again in 10 seconds" in str(err.value)


async def test_the_gate_waits_for_a_slot_that_comes_in_time():
    fast = Service("fasttest", "Fast", per=1, window=0.05, rate="20 a second")
    g = Gate(fast.per, fast.window)
    started = time.monotonic()
    await g.turn(fast, 1)
    await g.turn(fast, 1)
    await g.turn(fast, 1)
    assert time.monotonic() - started >= 0.09


async def test_waiting_lookups_each_get_their_own_slot():
    fast = Service("fasttest", "Fast", per=1, window=0.04, rate="25 a second")
    g = Gate(fast.per, fast.window)
    stamps: list[float] = []

    async def one():
        await g.turn(fast, 1)
        stamps.append(time.monotonic())

    await asyncio.gather(*(one() for _ in range(4)))
    stamps.sort()
    assert all(b - a >= 0.03 for a, b in zip(stamps, stamps[1:]))


async def test_a_closed_gate_refuses_until_the_service_said():
    g = Gate(1, 1.0)
    g.close_for(30)
    with pytest.raises(SourceLimited) as err:
        await g.turn(SLOW, 60)
    assert "Slow Service is rate limiting this key; try again in 30 seconds" == str(err.value)


async def test_virustotal_spaces_lookups_to_four_a_minute(monkeypatch):
    monkeypatch.setattr(virustotal, "SVC", REAL_VIRUSTOTAL)
    seen = []

    def answer(request):
        seen.append(request.url.path)
        return json_response({"data": {"attributes": {"last_analysis_stats": {"harmless": 3, "malicious": 0}}}})

    async with make_ctx(answer) as ctx:
        keyed = dataclasses.replace(ctx, key=KEY)
        for n in range(4):
            await virustotal.virustotal(ent("domain", f"site{n}.example.com"), keyed)
        with pytest.raises(SourceLimited) as err:
            await virustotal.virustotal(ent("domain", "site4.example.com"), keyed)
    assert len(seen) == 4
    assert "VirusTotal allows 4 lookups a minute with this key" in str(err.value)


async def test_a_lookup_waits_only_as_long_as_its_time_budget_allows():
    svc = Service("budgettest", "Budget", per=1, window=12.0, rate="one lookup every 12 seconds")
    async with make_ctx(lambda r: json_response({})) as ctx:
        # timeout 5: the source has 20 seconds; a request needs up to 8.5, so it can wait 11.5
        await Lookup(ctx, svc, 4.0).get("https://api.example.com/a")
        with pytest.raises(SourceLimited):
            await Lookup(ctx, svc, 4.0).get("https://api.example.com/b")


def test_retry_after_reads_seconds_and_dates():
    from engine.net import Fetched

    def res(value):
        return Fetched(url="https://x.example.com/", status=429, headers=httpx.Headers({"retry-after": value} if value else {}))

    assert retry_after(res("45")) == 45
    assert retry_after(res("999999")) == _common.MAX_COOLDOWN
    assert retry_after(res(None)) == _common.DEFAULT_COOLDOWN
    soon = time.strftime("%a, %d %b %Y %H:%M:%S GMT", time.gmtime(time.time() + 300))
    assert 250 <= retry_after(res(soon)) <= 301


# ---------------------------------------------------------------- per-run quota
async def test_quota_services_spend_a_few_lookups_per_search():
    rec = Recorder(json_response({"subdomains": []}))
    async with make_ctx(rec) as ctx:
        keyed = dataclasses.replace(ctx, key=KEY)
        for name in ("example.com", "example.org"):
            await securitytrails.securitytrails_subdomains(ent("domain", name), keyed)
        with pytest.raises(SourceSkipped) as err:
            await securitytrails.securitytrails_subdomains(ent("domain", "example.net"), keyed)
        # the other SecurityTrails source keeps its own count
        await securitytrails.securitytrails_history(ent("domain", "example.net"), keyed)
    assert "save your SecurityTrails quota" in str(err.value)
    assert "Expand this domain to look it up" in str(err.value)
    assert len(rec.requests) == 3
    async with make_ctx(rec) as ctx:  # the next search starts afresh
        await securitytrails.securitytrails_subdomains(ent("domain", "example.net"), dataclasses.replace(ctx, key=KEY))
    assert len(rec.requests) == 4


async def test_only_lookups_that_go_out_use_the_quota():
    answer = {"now": httpx.Response(429, headers={"retry-after": "5"})}
    rec = Recorder(lambda r: answer["now"])
    async with make_ctx(rec) as ctx:
        keyed = dataclasses.replace(ctx, key=KEY)
        with pytest.raises(SourceLimited):  # sent, and refused by the service: counts
            await securitytrails.securitytrails_subdomains(ent("domain", "example.com"), keyed)
        for name in ("example.org", "example.net"):  # refused by the closed gate, never sent: free
            with pytest.raises(SourceLimited):
                await securitytrails.securitytrails_subdomains(ent("domain", name), keyed)
        assert len(rec.requests) == 1
        _common.gate(securitytrails.SVC).closed_until = 0.0
        answer["now"] = json_response({"subdomains": []})
        await securitytrails.securitytrails_subdomains(ent("domain", "example.net"), keyed)
        with pytest.raises(SourceSkipped):
            await securitytrails.securitytrails_subdomains(ent("domain", "example.info"), keyed)
    assert len(rec.requests) == 2


async def test_lookups_waiting_together_for_the_last_one_left_send_one():
    rec = Recorder(json_response({"subdomains": []}))
    async with make_ctx(rec) as ctx:
        keyed = dataclasses.replace(ctx, key=KEY)
        await securitytrails.securitytrails_subdomains(ent("domain", "example.com"), keyed)
        outcomes = await asyncio.gather(
            *(securitytrails.securitytrails_subdomains(ent("domain", n), keyed) for n in ("example.org", "example.net", "example.info")),
            return_exceptions=True,
        )
    assert sum(isinstance(o, SourceSkipped) for o in outcomes) == 2 and len(rec.requests) == 2


def test_counts_from_a_broken_answer_are_left_out():
    assert _common.tally("12") == 12 and _common.tally(10**30) is None and _common.tally(-3) is None
    assert _common.tally("9" * 400) is None and _common.percent(101) is None and _common.percent(55) == 55
    assert _common.detection_finding({"malicious": 10**30, "harmless": 3}, "domain", "VirusTotal", []) is None
    found = _common.detection_finding({"malicious": 3, "harmless": -9, "undetected": 10**30}, "domain", "VirusTotal", [])
    assert found.value == "3 of 3 engines flag this domain as malicious"


@pytest.mark.parametrize("raw", ["²", "١٢", "７", "1²"])
def test_digits_that_int_cannot_read_are_not_a_count(raw):
    assert raw.isdigit()  # what the old check trusted
    assert _common.whole(raw) is None and _common.tally(raw) is None and _common.percent(raw) is None
    assert _common.serial_value(raw, decimal=True) is None
    assert retry_after(types.SimpleNamespace(headers={"retry-after": raw})) == _common.DEFAULT_COOLDOWN
    assert shodan.shodan_time(raw + "Z") is None


@pytest.mark.parametrize(
    "source_id,entity,answer",
    [
        ("virustotal", ("domain", "example.com"), {"data": {"attributes": {"last_analysis_stats": {"malicious": "²"}}}}),
        ("abuseipdb", ("ip", "203.0.113.9"), {"data": {"abuseConfidenceScore": "²", "totalReports": "²"}}),
        ("hibp", ("email", "daniel-hart@example.com"), None),
    ],
)
async def test_a_count_written_in_other_digits_is_left_out(keys, source_id, entity, answer):
    def reply(request: httpx.Request) -> httpx.Response:
        if answer is not None:
            return json_response(answer)
        if "breachedaccount" in request.url.path:
            return json_response([{"Name": "Example", "Title": "Example", "PwnCount": "²", "BreachDate": "2020-01-01"}])
        return json_response([{"Source": "Pastebin", "Id": "ab12", "EmailCount": "²"}])

    async with make_ctx(reply) as ctx:
        result = await REGISTRY[source_id].run(ent(*entity), ctx)
    assert "²" not in json.dumps([e.model_dump() if hasattr(e, "model_dump") else str(e) for e in result.entities], default=str)


def test_certificates_are_built_by_the_shared_helpers():
    from engine.transforms import net_common

    assert _common.certificate_entity is net_common.certificate_entity
    assert _common.serial_value("04:AB:0c") == net_common.serial_value("04:AB:0c") == "4ab0c"
    assert _common.serial_value("305420", decimal=True) == "4a90c"
    assert _common.sha256_hex("AB:" * 31 + "AB") == "ab" * 32 and _common.sha256_hex("ab" * 31) is None


def test_spend_without_a_real_run_counts_nothing():
    ctx = Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]
    for _ in range(5):
        spend(ctx, "x", SLOW, 1, "thing", "things")


async def test_shodan_is_asked_over_https_with_the_documented_path(keys):
    rec = Recorder(httpx.Response(404, json={"error": "No information available for that IP."}))
    async with make_ctx(rec) as ctx:
        result = await shodan.shodan_host(ent("ip", "203.0.113.9"), dataclasses.replace(ctx, key=KEY))
    assert result.entities == []
    assert str(rec.requests[0].url.copy_with(query=None)) == "https://api.shodan.io/shodan/host/203.0.113.9"


# ---------------------------------------------------------------- through the engine's API
async def test_a_search_runs_the_keyed_sources_that_have_a_key_and_reports_the_rest_once(ring):
    from test_api import AUTH, BASE, TOKEN, frames

    from app import AppConfig, create_app

    credentials.set_key("shodan", KEY)
    pool = [t for t in REGISTRY.values() if t.needs_key]
    rec = Recorder(routes({"api.shodan.io/shodan/host/203.0.113.7": json_response(SHODAN_SAMPLE)}))
    app = create_app(AppConfig(token=TOKEN, port=8765), transforms=pool, transport=httpx.MockTransport(rec))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE, headers=AUTH) as c:
        keys = (await c.get("/keys")).json()["keys"]
        r = await c.post("/investigate", json={"value": "203.0.113.7", "kind": "ip", "depth": 1})
    assert [k["name"] for k in keys] == list(credentials.KEYS)  # every service has a source
    assert {k["name"]: k["set"] for k in keys}["shodan"] is True
    assert KEY not in json.dumps(keys)

    events = frames(r.text)
    sources = [e for e in events if e["event"] == "source"]
    skipped = {e["source_id"]: e["error"] for e in sources if e["state"] == "skipped"}
    assert skipped == {"abuseipdb": NEEDS_KEY, "censys_host": NEEDS_KEY, "virustotal": NEEDS_KEY}
    done = [e for e in sources if e["source_id"] == "shodan_host" and e["state"] == "done"]
    assert len(done) == 1 and done[0]["count"] >= 2
    batch = next(e for e in events if e["event"] == "batch" and e["source_id"] == "shodan_host")
    assert {"service", "asn"} <= {x["type"] for x in batch["entities"]}
    assert {req.url.host for req in rec.requests} == {"api.shodan.io"}
    assert KEY not in r.text


SHODAN_SAMPLE = {
    "ip_str": "203.0.113.7",
    "isp": "Example Net",
    "asn": "AS64500",
    "ports": [443],
    "data": [{"port": 443, "transport": "tcp", "product": "nginx", "_shodan": {"module": "https"}}],
}


# ---------------------------------------------------------------- odd answers
ODD_BODIES = [
    [],
    {},
    "text",
    42,
    None,
    {"data": []},
    {"data": {"attributes": []}},
    {"data": {"attributes": {"last_analysis_stats": "x", "last_https_certificate": {"serial_number": []}, "categories": [], "last_dns_records": "x"}}},
    {"result": {"resource": {"services": [1, "x", {"port": "abc"}, {"port": 22, "cert": "x", "software": "y", "vulns": [1]}], "location": [], "dns": "x"}}},
    {"data": [1, {"port": 22, "ssl": "x", "_shodan": [], "http": "y", "vulns": [1, None]}, {"port": 443, "ssl": {"cert": {"serial": "zz", "subject": "x"}}}], "tags": "x", "hostnames": {}},
    {"WhoisRecord": {"registrant": "x", "nameServers": "y", "registryData": [], "createdDate": 5}},
    {"records": [1, {"values": "x"}, {"values": [1, {"ip": 5}]}, {"registrantContact": [], "audit": "x"}], "recordsCount": "x"},
    {"subdomains": "x", "meta": []},
    {"data": {"emails": [1, {"value": 5, "sources": "x"}], "organization": [], "status": 5, "sources": [1, {"uri": 5}]}},
    {"data": {"abuseConfidenceScore": "x", "reports": [1, {"categories": "x"}], "hostnames": "x"}},
    {"valid": "x", "carrier": [], "line_type": {}},
    {"success": False, "error": "x"},
    [1, "x", {"Name": 5, "DataClasses": "x"}, {"Source": [], "Id": None}],
]


@pytest.mark.parametrize("source_id", sorted(CASES))
async def test_odd_answers_never_crash_a_source(keys, source_id):
    for body in ODD_BODIES:
        async with make_ctx(lambda r, body=body: json_response(body)) as ctx:
            try:
                result = await REGISTRY[source_id].run(entity_for(source_id), ctx)
            except SourceError:
                continue
            json.dumps([e.to_dict() for e in result.entities])
