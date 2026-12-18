"""Keyed sources for IP addresses (Shodan, Censys, AbuseIPDB) and VirusTotal for addresses,
domains and file hashes: what each makes of its service's answer. Fictional data only."""
import base64
import dataclasses
import hashlib
import json

import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_keyed import KEY, Recorder, fast_gates  # noqa: F401  (fast_gates is autouse)

from engine.registry import SourceError, SourceLimited, SourceSkipped
from engine.transforms.keyed import abuseipdb, censys, shodan, virustotal


def keyed(ctx, key=KEY):
    return dataclasses.replace(ctx, key=key)


def edges_of(result):
    return {(e.source, e.target, e.label) for e in result.edges}


def finding_map(entity):
    return {f.label: f for f in entity.findings}


def note_for(result, entity_id):
    """The annotation a source made on the entity it was given."""
    return next(e for e in result.entities if e.id == entity_id)


# ---------------------------------------------------------------- Shodan
SHODAN_HOST = {
    "ip_str": "203.0.113.7",
    "org": "Example Hosting",
    "isp": "Example Net",
    "asn": "AS64500",
    "hostnames": ["mail.example.com", "not a host!"],
    "domains": ["example.com"],
    "country_code": "NL",
    "country_name": "Netherlands",
    "city": "Amsterdam",
    "latitude": 52.37,
    "longitude": 4.89,
    "last_update": "2026-11-30T08:15:00.123456",
    "ports": [22, 443],
    "tags": ["vpn", "cloud"],
    "vulns": ["CVE-2099-0003"],
    "data": [
        {
            "port": 22,
            "transport": "tcp",
            "product": "OpenSSH",
            "version": "9.6",
            "data": "SSH-2.0-OpenSSH_9.6\r\nKey type: ssh-ed25519\r\n",
            "timestamp": "2026-11-30T08:15:00.123456",
            "_shodan": {"module": "ssh"},
            "cpe23": ["cpe:2.3:a:openbsd:openssh:9.6"],
        },
        {
            "port": 443,
            "transport": "tcp",
            "product": "nginx",
            "version": "1.25.0",
            "data": "HTTP/1.1 200 OK\r\nServer: nginx\r\n",
            "timestamp": "2026-11-29T10:00:00",
            "_shodan": {"module": "https"},
            "http": {"title": "Example", "server": "nginx"},
            "ssl": {
                "cert": {
                    "serial": 0x4AB0C,
                    "subject": {"CN": "example.com"},
                    "issuer": {"O": "Example CA", "CN": "Example CA R1"},
                    "issued": "20260101000000Z",
                    "expires": "20260401000000Z",
                    "fingerprint": {"sha256": "AB" * 32},
                }
            },
            "vulns": {"CVE-2099-0001": {"cvss": 9.8, "verified": False}, "CVE-2099-0002": {"cvss": 5.3, "verified": True}},
        },
    ],
}


async def test_shodan_reads_the_full_host_record():
    rec = Recorder(json_response(SHODAN_HOST))
    async with make_ctx(rec) as ctx:
        result = await shodan.shodan_host(ent("ip", "203.0.113.7"), keyed(ctx))
    ip_id = "ip:203.0.113.7"
    services = {e.value: e for e in by_type(result.entities, "service")}
    assert set(services) == {"203.0.113.7:22/tcp", "203.0.113.7:443/tcp"}
    ssh, web = services["203.0.113.7:22/tcp"], services["203.0.113.7:443/tcp"]
    assert ssh.label == "22/tcp OpenSSH 9.6" and ssh.confidence == "confirmed" and ssh.method == "Shodan scan"
    assert ssh.props["banner"] == "SSH-2.0-OpenSSH_9.6 | Key type: ssh-ed25519"
    assert ssh.props["protocol"] == "ssh" and ssh.props["software"] == "cpe:2.3:a:openbsd:openssh:9.6"
    assert web.props["http_title"] == "Example" and web.props["tls_subject"] == "example.com"
    assert [(f.label, f.value, f.severity) for f in web.findings] == [
        ("Possible vulnerability (version based)", "CVE-2099-0001 (CVSS 9.8)", "critical"),
        ("Vulnerability (verified)", "CVE-2099-0002 (CVSS 5.3)", "medium"),
    ]
    assert [(t.label, t.at) for t in web.times] == [("Seen by Shodan", "2026-11-29T10:00:00Z")]

    cert = by_type(result.entities, "certificate")[0]
    assert cert.value == "4ab0c" and cert.label == "example.com (issued 2026-01-01)"
    assert cert.props["issuer"] == "Example CA" and cert.props["fingerprint"] == "ab" * 32
    assert cert.props["valid_until"] == "2026-04-01" and cert.confidence == "confirmed"

    asn = by_type(result.entities, "asn")[0]
    assert asn.value == "AS64500" and asn.label == "AS64500 (Example Net)"
    hosts = by_type(result.entities, "domain")
    assert [h.value for h in hosts] == ["mail.example.com"] and hosts[0].confidence == "likely"

    assert edges_of(result) >= {
        (ip_id, "service:203.0.113.7:22/tcp", "open port"),
        (ip_id, "service:203.0.113.7:443/tcp", "open port"),
        ("service:203.0.113.7:443/tcp", "certificate:4ab0c", "certificate"),
        (ip_id, "asn:as64500", "announced by"),
        (ip_id, "domain:mail.example.com", "hostname"),
    }
    note = note_for(result, ip_id)
    found = finding_map(note)
    assert found["Open ports"].value == "22, 443"
    assert found["Known vulnerabilities"].value == "3 CVEs listed for this address, highest CVSS 9.8"
    assert found["Known vulnerabilities"].severity == "critical"
    assert found["VPN endpoint"].severity == "medium"
    assert note.props["shodan_tags"] == "cloud" and note.props["isp"] == "Example Net"
    assert note.geo is not None and note.geo.label == "Amsterdam, Netherlands" and note.geo.precision == "city"
    assert note.url == "https://www.shodan.io/host/203.0.113.7"
    assert rec.requests[0].url.params["key"] == KEY


async def test_shodan_membership_refusal_is_explained():
    async with make_ctx(lambda r: httpx.Response(403, text="Access denied")) as ctx:
        with pytest.raises(SourceError) as err:
            await shodan.shodan_host(ent("ip", "203.0.113.7"), keyed(ctx))
    assert "membership" in str(err.value)


@pytest.mark.parametrize("module, fn", [(shodan, "shodan_host"), (censys, "censys_host"), (abuseipdb, "abuseipdb"), (virustotal, "virustotal")])
async def test_private_addresses_are_never_sent(module, fn):
    rec = Recorder(json_response({}))
    async with make_ctx(rec) as ctx:
        with pytest.raises(SourceSkipped):
            await getattr(module, fn)(ent("ip", "10.0.0.1"), keyed(ctx))
    assert rec.requests == []


# ---------------------------------------------------------------- Censys
CENSYS_PLATFORM = {
    "result": {
        "resource": {
            "ip": "198.51.100.20",
            "location": {"city": "Lisbon", "country": "Portugal", "country_code": "PT", "coordinates": {"latitude": 38.72, "longitude": -9.14}},
            "autonomous_system": {"asn": 64501, "name": "EXAMPLE-NET", "description": "Example Net", "bgp_prefix": "198.51.100.0/24", "country_code": "PT"},
            "dns": {"names": ["www.example.org"], "reverse_dns": {"names": ["host20.example.org"]}},
            "operating_system": {"vendor": "Debian", "product": "Linux"},
            "labels": [{"value": "remote-access"}],
            "services": [
                {
                    "port": 443,
                    "protocol": "HTTP",
                    "transport_protocol": "tcp",
                    "software": [{"vendor": "nginx", "product": "nginx", "version": "1.25.0"}],
                    "cert": {
                        "fingerprint_sha256": "cd" * 32,
                        "names": ["www.example.org", "example.org"],
                        "parsed": {
                            "serial_number": "305420",
                            "subject": {"common_name": ["www.example.org"]},
                            "issuer": {"organization": ["Example CA"]},
                            "validity_period": {"not_before": "2026-02-01T00:00:00Z", "not_after": "2026-05-02T00:00:00Z"},
                        },
                    },
                    "vulns": [{"id": "CVE-2099-0004", "cvss": 7.5}],
                    "scan_time": "2026-12-01T00:00:00Z",
                    "banner": "HTTP/1.1 200 OK\nServer: nginx",
                },
                {"port": 22, "protocol": "SSH", "transport_protocol": "TCP"},
            ],
        }
    }
}


async def test_censys_platform_token_and_host_record():
    rec = Recorder(json_response(CENSYS_PLATFORM))
    async with make_ctx(rec) as ctx:
        result = await censys.censys_host(ent("ip", "198.51.100.20"), keyed(ctx))
    request = rec.requests[0]
    assert str(request.url) == "https://api.platform.censys.io/v3/global/asset/host/198.51.100.20"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert "application/vnd.censys.api.v3.host.v1+json" in request.headers["accept"]

    services = {e.value: e for e in by_type(result.entities, "service")}
    assert set(services) == {"198.51.100.20:443/tcp", "198.51.100.20:22/tcp"}
    web = services["198.51.100.20:443/tcp"]
    assert web.label == "443/tcp nginx 1.25.0" and web.props["protocol"] == "http"
    assert web.props["banner"] == "HTTP/1.1 200 OK | Server: nginx"
    assert [(f.value, f.severity) for f in web.findings] == [("CVE-2099-0004 (CVSS 7.5)", "high")]
    assert services["198.51.100.20:22/tcp"].props["protocol"] == "ssh"

    cert = by_type(result.entities, "certificate")[0]
    assert cert.value == "4a90c"  # Censys writes serials in decimal
    assert cert.label == "www.example.org (issued 2026-02-01)" and cert.props["names"] == "www.example.org, example.org"
    asn = by_type(result.entities, "asn")[0]
    assert asn.value == "AS64501" and asn.props["holder"] == "Example Net"
    assert [d.value for d in by_type(result.entities, "domain")] == ["host20.example.org", "www.example.org"]
    note = note_for(result, "ip:198.51.100.20")
    assert note.props["os"] == "Debian Linux" and note.props["censys_labels"] == "remote-access"
    assert note.url == "https://platform.censys.io/hosts/198.51.100.20"
    assert finding_map(note)["Known vulnerabilities"].severity == "high"


LEGACY_CENSYS = "0d6e3b2a-8f41-4c55-9e2d-7a1b3c4d5e6f:Ex4mpleSecretValue0123456789abcd"


def test_censys_only_a_legacy_uuid_and_secret_goes_to_the_legacy_api():
    assert censys.auth(LEGACY_CENSYS)[0] == censys.LEGACY
    assert censys.auth(f"  {LEGACY_CENSYS}\n")[0] == censys.LEGACY
    # Platform tokens and anything else with a colon in it stay on the Platform API, as a Bearer token
    for token in ("censys-id-01:censys-secret-01", "censys_pat:abc:def", "0d6e3b2a-8f41-4c55-9e2d-7a1b3c4d5e6f:short"):
        url, headers, _, _ = censys.auth(token)
        assert url == censys.PLATFORM and headers == {"Authorization": f"Bearer {token}"}


async def test_censys_legacy_id_and_secret():
    legacy = {
        "code": 200,
        "status": "OK",
        "result": {
            "ip": "198.51.100.21",
            "services": [
                {"port": 80, "service_name": "HTTP", "transport_protocol": "TCP", "certificate": "EF" * 32,
                 "software": [{"product": "httpd", "vendor": "Apache", "version": "2.4.58"}]},
            ],
            "autonomous_system": {"asn": 64502, "description": "Example Transit"},
            "last_updated_at": "2026-12-01T00:00:00.000Z",
        },
    }
    rec = Recorder(json_response(legacy))
    async with make_ctx(rec) as ctx:
        result = await censys.censys_host(ent("ip", "198.51.100.21"), keyed(ctx, LEGACY_CENSYS))
    request = rec.requests[0]
    assert str(request.url) == "https://search.censys.io/api/v2/hosts/198.51.100.21"
    assert request.headers["authorization"] == "Basic " + base64.b64encode(LEGACY_CENSYS.encode()).decode()
    service = by_type(result.entities, "service")[0]
    assert service.value == "198.51.100.21:80/tcp" and service.props["certificate_sha256"] == "ef" * 32
    assert by_type(result.entities, "certificate") == []
    note = note_for(result, "ip:198.51.100.21")
    assert note.url == "https://search.censys.io/hosts/198.51.100.21"
    assert [(t.label, t.at) for t in note.times] == [("Last scanned by Censys", "2026-12-01T00:00:00Z")]


async def test_censys_out_of_credits_is_limited():
    async with make_ctx(lambda r: httpx.Response(402, json={})) as ctx:
        with pytest.raises(SourceLimited) as err:
            await censys.censys_host(ent("ip", "198.51.100.20"), keyed(ctx))
    assert "no lookups left this month" in str(err.value)


async def test_shodan_and_censys_report_one_node_per_open_port():
    handler = routes(
        {
            "api.shodan.io/shodan/host/203.0.113.7": json_response(SHODAN_HOST),
            "api.platform.censys.io/v3/global/asset/host/203.0.113.7": json_response(
                {"result": {"resource": {"services": [{"port": 443, "transport_protocol": "TCP", "protocol": "HTTP"}]}}}
            ),
        }
    )
    async with make_ctx(handler) as ctx:
        a = await shodan.shodan_host(ent("ip", "203.0.113.7"), keyed(ctx))
        b = await censys.censys_host(ent("ip", "203.0.113.7"), keyed(ctx))
    shodan_ids = {e.id for e in by_type(a.entities, "service")}
    censys_ids = {e.id for e in by_type(b.entities, "service")}
    assert censys_ids == {"service:203.0.113.7:443/tcp"} and censys_ids <= shodan_ids


# ---------------------------------------------------------------- AbuseIPDB
def abuse_answer(reports=None):
    return {
        "data": {
            "ipAddress": "203.0.113.9",
            "isPublic": True,
            "abuseConfidenceScore": 87,
            "countryCode": "NL",
            "countryName": "Netherlands",
            "usageType": "Data Center/Web Hosting/Transit",
            "isp": "Example Net",
            "domain": "example.org",
            "hostnames": ["scanner.example.org"],
            "isTor": False,
            "isWhitelisted": False,
            "totalReports": 42,
            "numDistinctUsers": 17,
            "lastReportedAt": "2026-12-10T12:00:00+00:00",
            "reports": reports
            if reports is not None
            else [
                {"reportedAt": "2026-12-10T12:00:00+00:00", "comment": "PRIVATE COMMENT about daniel-hart", "categories": [14, 18]},
                {"reportedAt": "2026-12-09T12:00:00+00:00", "comment": "another comment", "categories": [18, 22, 99]},
            ],
        }
    }


async def test_abuseipdb_reports_scores_and_kinds_but_never_comments():
    rec = Recorder(json_response(abuse_answer()))
    async with make_ctx(rec) as ctx:
        result = await abuseipdb.abuseipdb(ent("ip", "203.0.113.9"), keyed(ctx))
    request = rec.requests[0]
    assert request.headers["key"] == KEY and KEY not in str(request.url)
    assert request.url.params["verbose"] == "true" and request.url.params["maxAgeInDays"] == "90"
    note = note_for(result, "ip:203.0.113.9")
    found = finding_map(note)
    assert found["Abuse reports"].value == (
        "87% abuse confidence from 42 reports by 17 people in the last 90 days, most recently on 2026-12-10"
    )
    assert found["Abuse reports"].severity == "high"
    assert found["Reported for"].value == "Brute force (2), Port scan (1), SSH (1)"
    assert note.props["usage_type"] == "Data Center/Web Hosting/Transit" and note.props["abuse_score"] == "87%"
    assert note.url == "https://www.abuseipdb.com/check/203.0.113.9"
    assert [(t.label, t.at) for t in note.times] == [("Last reported for abuse", "2026-12-10T12:00:00Z")]
    assert [d.value for d in by_type(result.entities, "domain")] == ["scanner.example.org"]
    text = json.dumps([e.to_dict() for e in result.entities])
    assert "comment" not in text.lower() and "daniel-hart" not in text


async def test_abuseipdb_clean_address_says_so():
    clean = abuse_answer([])
    clean["data"].update(abuseConfidenceScore=0, totalReports=0, numDistinctUsers=0, lastReportedAt=None, hostnames=[])
    async with make_ctx(lambda r: json_response(clean)) as ctx:
        result = await abuseipdb.abuseipdb(ent("ip", "203.0.113.9"), keyed(ctx))
    note = note_for(result, "ip:203.0.113.9")
    assert note.findings == [] and note.props["abuse_score"] == "0% (no reports)"


async def test_abuseipdb_asks_again_without_reports_when_they_do_not_fit():
    many = abuse_answer([{"comment": "x" * 500, "categories": [14]} for _ in range(5000)])
    rec = Recorder(lambda r: json_response(many if "verbose" in r.url.params else abuse_answer([])))
    async with make_ctx(rec) as ctx:
        result = await abuseipdb.abuseipdb(ent("ip", "203.0.113.9"), keyed(ctx))
    assert len(rec.requests) == 2 and "verbose" not in rec.requests[1].url.params
    assert finding_map(note_for(result, "ip:203.0.113.9"))["Abuse reports"].severity == "high"


# ---------------------------------------------------------------- VirusTotal
FILE_BYTES = b"daniel-hart sample file"
MD5 = hashlib.md5(FILE_BYTES).hexdigest()
SHA1 = hashlib.sha1(FILE_BYTES).hexdigest()
SHA256 = hashlib.sha256(FILE_BYTES).hexdigest()

VT_CERT = {
    "serial_number": "0a1b2c",
    "thumbprint_sha256": "12" * 32,
    "subject": {"CN": "example.com"},
    "issuer": {"O": "Example CA", "CN": "Example CA R1"},
    "validity": {"not_before": "2026-03-01 00:00:00", "not_after": "2026-05-30 00:00:00"},
    "extensions": {"subject_alternative_name": ["example.com", "www.example.com"]},
}


def vt(attrs):
    return json_response({"data": {"id": "x", "type": "x", "attributes": attrs}})


async def test_virustotal_domain_report():
    attrs = {
        "last_analysis_stats": {"harmless": 60, "malicious": 3, "suspicious": 1, "undetected": 26, "timeout": 0},
        "last_analysis_results": {
            "EngineA": {"category": "malicious", "engine_name": "EngineA", "result": "phishing"},
            "EngineB": {"category": "malicious", "engine_name": "EngineB", "result": "malware"},
            "EngineC": {"category": "harmless", "engine_name": "EngineC", "result": "clean"},
        },
        "reputation": -12,
        "categories": {"Vendor1": "phishing", "Vendor2": "Phishing", "Vendor3": "newly registered"},
        "tags": ["dga"],
        "creation_date": 1425291630,
        "last_analysis_date": 1765000000,
        "registrar": "Example Registrar, Inc.",
        "popularity_ranks": {"Tranco": {"rank": 52000}, "Majestic": {"rank": 98000}},
        "last_dns_records": [
            {"type": "A", "value": "203.0.113.10"},
            {"type": "A", "value": "10.1.2.3"},
            {"type": "MX", "value": "mail.example.com"},
        ],
        "last_https_certificate": VT_CERT,
    }
    rec = Recorder(vt(attrs))
    async with make_ctx(rec) as ctx:
        result = await virustotal.virustotal(ent("domain", "example.com"), keyed(ctx))
    assert str(rec.requests[0].url) == "https://www.virustotal.com/api/v3/domains/example.com"
    assert rec.requests[0].headers["x-apikey"] == KEY
    note = note_for(result, "domain:example.com")
    found = finding_map(note)
    assert found["Flagged by antivirus engines"].value == (
        "3 of 90 engines flag this domain as malicious, 1 as suspicious (EngineA, EngineB)"
    )
    assert found["Flagged by antivirus engines"].severity == "medium"
    assert found["Poor reputation"].severity == "medium"
    assert note.props["vt_categories"] == "phishing, newly registered"
    assert note.props["popularity"] == "52,000 on Tranco" and note.props["vt_detections"] == "3 of 90 engines"
    assert ("Domain registered", "2015-03-02T10:20:30Z") in [(t.label, t.at) for t in note.times]
    assert note.url == "https://www.virustotal.com/gui/domain/example.com"
    assert [i.value for i in by_type(result.entities, "ip")] == ["203.0.113.10"]
    cert = by_type(result.entities, "certificate")[0]
    assert cert.value == "a1b2c" and cert.props["names"] == "example.com, www.example.com"
    assert ("domain:example.com", "certificate:a1b2c", "certificate") in edges_of(result)


async def test_virustotal_address_report():
    attrs = {"asn": 64503, "as_owner": "Example Net", "country": "NL", "network": "203.0.113.0/24",
             "last_analysis_stats": {"harmless": 80, "malicious": 0, "undetected": 10}}
    async with make_ctx(lambda r: vt(attrs)) as ctx:
        result = await virustotal.virustotal(ent("ip", "203.0.113.11"), keyed(ctx))
    note = note_for(result, "ip:203.0.113.11")
    assert note.findings == [] and note.props["vt_detections"] == "0 of 90 engines"
    assert note.props["network"] == "203.0.113.0/24"
    assert by_type(result.entities, "asn")[0].label == "AS64503 (Example Net)"


async def test_virustotal_file_report_links_the_other_digests_once():
    attrs = {
        "md5": MD5,
        "sha1": SHA1,
        "sha256": SHA256,
        "meaningful_name": "invoice.pdf.exe",
        "names": ["invoice.pdf.exe", "scan.exe"],
        "size": 123456,
        "type_description": "Win32 EXE",
        "first_submission_date": 1700000000,
        "times_submitted": 4,
        "last_analysis_stats": {"malicious": 40, "undetected": 30},
        "popular_threat_classification": {"suggested_threat_label": "trojan.examplebot"},
    }
    rec = Recorder(vt(attrs))
    async with make_ctx(rec) as ctx:
        result = await virustotal.virustotal(ent("hash", MD5), keyed(ctx))
        # later in the same search, the SHA-256 it linked is not looked up again
        again = await virustotal.virustotal(ent("hash", SHA256), keyed(ctx))
    assert len(rec.requests) == 1 and rec.requests[0].url.path == f"/api/v3/files/{MD5}"
    note = note_for(result, f"hash:{MD5}")
    found = finding_map(note)
    assert found["Flagged by antivirus engines"].severity == "high"
    assert found["Malware family"].value == "trojan.examplebot" and found["Malware family"].severity == "high"
    assert note.props["name"] == "invoice.pdf.exe" and note.props["other_names"] == "scan.exe"
    assert note.props["size"] == "123,456 bytes" and note.props["of"] == "file"
    assert note.url == f"https://www.virustotal.com/gui/file/{SHA256}"
    others = {h.value: h for h in by_type(result.entities, "hash") if h.value != MD5}
    assert set(others) == {SHA1, SHA256}
    assert others[SHA256].props["algorithm"] == "sha256" and others[SHA256].confidence == "confirmed"
    assert (f"hash:{MD5}", f"hash:{SHA256}", "same file") in edges_of(result)
    assert again.entities == [] and again.note == "Same file as a hash already looked up in this search"


async def test_virustotal_unknown_file_says_so():
    body = {"error": {"code": "NotFoundError", "message": "File not found"}}
    async with make_ctx(lambda r: json_response(body, 404)) as ctx:
        result = await virustotal.virustotal(ent("hash", SHA256), keyed(ctx))
    assert result.entities == [] and result.note == "VirusTotal has never seen this file"


async def test_virustotal_quota_is_limited_with_the_free_allowance_in_words():
    body = {"error": {"code": "QuotaExceededError", "message": "Quota exceeded"}}
    async with make_ctx(lambda r: json_response(body, 429)) as ctx:
        with pytest.raises(SourceLimited) as err:
            await virustotal.virustotal(ent("domain", "example.com"), keyed(ctx))
    assert "4 a minute and 500 a day" in str(err.value)


async def test_virustotal_link_report_is_a_lookup_never_a_submission():
    link = "https://example.com/login?next=/account"
    link_id = base64.urlsafe_b64encode(link.encode()).decode().rstrip("=")
    attrs = {
        "url": link,
        "last_final_url": "https://example.org/landing",
        "title": "Sign in",
        "last_http_response_code": 200,
        "last_analysis_stats": {"malicious": 6, "suspicious": 0, "harmless": 50, "undetected": 30},
        "threat_names": ["phishing.example"],
        "first_submission_date": 1760000000,
    }
    rec = Recorder(vt(attrs))
    async with make_ctx(rec) as ctx:
        result = await virustotal.virustotal(ent("url", link), keyed(ctx))
    request = rec.requests[0]
    assert request.method == "GET" and request.url.path == f"/api/v3/urls/{link_id}"
    note = result.entities[0]
    assert note.id == f"url:{link}"
    found = finding_map(note)
    assert found["Flagged by antivirus engines"].value.startswith("6 of 86 engines flag this link as malicious")
    assert found["Flagged by antivirus engines"].severity == "high"
    assert note.props["final_url"] == "https://example.org/landing" and note.props["vt_threats"] == "phishing.example"
    assert note.url == f"https://www.virustotal.com/gui/url/{link_id}"


async def test_virustotal_unknown_link_is_not_submitted():
    rec = Recorder(json_response({"error": {"code": "NotFoundError"}}, 404))
    async with make_ctx(rec) as ctx:
        result = await virustotal.virustotal(ent("url", "https://example.com/new"), keyed(ctx))
    assert [r.method for r in rec.requests] == ["GET"]
    assert "does not submit links" in result.note


async def test_large_host_records_are_read_whole():
    big = dict(SHODAN_HOST)
    big["data"] = [dict(row, http={"html": "x" * 200_000}) for row in SHODAN_HOST["data"]] * 3  # about 1.2 MB
    async with make_ctx(lambda r: json_response(big)) as ctx:
        result = await shodan.shodan_host(ent("ip", "203.0.113.7"), keyed(ctx))
    assert len(by_type(result.entities, "service")) == 2
