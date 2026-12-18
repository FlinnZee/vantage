"""Public keys: SSH and PGP parsing, and the GitHub, GitLab and Keybase key sources. Offline; every key
here was made for these tests (Ada Quill and example.* are fictional)."""
import base64
import hashlib

import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes

from engine.registry import REGISTRY, SourceLimited
from engine.transforms import people_keys as pk

ED25519 = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB4tkjiQStpN+UmkaiqJpaq/gc0k0NG+MLL9JKSlbNn0"
ED25519_FP = "SHA256:E4VlMZYtK1GqeOOKS1vdSlmz0WKW3CvfP5jeY5WMiIE"
RSA2048 = (
    "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQCUWj0YYoQnu9rI4WhclGKUY74oJltjiqGReps2KeBbeDeX4oVUbj5OXiK7FK1eUoVgriH/0LL+p20J"
    "qrD9ySWb45spTvZJgv5wIGzzaGg3nCJnrT8tMLVzCnc2ooLwrVrJxPCHHJNlzHj3+liSqmRqPYWnvdMgoQtVmKRB2+27kJKkP+ArcP7xxarf1e9jcZSrL"
    "xvyxELQFYtNjNJ50UQkLtVEk6zPFfJhAop6M8GVWR0HeDxFJpiRoJ40JfFWKkLyK951wn9Ykr3tQmiJm6xveJmApkIOSomK5Njgal21UoqwTYOpUgVBX7"
    "pcSuaENhg5MO3izBdvHGEdWqB5lCS5"
)
RSA2048_FP = "SHA256:+koMdZ/yzdH5QrkET2HOf44lCtDOCgjkiG8sKELNJAM"

# Two keys made with GnuPG for these tests: an ed25519 key with two user IDs that expires on
# 2030-01-01, and an RSA 2048 key that has been revoked.
ARMOR = """-----BEGIN PGP PUBLIC KEY BLOCK-----

mDMEaySnGhYJKwYBBAHaRw8BAQdA8TxgFIUm5ZGDpL4Qk2VxgiAuFfhSh4A1A7XT
wgBteEu0G0FkYSBRdWlsbCA8YWRhQGV4YW1wbGUuY29tPoiZBBMWCgBBFiEEjNre
OhQXzlAfMSVltYTsXs5qpFYFAmskpxoCGwMFCQW32iYFCwkIBwICIgIGFQoJCAsC
BBYCAwECHgcCF4AACgkQtYTsXs5qpFZoAAD/ShfiyaZqpbUD9JgBpaaDael7aJ8B
7QXNsFggYdFWUn8A/05raWq/Nig/1FULTCoYw0BZavsN1wuggiczYUwFOgQPtB1B
ZGEgUSA8YWRhLXF1aWxsQGV4YW1wbGUubmV0PoiZBBMWCgBBFiEEjNreOhQXzlAf
MSVltYTsXs5qpFYFAmskpxoCGwMFCQW32iYFCwkIBwICIgIGFQoJCAsCBBYCAwEC
HgcCF4AACgkQtYTsXs5qpFY1RAEAq0ahEBftpGW0UcoGM6jjJVDKlkPAqQOAtmf/
YB8hAj0BAJFtaG9kyqvqFAQ1Qmh1uEIZx9Nm6HnIk3q0mE/JlGIMmQENBGskpxoB
CAC44zPKIKBOUCNXNXjmLw0il/LsVU/d/n1ZduDqT5/0meGdY5OmCJw4cscrmbkp
iMgzJg31+CTa0QPhXAWnhnLegYwDfbtdXD99BK4MZBDlDVR1xxXeboeLkeNLPeVA
HfAC5ammzNYv//M8SM3u+52gn73VEKdkhKMlG/NLdre4OGKzFiL3S55YHAFahK3b
JrlphctvlH2Z+AUBnzTJxOFMnzW5LtxU/KNUxI97dmdbHSobjS/QGmL6PL9CbWF+
mG48LUtu5auH+NpS7UrhcvwDGFNRwyCDXZTXJVrfcc133zoj+iyBt6F1V0NOMhcA
r9Kliji1Glc/CSdlT0q5VxcTABEBAAGJATYEIAEKACAWIQQip9PtfYgyqeQ71oxf
Tup6TbRdUwUCaySnGgIdAAAKCRBfTup6TbRdU1wPCACRAshZESjF7hy1HmDmYAyC
iIPs32qsblanRrEbTXDvWQVilsX0VM6gYaYdtctA87ADHF8oIy0gGKowYP5ExeUe
61N3YOv/YA/sNDuBDdroATIn5VHrR03g7S+GYzDUr56ObVMF2xGJr8ntTN4TTDvF
QXcSiPyFNAv3gRAifs3QI5I5XXIAfXKck0uoEZGZSWHRXtSnrsOc/N4S2ixILr/2
I8gWgeUqunbaMBl/LAkoG6ceoqOZzkbaNBFSswS2JADsJLhPJF8UNgbE57n865lR
M9UzfNDmCtbQWYrsKPdjsjB0zD4TLd25NzQJuvwNZTZWUqvYHI/64t4bcEvwVBzc
tChBZGEgUXVpbGwgKHdvcmspIDxhZGEucXVpbGxAZXhhbXBsZS5vcmc+iQFRBBMB
CgA7FiEEIqfT7X2IMqnkO9aMX07qek20XVMFAmskpxoCGwMFCwkIBwICIgIGFQoJ
CAsCBBYCAwECHgcCF4AACgkQX07qek20XVPqfwf/cCJKhcwZJO+iT3VMdTeoKHif
bwb7yQJOr++a0CvSpQjuuWBtpx2xYgHkezTSeUwQ+fwAIcXW49Dv/9YbE9CzcZwh
EAW0+8/e7hV8Cmvnz+glPpGQ66G+KNncYONgW4cLSKi5y13lGLhecSbBgkGYsmVJ
HNzRYDXxilo1D9iRiBt3toCq4VTI1xZ9wwxzVI+TQeWNF/GjUnLVbdKw2FSciEoX
/Ei02fB73CUIYT0YQwtMOHjRyLxhYfWrf2cWYQr1hvENWk7qHo4JcIkvDoXluai5
14p2FQaCAaPkdwGujPi69iFf9y+iw6iO+Clho4PdOxBR7BTLjSrAT07c1Gelsw==
=ZT4o
-----END PGP PUBLIC KEY BLOCK-----
"""
ED_FPR = "8CDADE3A1417CE501F312565B584EC5ECE6AA456"
RSA_FPR = "22A7D3ED7D8832A9E43BD68C5F4EEA7A4DB45D53"


# ---------------------------------------------------------------- SSH
def test_ssh_fingerprints_match_ssh_keygen_format():
    ed = pk.parse_ssh_key(ED25519 + " ada@example.com")
    assert ed.fingerprint == ED25519_FP and ed.algorithm == "ed25519" and ed.comment == "ada@example.com"
    blob = base64.b64decode(ED25519.split()[1])
    assert ed.fingerprint == "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")
    rsa = pk.parse_ssh_key(RSA2048)
    assert rsa.fingerprint == RSA2048_FP and rsa.algorithm == "rsa 2048" and rsa.comment is None


@pytest.mark.parametrize(
    "line",
    [
        "",
        "ssh-ed25519",
        "ssh-ed25519 not-base64!",
        "ssh-foo AAAAC3NzaC1lZDI1NTE5AAAAIB4tkjiQStpN+UmkaiqJpaq/gc0k0NG+MLL9JKSlbNn0",
        # the blob says ed25519 but the line says rsa
        "ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAIB4tkjiQStpN+UmkaiqJpaq/gc0k0NG+MLL9JKSlbNn0",
        "ssh-rsa AAAAB3NzaC1yc2EAAAADAQAB",  # cut short
        "<html>not a key</html>",
    ],
)
def test_bad_ssh_lines_are_ignored(line):
    assert pk.parse_ssh_key(line) is None


def test_ssh_key_lists_drop_duplicates():
    keys = pk.parse_ssh_keys(f"{ED25519}\n\n{RSA2048}\n{ED25519} again\n")
    assert [k.fingerprint for k in keys] == [ED25519_FP, RSA2048_FP]


# ---------------------------------------------------------------- PGP
def test_pgp_fingerprints_user_ids_expiry_and_revocation():
    ed, rsa = pk.parse_pgp_armor(ARMOR)
    assert ed.fingerprint == ED_FPR and ed.version == 4 and ed.key_id == "B584EC5ECE6AA456"
    assert ed.algorithm == "ed25519" and ed.expires == "2030-01-01T12:00:00Z" and not ed.revoked
    assert ed.identities == ["Ada Quill <ada@example.com>", "Ada Q <ada-quill@example.net>"]
    assert ed.emails == ["ada@example.com", "ada-quill@example.net"]
    assert ed.created and ed.created.startswith("2026-")
    assert rsa.fingerprint == RSA_FPR and rsa.algorithm == "rsa 2048" and rsa.revoked and rsa.expires is None
    assert rsa.emails == ["ada.quill@example.org"]


def test_pgp_parsing_survives_damage():
    assert pk.parse_pgp_armor("no key here") == []
    assert pk.parse_pgp_armor("-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n!!!\n-----END PGP PUBLIC KEY BLOCK-----") == []
    raw = pk.dearmor(ARMOR)[0]
    # a cut-off export still yields the keys that were complete
    assert [k.fingerprint for k in pk.parse_pgp(raw[:300])] == [ED_FPR]
    assert pk.parse_pgp(b"\x00\x01\x02") == []


def test_v6_fingerprint_is_sha256_of_the_packet():
    body = bytes([6]) + (1_700_000_000).to_bytes(4, "big") + bytes([27]) + (32).to_bytes(4, "big") + b"\x11" * 32
    packet = bytes([0xC6, len(body)]) + body
    (key,) = pk.parse_pgp(packet)
    assert key.fingerprint == hashlib.sha256(b"\x9b" + len(body).to_bytes(4, "big") + body).hexdigest().upper()
    assert len(key.fingerprint) == 64 and key.key_id == key.fingerprint[:16] and key.algorithm == "ed25519"


# ---------------------------------------------------------------- GitHub and GitLab
def key_routes(host: str, user: str, keys: str = f"{ED25519}\n{RSA2048}\n", gpg=ARMOR):
    table = {f"{host}/{user}.keys": httpx.Response(200, text=keys, headers={"content-type": "text/plain"})}
    if gpg is not None:
        table[f"{host}/{user}.gpg"] = gpg if isinstance(gpg, httpx.Response) else httpx.Response(200, text=gpg)
    return routes(table)


async def test_github_keys():
    async with make_ctx(key_routes("github.com", "ada-quill")) as ctx:
        result = await pk.github_keys(ent("username", "ada-quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://github.com/ada-quill"
    keys = {k.value: k for k in by_type(result.entities, "pgp_key")}
    assert set(keys) == {ED25519_FP, RSA2048_FP, ED_FPR, RSA_FPR}
    ssh = keys[ED25519_FP]
    assert ssh.label == "SSH key ed25519" and ssh.props["format"] == "SSH" and ssh.confidence == "confirmed"
    pgp = keys[ED_FPR]
    assert pgp.label == "PGP key B584EC5ECE6AA456" and pgp.props["format"] == "PGP" and pgp.props["key_id"] == "B584EC5ECE6AA456"
    assert [t.label for t in pgp.times] == ["Key created", "Key expires"]
    assert keys[RSA_FPR].props["revoked"] == "yes"
    emails = {e.value: e for e in by_type(result.entities, "email")}
    assert set(emails) == {"ada@example.com", "ada-quill@example.net", "ada.quill@example.org"}
    assert all(e.confidence == "likely" for e in emails.values())
    labels = {(ed.source, ed.target): ed.label for ed in result.edges}
    assert labels[(account.id, pgp.id)] == "publishes"
    assert labels[(pgp.id, emails["ada@example.com"].id)] == "identity"


async def test_github_keys_missing_user_empty_lists_and_limits():
    async with make_ctx(routes({})) as ctx:
        assert (await pk.github_keys(ent("username", "nobody-here"), ctx)).entities == []
    async with make_ctx(key_routes("github.com", "ada-quill", keys="", gpg="This user hasn't uploaded any GPG keys.")) as ctx:
        assert (await pk.github_keys(ent("username", "ada-quill"), ctx)).entities == []
    async with make_ctx(routes({"github.com/ada-quill.keys": httpx.Response(429)})) as ctx:
        with pytest.raises(SourceLimited):
            await pk.github_keys(ent("username", "ada-quill"), ctx)
    async with make_ctx(key_routes("github.com", "ada-quill", gpg=httpx.Response(503))) as ctx:
        result = await pk.github_keys(ent("username", "ada-quill"), ctx)
    assert len(by_type(result.entities, "pgp_key")) == 2 and "HTTP 503" in result.note


async def test_gitlab_keys_and_the_same_key_on_two_platforms_is_one_node():
    async with make_ctx(key_routes("gitlab.com", "ada.quill", keys=f"{ED25519} Ada Quill (gitlab.com)\n{ED25519} ada@example.com\n", gpg=None)) as ctx:
        result = await pk.gitlab_keys(ent("username", "ada.quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://gitlab.com/ada.quill" and account.label == "GitLab"
    (key,) = by_type(result.entities, "pgp_key")
    async with make_ctx(key_routes("github.com", "ada-quill", gpg=None)) as ctx:
        on_github = await pk.github_keys(ent("username", "ada-quill"), ctx)
    assert key.id in {k.id for k in by_type(on_github.entities, "pgp_key")}
    assert key.props["comment"] == "Ada Quill (gitlab.com)"


def test_gitlab_and_keybase_name_rules():
    assert pk.gitlab_user(ent("username", "ada.quill")) == "ada.quill"
    for bad in ("-ada", "ada.git", "ada.", ".ada", "a b"):
        assert pk.gitlab_user(ent("username", bad)) is None
    assert pk.keybase_user(ent("username", "ada_quill")) == "ada_quill"
    assert pk.keybase_user(ent("username", "ada-quill")) is None
    assert REGISTRY["keybase"].applies_to(ent("username", "ada_quill"))
    assert not REGISTRY["keybase"].applies_to(ent("username", "ada.quill"))


# ---------------------------------------------------------------- Keybase
KEYBASE = {
    "status": {"code": 0, "name": "OK"},
    "them": [
        {
            "basics": {"username": "ada_quill", "ctime": 1420070400},
            "profile": {"full_name": "Ada Quill", "location": "Lisbon", "bio": "Notes and keys"},
            "pictures": {"primary": {"url": "https://s3.amazonaws.com/keybase_processed_uploads/ada.jpg"}},
            "public_keys": {
                "primary": {"key_fingerprint": ED_FPR.lower(), "bundle": ARMOR, "key_algo": 22, "ctime": 1797564186},
                "pgp_public_keys": [ARMOR],
            },
            "proofs_summary": {
                "all": [
                    {"proof_type": "github", "nametag": "ada-quill", "state": 1, "service_url": "https://github.com/ada-quill"},
                    {"proof_type": "twitter", "nametag": "ada_quill", "state": 1, "service_url": "https://twitter.com/ada_quill"},
                    {"proof_type": "dns", "nametag": "example.org", "state": 1, "service_url": "dns://example.org"},
                    {"proof_type": "generic_web_site", "nametag": "example.com", "state": 1, "service_url": "https://example.com"},
                    {"proof_type": "reddit", "nametag": "broken_one", "state": 2, "service_url": "https://reddit.com/user/broken_one"},
                    {"proof_type": "mastodon.example", "nametag": "ada", "state": 1, "service_url": "https://mastodon.example/@ada", "presentation_group": "mastodon.example"},
                ]
            },
        }
    ],
}


async def test_keybase_profile_keys_and_proofs():
    calls = []

    def handler(request):
        calls.append(dict(request.url.params))
        return json_response(KEYBASE)

    async with make_ctx(handler) as ctx:
        result = await pk.keybase(ent("username", "ada_quill"), ctx)
    assert calls[0]["usernames"] == "ada_quill" and "proofs_summary" in calls[0]["fields"]
    accounts = {a.label: a for a in by_type(result.entities, "account")}
    keybase = accounts["Keybase"]
    assert keybase.value == "https://keybase.io/ada_quill" and keybase.times[0].at == "2015-01-01T00:00:00Z"
    assert keybase.avatar.startswith("https://s3.amazonaws.com/")
    assert accounts["GitHub"].value == "https://github.com/ada-quill" and accounts["GitHub"].confidence == "confirmed"
    assert accounts["X"].value == "https://x.com/ada_quill"
    assert accounts["mastodon.example"].value == "https://mastodon.example/@ada"
    assert "Reddit" not in accounts  # a broken proof proves nothing
    assert {d.value for d in by_type(result.entities, "domain")} == {"example.org", "example.com"}
    assert by_type(result.entities, "person")[0].label == "Ada Quill"
    assert {k.value for k in by_type(result.entities, "pgp_key")} == {ED_FPR, RSA_FPR}
    assert {u.value for u in by_type(result.entities, "username")} == {"ada-quill", "ada_quill", "ada"}


async def test_keybase_not_found_and_fallback_key_fields():
    async with make_ctx(lambda r: json_response({"status": {"code": 205, "name": "NOT_FOUND"}})) as ctx:
        assert (await pk.keybase(ent("username", "nobody"), ctx)).entities == []
    async with make_ctx(lambda r: json_response({"status": {"code": 0}, "them": [None]})) as ctx:
        assert (await pk.keybase(ent("username", "nobody"), ctx)).entities == []
    them = {"basics": {"username": "ada_quill"}, "public_keys": {"primary": {"key_fingerprint": "ab" * 20, "key_algo": 1, "key_bits": 4096}}}
    async with make_ctx(lambda r: json_response({"status": {"code": 0}, "them": [them]})) as ctx:
        result = await pk.keybase(ent("username", "ada_quill"), ctx)
    (key,) = by_type(result.entities, "pgp_key")
    assert key.value == "AB" * 20 and key.props["algorithm"] == "rsa 4096"
