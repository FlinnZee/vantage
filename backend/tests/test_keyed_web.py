"""Keyed sources for email addresses, domains and phone numbers (Have I Been Pwned, Hunter,
numverify, SecurityTrails, WhoisXML API): what each makes of its service's answer.
Fictional data only."""
import dataclasses
import json

import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_keyed import KEY, Recorder, fast_gates  # noqa: F401  (fast_gates is autouse)

from engine.registry import SourceError, SourceLimited, SourceSkipped
from engine.transforms.keyed import hibp, hunter, numverify, securitytrails, whoisxml


def keyed(ctx, key=KEY):
    return dataclasses.replace(ctx, key=key)


def edges_of(result):
    return {(e.source, e.target, e.label) for e in result.edges}


def finding_map(entity):
    return {f.label: f for f in entity.findings}


def note_for(result, entity_id):
    return next(e for e in result.entities if e.id == entity_id)


# ---------------------------------------------------------------- Have I Been Pwned
BREACHES = [
    {
        "Name": "OldForum",
        "Title": "Example Shop",
        "Domain": "example.com",
        "BreachDate": "2019-05-01",
        "AddedDate": "2019-07-01T10:00:00Z",
        "PwnCount": 1234567,
        "Description": 'In May 2019, <a href="https://example.com" target="_blank">Example Shop</a> lost data &amp; more.',
        "DataClasses": ["Email addresses", "Passwords", "Usernames"],
        "IsVerified": True,
        "IsFabricated": False,
        "IsSensitive": False,
        "IsSpamList": False,
        "IsMalware": False,
        "IsStealerLog": False,
    },
    {"Name": "HartList", "Title": "Hart List", "BreachDate": "2021-02-03", "DataClasses": ["Email addresses"], "IsSpamList": True, "IsVerified": False, "PwnCount": 10},
]
PASTES = [
    {"Source": "Pastebin", "Id": "AbCd1234", "Title": "dump", "Date": "2020-01-02T03:04:05Z", "EmailCount": 50},
    {"Source": "AdHocUrl", "Id": "https://example.org/list.txt", "Title": None, "Date": None, "EmailCount": 3},
    {"Source": "QuickLeak", "Id": "zzz", "Date": None, "EmailCount": 1},
]
DANIEL = "daniel@example.com"


def hibp_routes(breaches, pastes):
    return routes(
        {
            f"haveibeenpwned.com/api/v3/breachedaccount/{DANIEL}": breaches,
            f"haveibeenpwned.com/api/v3/pasteaccount/{DANIEL}": pastes,
        }
    )


async def test_hibp_breaches_and_pastes():
    rec = Recorder(hibp_routes(json_response(BREACHES), json_response(PASTES)))
    async with make_ctx(rec) as ctx:
        result = await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    first = rec.requests[0]
    assert first.headers["hibp-api-key"] == KEY and first.url.params["truncateResponse"] == "false"
    assert [r.url.path for r in rec.requests] == [f"/api/v3/breachedaccount/{DANIEL}", f"/api/v3/pasteaccount/{DANIEL}"]

    breaches = by_type(result.entities, "breach")
    assert [b.value for b in breaches] == ["HartList", "OldForum"]  # most recent first
    shop = breaches[1]
    assert shop.label == "Example Shop" and shop.confidence == "confirmed"
    assert shop.props["exposed"] == "email addresses, passwords, usernames"
    assert shop.props["records"] == "1,234,567" and shop.props["verified"] == "Yes"
    assert shop.props["about"] == "In May 2019, Example Shop lost data & more."
    assert [(f.label, f.value, f.severity) for f in shop.findings] == [("Breached in", "Example Shop (2019)", "high")]
    assert [(t.label, t.at) for t in shop.times] == [("Example Shop breach", "2019-05-01")]
    spam = breaches[0]
    assert spam.findings[0].value == "Hart List (2021), a spam list" and spam.findings[0].severity == "low"

    pastes = {p.value: p for p in by_type(result.entities, "paste")}
    assert set(pastes) == {"https://pastebin.com/AbCd1234", "https://example.org/list.txt"}
    dump = pastes["https://pastebin.com/AbCd1234"]
    assert dump.label == "dump" and dump.props["site"] == "Pastebin" and dump.props["addresses_in_paste"] == "50"
    assert [(t.label, t.at) for t in dump.times] == [("Pasted", "2020-01-02T03:04:05Z")]
    assert pastes["https://example.org/list.txt"].label == "Paste on a web page"
    elsewhere = finding_map(note_for(result, f"email:{DANIEL}"))["In pastes elsewhere"]
    assert "1 more paste" in elsewhere.value
    assert (f"email:{DANIEL}", "breach:oldforum", "breached in") in edges_of(result)
    assert (f"email:{DANIEL}", "paste:https://pastebin.com/abcd1234", "appears in") in edges_of(result)


async def test_hibp_a_clean_address_is_empty():
    async with make_ctx(lambda r: httpx.Response(404)) as ctx:
        result = await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    assert result.entities == [] and result.note is None


async def test_hibp_keeps_breaches_when_pastes_fail():
    async with make_ctx(hibp_routes(json_response(BREACHES), httpx.Response(503))) as ctx:
        result = await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    assert len(by_type(result.entities, "breach")) == 2
    assert result.note.startswith("Pastes could not be checked this time")


async def test_hibp_with_no_breaches_says_so_when_pastes_fail():
    async with make_ctx(hibp_routes(httpx.Response(404), httpx.Response(429, headers={"retry-after": "30"}))) as ctx:
        result = await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    assert result.entities == []
    assert result.note.startswith("No known breaches. Pastes could not be checked this time")


@pytest.mark.parametrize(
    ("paste_id", "kept"),
    [
        ("https://example.org/list.txt", True),
        ("https://paste.example.net:8443/raw/1", True),
        ("http://example.org/list.txt", False),
        ("https://127.0.0.1/admin", False),
        ("https://192.168.1.1/", False),
        ("https://[::1]/x", False),
        ("https://router.lan/x", False),
        ("https://printer.local/", False),
        ("https://daniel:pw@example.org/list.txt", False),
        ("javascript:alert(1)", False),
        ("https://localhost/", False),
    ],
)
async def test_hibp_only_links_public_https_pastes(paste_id, kept):
    pastes = [{"Source": "AdHocUrl", "Id": paste_id, "Date": None, "EmailCount": 1}]
    async with make_ctx(hibp_routes(httpx.Response(404), json_response(pastes))) as ctx:
        result = await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    assert [p.value for p in by_type(result.entities, "paste")] == ([paste_id] if kept else [])


async def test_hibp_without_a_user_agent_says_so():
    async with make_ctx(lambda r: httpx.Response(403)) as ctx:
        with pytest.raises(SourceError) as err:
            await hibp.hibp(ent("email", DANIEL), keyed(ctx))
    assert "user agent" in str(err.value)


# ---------------------------------------------------------------- Hunter
DOMAIN_SEARCH = {
    "data": {
        "domain": "example.com",
        "disposable": False,
        "webmail": False,
        "accept_all": True,
        "pattern": "{first}.{last}",
        "organization": "Example Inc",
        "industry": "Software",
        "country": "US",
        "emails": [
            {
                "value": "Daniel.Hart@example.com",
                "type": "personal",
                "confidence": 94,
                "sources": [
                    {"domain": "example.org", "uri": "https://example.org/team", "extracted_on": "2024-03-01", "last_seen_on": "2026-11-01", "still_on_page": True},
                    {"domain": "example.org", "uri": "https://example.org/blog", "extracted_on": "2025-01-05", "last_seen_on": "2025-06-01", "still_on_page": False},
                ],
                "first_name": "Daniel",
                "last_name": "Hart",
                "position": "Engineer",
                "seniority": "senior",
                "department": "it",
                "verification": {"date": "2026-11-02", "status": "valid"},
            },
            {"value": "info@example.com", "type": "generic", "confidence": 40, "sources": []},
            {"value": "someone@example.org", "type": "personal", "confidence": 99, "sources": []},
        ],
    },
    "meta": {"results": 37, "limit": 10, "offset": 0},
}


async def test_hunter_domain_search():
    rec = Recorder(json_response(DOMAIN_SEARCH))
    async with make_ctx(rec) as ctx:
        result = await hunter.hunter_domain(ent("domain", "example.com"), keyed(ctx))
    request = rec.requests[0]
    assert request.headers["x-api-key"] == KEY and KEY not in str(request.url)
    assert request.url.params["domain"] == "example.com" and request.url.params["limit"] == "10"

    emails = {e.value: e for e in by_type(result.entities, "email")}
    assert set(emails) == {"daniel.hart@example.com", "info@example.com"}  # only the domain's own addresses
    daniel = emails["daniel.hart@example.com"]
    assert daniel.confidence == "likely" and emails["info@example.com"].confidence == "unverified"
    assert daniel.props["position"] == "Engineer" and daniel.props["hunter_score"] == "94%"
    assert daniel.props["pages_found_on"] == "2" and daniel.props["hunter_status"] == "valid"
    assert [(t.label, t.at) for t in daniel.times] == [("First seen on the web", "2024-03-01"), ("Last seen on the web", "2026-11-01")]
    name = by_type(result.entities, "name")[0]
    assert name.value == "Daniel Hart" and name.confidence == "likely"
    org = by_type(result.entities, "org")[0]
    assert org.value == "Example Inc"
    assert edges_of(result) >= {
        ("domain:example.com", "email:daniel.hart@example.com", "email"),
        ("email:daniel.hart@example.com", "name:daniel hart", "name"),
        ("domain:example.com", "org:example inc", "company"),
    }
    note = note_for(result, "domain:example.com")
    assert note.props["email_pattern"] == "{first}.{last}@example.com"
    assert finding_map(note)["Catch-all mail domain"].severity == "info"
    assert result.note == "Hunter knows 37 addresses at example.com; showing 2 to spend one credit"


async def test_hunter_used_up_quota_is_limited():
    body = {"errors": [{"id": "too_many_requests", "code": 429, "details": "You have reached your usage limit for the month"}]}
    async with make_ctx(lambda r: json_response(body, 429)) as ctx:
        with pytest.raises(SourceLimited) as err:
            await hunter.hunter_domain(ent("domain", "example.com"), keyed(ctx))
    assert "used up" in str(err.value)


async def test_hunter_email_check():
    body = {
        "data": {
            "status": "invalid",
            "score": 12,
            "email": DANIEL,
            "disposable": False,
            "webmail": False,
            "gibberish": True,
            "accept_all": False,
            "block": False,
            "sources": [
                {"uri": "https://example.org/contact", "last_seen_on": "2026-10-01", "still_on_page": False},
                {"uri": "javascript:alert(1)"},
            ],
        }
    }
    rec = Recorder(json_response(body))
    async with make_ctx(rec) as ctx:
        result = await hunter.hunter_verify(ent("email", DANIEL), keyed(ctx))
    assert rec.requests[0].url.path == "/v2/email-verifier" and rec.requests[0].url.params["email"] == DANIEL
    note = note_for(result, f"email:{DANIEL}")
    found = finding_map(note)
    assert found["Address does not exist"].severity == "medium"
    assert found["Machine-made address"].severity == "low"
    assert note.props["deliverable"] == "the mail server says this address does not exist"
    pages = by_type(result.entities, "url")
    assert [p.value for p in pages] == ["https://example.org/contact"]
    assert pages[0].props["still_on_page"] == "no" and pages[0].confidence == "likely"
    assert (f"email:{DANIEL}", "url:https://example.org/contact", "found on") in edges_of(result)


@pytest.mark.parametrize("status, words", [(202, "still checking"), (222, "did not give Hunter a clear answer")])
async def test_hunter_email_check_in_progress(status, words):
    async with make_ctx(lambda r: httpx.Response(status, text="")) as ctx:
        result = await hunter.hunter_verify(ent("email", DANIEL), keyed(ctx))
    assert result.entities == [] and words in result.note


async def test_hunter_legal_refusal_is_skipped():
    async with make_ctx(lambda r: json_response({"errors": []}, 451)) as ctx:
        with pytest.raises(SourceSkipped):
            await hunter.hunter_verify(ent("email", DANIEL), keyed(ctx))


# ---------------------------------------------------------------- numverify
NUMBER = {
    "valid": True,
    "number": "12025550173",
    "local_format": "2025550173",
    "international_format": "+12025550173",
    "country_prefix": "+1",
    "country_code": "US",
    "country_name": "United States of America",
    "location": "Washington",
    "carrier": "Example Mobile",
    "line_type": "voip",
}


async def test_numverify_with_a_numverify_key():
    rec = Recorder(json_response(NUMBER))
    async with make_ctx(rec) as ctx:
        result = await numverify.numverify(ent("phone", "+1 202-555-0173"), keyed(ctx))
    request = rec.requests[0]
    assert str(request.url.copy_with(query=None)) == "https://apilayer.net/api/validate"
    assert request.url.params["access_key"] == KEY and request.url.params["number"] == "12025550173"
    note = note_for(result, "phone:+12025550173")
    assert note.props["carrier"] == "Example Mobile" and note.props["line_type"] == "VoIP"
    assert note.props["valid"] == "yes" and note.props["area"] == "Washington"
    assert finding_map(note)["VoIP number"].severity == "medium"
    carrier = by_type(result.entities, "org")[0]
    assert carrier.value == "Example Mobile" and carrier.confidence == "likely"


async def test_numverify_falls_back_to_the_marketplace_key():
    wrong = {"success": False, "error": {"code": 101, "type": "invalid_access_key", "info": "You have not supplied a valid API Access Key."}}
    rec = Recorder(
        routes(
            {
                "apilayer.net/api/validate": json_response(wrong),
                "api.apilayer.com/number_verification/validate": json_response({**NUMBER, "line_type": "mobile"}),
            }
        )
    )
    async with make_ctx(rec) as ctx:
        result = await numverify.numverify(ent("phone", "+12025550173"), keyed(ctx))
    market = rec.requests[1]
    assert market.headers["apikey"] == KEY and "access_key" not in market.url.params and KEY not in str(market.url)
    assert note_for(result, "phone:+12025550173").props["line_type"] == "mobile"


async def test_numverify_plan_without_https_is_explained_not_worked_around():
    body = {"success": False, "error": {"code": 105, "type": "https_access_restricted", "info": "Access Restricted"}}
    rec = Recorder(json_response(body))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceError) as err:
            await numverify.numverify(ent("phone", "+12025550173"), keyed(ctx))
    assert "never sends a key unencrypted" in str(err.value)
    assert all(r.url.scheme == "https" for r in rec.requests) and len(rec.requests) == 1


async def test_numverify_monthly_allowance_is_limited():
    body = {"success": False, "error": {"code": 104, "type": "usage_limit_reached", "info": "monthly limit"}}
    async with make_ctx(lambda r: json_response(body)) as ctx:
        with pytest.raises(SourceLimited) as err:
            await numverify.numverify(ent("phone", "+12025550173"), keyed(ctx))
    assert "used up" in str(err.value)


async def test_numverify_needs_the_country_code():
    rec = Recorder(json_response(NUMBER))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceError, match="country code"):
            await numverify.numverify(ent("phone", "2025550173"), keyed(ctx))
    assert rec.requests == []


# ---------------------------------------------------------------- SecurityTrails
async def test_securitytrails_subdomains():
    body = {"subdomains": ["www", "mail", "dev.api", "www", "not valid!"], "subdomain_count": 4, "meta": {"limit_reached": True}}
    rec = Recorder(json_response(body))
    async with make_ctx(rec) as ctx:
        result = await securitytrails.securitytrails_subdomains(ent("domain", "example.com"), keyed(ctx))
    request = rec.requests[0]
    assert request.url.path == "/v1/domain/example.com/subdomains" and request.headers["apikey"] == KEY
    assert request.url.params["include_inactive"] == "false"
    names = [d.value for d in by_type(result.entities, "domain")]
    assert names == ["dev.api.example.com", "mail.example.com", "www.example.com"]
    assert all(d.confidence == "likely" for d in by_type(result.entities, "domain"))  # passive DNS, like HackerTarget's
    assert ("domain:example.com", "domain:www.example.com", "subdomain") in edges_of(result)
    assert result.note == "SecurityTrails stopped at its limit for this plan, so there may be more"


async def test_securitytrails_history():
    body = {
        "records": [
            {"first_seen": "2018-01-01", "last_seen": "2020-06-01", "organizations": ["Example Hosting"], "type": "a",
             "values": [{"ip": "203.0.113.10", "ip_count": 1}, {"ip": "10.0.0.1"}]},
            {"first_seen": "2020-06-02", "last_seen": "2026-12-01", "organizations": ["Example Net"], "values": [{"ip": "198.51.100.30"}]},
            {"first_seen": "2016-03-01", "last_seen": "2017-12-31", "organizations": ["Example Hosting"], "values": [{"ip": "203.0.113.10"}]},
        ],
        "pages": 1,
    }
    rec = Recorder(json_response(body))
    async with make_ctx(rec) as ctx:
        result = await securitytrails.securitytrails_history(ent("domain", "www.example.com"), keyed(ctx))
    assert rec.requests[0].url.path == "/v1/history/www.example.com/dns/a"
    ips = by_type(result.entities, "ip")
    assert [i.value for i in ips] == ["198.51.100.30", "203.0.113.10"]  # most recent first; private ones dropped
    old = ips[1]
    assert old.confidence == "likely" and old.props["hosted_by"] == "Example Hosting"
    assert [(t.label, t.at) for t in old.times] == [
        ("First seen for www.example.com", "2016-03-01"),
        ("Last seen for www.example.com", "2020-06-01"),
    ]
    assert ("domain:www.example.com", "ip:203.0.113.10", "pointed to") in edges_of(result)


async def test_securitytrails_plan_refusal_is_explained():
    async with make_ctx(lambda r: json_response({"message": "forbidden"}, 403)) as ctx:
        with pytest.raises(SourceError) as err:
            await securitytrails.securitytrails_history(ent("domain", "example.com"), keyed(ctx))
    assert "plan may not include this lookup" in str(err.value)


# ---------------------------------------------------------------- WhoisXML API
WHOIS = {
    "WhoisRecord": {
        "domainName": "example.com",
        "registrarName": "Example Registrar, Inc.",
        "registrarIANAID": "9999",
        "createdDate": "2015-03-02T10:20:30Z",
        "updatedDate": "2026-02-01T00:00:00Z",
        "expiresDate": "2027-03-02T10:20:30Z",
        "registrant": {
            "name": "Daniel Hart",
            "organization": "Hart Labs",
            "street1": "1 Example Street",
            "city": "Lisbon",
            "country": "PORTUGAL",
            "countryCode": "PT",
            "email": "Daniel@Example.com",
            "telephone": "+44.2079460123",
        },
        "administrativeContact": {"name": "REDACTED FOR PRIVACY", "email": "abc123@withheldforprivacy.com"},
        "technicalContact": {"organization": "Example Hosting", "email": "hostmaster@example.org", "telephone": "+1.2025550173"},
        "nameServers": {"hostNames": ["NS1.EXAMPLE.ORG", "ns2.example.org"]},
        "status": "clientTransferProhibited",
        "estimatedDomainAge": 4300,
    }
}


async def test_whoisxml_current_record():
    rec = Recorder(json_response(WHOIS))
    async with make_ctx(rec) as ctx:
        result = await whoisxml.whoisxml(ent("domain", "example.com"), keyed(ctx))
    request = rec.requests[0]
    assert str(request.url.copy_with(query=None)) == "https://www.whoisxmlapi.com/whoisserver/WhoisService"
    assert request.url.params["apiKey"] == KEY and request.url.params["outputFormat"] == "JSON"

    note = note_for(result, "domain:example.com")
    assert [(t.label, t.at) for t in note.times] == [
        ("Domain registered", "2015-03-02T10:20:30Z"),
        ("Domain expires", "2027-03-02T10:20:30Z"),
        ("Registration updated", "2026-02-01T00:00:00Z"),
    ]
    assert note.props["whois_name_servers"] == "ns1.example.org, ns2.example.org"
    assert note.props["domain_age"] == "4,300 days" and note.findings == []
    orgs = {o.value: o for o in by_type(result.entities, "org")}
    assert orgs["Example Registrar, Inc."].props["iana_id"] == "9999"
    owner = orgs["Hart Labs"]
    assert owner.confidence == "confirmed" and owner.props["country"] == "PORTUGAL" and owner.props["place"] == "Lisbon"
    assert "street" not in json.dumps(owner.to_dict()).lower()
    emails = {e.value for e in by_type(result.entities, "email")}
    assert emails == {"daniel@example.com", "hostmaster@example.org"}  # the privacy service's address is left out
    phones = {p.value for p in by_type(result.entities, "phone")}
    assert phones == {"+442079460123", "+12025550173"}
    assert edges_of(result) >= {
        ("domain:example.com", "org:hart labs", "registrant"),
        ("domain:example.com", "email:daniel@example.com", "registrant email"),
        ("domain:example.com", "email:hostmaster@example.org", "technical email"),
        ("domain:example.com", "phone:+442079460123", "registrant phone"),
    }


async def test_whoisxml_hidden_registrant_is_not_a_person():
    hidden = {
        "WhoisRecord": {
            "registryData": {"createdDate": "2026-12-10T00:00:00Z", "registrarName": "Example Registrar, Inc."},
            "registrant": {
                "name": "REDACTED FOR PRIVACY",
                "organization": "Privacy service provided by Withheld for Privacy ehf",
                "email": "x1@withheldforprivacy.com",
            },
        }
    }
    async with make_ctx(lambda r: json_response(hidden)) as ctx:
        result = await whoisxml.whoisxml(ent("domain", "example.com"), keyed(ctx))
    assert by_type(result.entities, "person") == [] and by_type(result.entities, "email") == []
    assert [o.value for o in by_type(result.entities, "org")] == ["Example Registrar, Inc."]
    found = finding_map(note_for(result, "domain:example.com"))
    assert found["Registrant hidden"].severity == "info"
    assert found["Newly registered domain"].value == "example.com was registered less than 30 days ago"


async def test_whoisxml_error_answers():
    body = {"ErrorMessage": {"errorCode": "WHOIS_01", "msg": "Domain name is invalid"}}
    async with make_ctx(lambda r: json_response(body)) as ctx:
        with pytest.raises(SourceError, match="could not look this up"):
            await whoisxml.whoisxml(ent("domain", "example.com"), keyed(ctx))
    async with make_ctx(lambda r: json_response({"messages": "Access restricted. Check credits balance or enter correct API key."}, 403)) as ctx:
        with pytest.raises(SourceError, match="out of credits"):
            await whoisxml.whoisxml(ent("domain", "example.com"), keyed(ctx))


async def test_whoisxml_history():
    body = {
        "recordsCount": 3,
        "records": [
            {"domainName": "example.com", "registrarName": "Old Registrar LLC",
             "registrantContact": {"name": "Daniel Hart", "email": "daniel.old@example.org", "telephone": "+1.2025550173"},
             "audit": {"createdDate": "2016-01-01 00:00:00 UTC"}},
            {"domainName": "example.com", "registrarName": "Old Registrar LLC",
             "registrantContact": {"name": "Daniel Hart"}, "audit": {"createdDate": "2018-05-05 00:00:00 UTC"}},
            {"domainName": "example.com", "registrarName": "Example Registrar, Inc.",
             "registrantContact": {"name": "REDACTED FOR PRIVACY", "email": "q@contactprivacy.com"},
             "audit": {"createdDate": "2021-01-01 00:00:00 UTC"}},
        ],
    }
    rec = Recorder(json_response(body))
    async with make_ctx(rec) as ctx:
        result = await whoisxml.whoisxml_history(ent("domain", "example.com"), keyed(ctx))
    request = rec.requests[0]
    assert request.url.host == "whois-history.whoisxmlapi.com" and request.url.params["mode"] == "purchase"
    person = by_type(result.entities, "person")[0]
    assert person.value == "Daniel Hart" and person.confidence == "likely"
    assert [(t.label, t.at) for t in person.times] == [
        ("First in WHOIS for example.com", "2016-01-01T00:00:00Z"),
        ("Last in WHOIS for example.com", "2018-05-05T00:00:00Z"),
    ]
    assert [o.value for o in by_type(result.entities, "org")] == ["Example Registrar, Inc.", "Old Registrar LLC"]
    assert [e.value for e in by_type(result.entities, "email")] == ["daniel.old@example.org"]
    assert [p.value for p in by_type(result.entities, "phone")] == ["+12025550173"]
    assert edges_of(result) >= {
        ("domain:example.com", "person:daniel hart", "past registrant"),
        ("domain:example.com", "org:old registrar llc", "past registrar"),
        ("domain:example.com", "email:daniel.old@example.org", "past registrant email"),
    }
    note = note_for(result, "domain:example.com")
    assert note.props["whois_records"] == "3"
    assert [(t.label, t.at) for t in note.times] == [("Earliest WHOIS record", "2016-01-01T00:00:00Z")]


async def test_whoisxml_history_with_nothing_on_record_adds_nothing():
    async with make_ctx(lambda r: json_response({"recordsCount": 0, "records": []})) as ctx:
        result = await whoisxml.whoisxml_history(ent("domain", "example.com"), keyed(ctx))
    assert result.entities == []


async def test_whoisxml_without_any_data_says_so():
    body = {"WhoisRecord": {"domainName": "example.com", "dataError": "MISSING_WHOIS_DATA", "registrant": {}}}
    async with make_ctx(lambda r: json_response(body)) as ctx:
        result = await whoisxml.whoisxml(ent("domain", "example.com"), keyed(ctx))
    assert result.entities == [] and result.note == "WhoisXML API has no WHOIS data for this domain"


def test_whoisxml_dates_in_the_future_are_a_broken_record():
    now = 1797552000.0  # 2026-12-18
    record = {
        "createdDate": "9999-12-31T00:00:00Z",
        "updatedDate": "2031-01-01T00:00:00Z",
        "expiresDate": "9999-12-31T00:00:00Z",
        "registrarName": "Example Registrar, Inc.",
        "estimatedDomainAge": 10**30,
    }
    result = whoisxml.whois_result(ent("domain", "example.com"), "example.com", record, now=now)
    note = note_for(result, "domain:example.com")
    assert note.times == [] and note.props.get("domain_age") is None
    assert [f.label for f in note.findings] == ["Registrant hidden"]  # no "Newly registered domain", no expiry
    # a registration made today, a day "early" by a clock a little ahead, is still new
    fresh = {**record, "createdDate": "2026-12-18T20:00:00Z", "expiresDate": "2027-12-18T00:00:00Z"}
    found = finding_map(note_for(whoisxml.whois_result(ent("domain", "example.com"), "example.com", fresh, now=now), "domain:example.com"))
    assert "Newly registered domain" in found
    history = {"recordsCount": 10**40, "records": [{"registrarName": "Old Registrar LLC", "audit": {"createdDate": "9999-01-01 00:00:00 UTC"}}]}
    past = whoisxml.history_result(ent("domain", "example.com"), "example.com", history, now=now)
    registrar = by_type(past.entities, "org")[0]
    assert registrar.times == [] and note_for(past, "domain:example.com").times == []
    assert note_for(past, "domain:example.com").props["whois_records"] == "1" and past.note is None
