"""Public keys: SSH and PGP parsing, and the GitHub, GitLab and Keybase key sources. Offline; every key
here was made for these tests (Daniel Hart and example.* are fictional)."""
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

mDMEayUg+hYJKwYBBAHaRw8BAQdAiRvzVtWwIgq8sAHLv0ysnwKqQlXrGUNFIGsS
9RkaUHG0IERhbmllbCBIYXJ0IDxkYW5pZWxAZXhhbXBsZS5jb20+iJkEExYKAEEW
IQRVPXY7RF1OUUQj8myF+JgCvmSrtwUCayUg+gIbAwUJBbdgRgULCQgHAgIiAgYV
CgkICwIEFgIDAQIeBwIXgAAKCRCF+JgCvmSrt9JCAP4zY3/IcYyE+yQCB/tzdbx/
LH0vgp4JWy6EyPadpJZ7hAEA8jt5Ssk/8Db0HrYyL9o7klmkWTT0oL94zLbMdEnv
nwS0IkRhbmllbCBRIDxkYW5pZWwtaGFydEBleGFtcGxlLm5ldD6ImQQTFgoAQRYh
BFU9djtEXU5RRCPybIX4mAK+ZKu3BQJrJSD6AhsDBQkFt2BGBQsJCAcCAiICBhUK
CQgLAgQWAgMBAh4HAheAAAoJEIX4mAK+ZKu3HFgBANDZY8NxHcI4zJhQptuZ43TK
7Xd6MjL9fdfsDxE0gQefAP9gIYi5VADb9oXxqk8rULx0b1yEhQ89+fBTO0k7HXAz
BJkBDQRrJSD6AQgAzeSoHoZ6jAJq8eJspPJL++OIHPLhB6TISc3NTc+Q6iCtGCAU
2dkkNqWE1tnFSR3gqnQOwmFaGDc5/eDb+2oT0pi3CNfq5dwGVm6EsB1ogq32X1qF
xujhiKKXPkSEw/4qlKcgc5bEV7CTfFInyOX6FjfWOhVzem5Hkh0ht+eHd4Arj7Hf
lRjwR9nPr1D1nDyn4U/w82ZX1PBqYEx9AYxndPk3/q3dM9CszsqKiakQZacTJoGw
LGPkNC2MXwqR2D0b2X1720qTwwoqxwqT/n7TR2oS6zLwfS8PFopRciEYSjvr2N29
yB01lsQFTb6NEYDktkdwvhj4oQkC00eayNwTmQARAQABiQE2BCABCgAgFiEEzc4P
PFE0pghz7cRYC4lBVddfQEgFAmslIPoCHQAACgkQC4lBVddfQEip+Af7Bp8wg02J
Fq1bJHCsAVF5EKl6vfd0OwFrmeuIuXRMHONPusNpw0mueeZA4rA1u/s2fI3s9/VI
qNzmEuZGlOmfJRjdBkPzy5ipeTtMQb8AuYgzZnSAifwfr61g7YhaWjd33YY1VBR1
8YJj0RsaNtRMaPtu609oebNCQ7BtzJFj2/QgJZ602B83RUWa2eLU9w+br0a3eHiA
ttvSvKVqALrL5L+iiE9UbNoNOxVtDWI5UTZd4pqmT5MB9CXHMxEHaizCsswu2od8
oV3SM4Y3VWNEMTwyiINZa60XbBoKblT3lvDehYHpGOmzM+sY4g2kVny/NUG0AALn
pIrG4PiVQKXHMrQsRGFuaWVsIEhhcnQgKHdvcmspIDxkYW5pZWwuaGFydEBleGFt
cGxlLm9yZz6JAVEEEwEKADsWIQTNzg88UTSmCHPtxFgLiUFV119ASAUCayUg+gIb
AwULCQgHAgIiAgYVCgkICwIEFgIDAQIeBwIXgAAKCRALiUFV119ASK/PB/96X0zV
xgOP8iBaXVaNmO/Cyvg2w8zRmDkKfzCfkSQoHq+NnelBbBDhSGTHAUiQwyTyzZQM
eLYL62UrQaGwALQGMxoWWnXtZNtXXW968DK/9EkBUrt8WYFzihdThr07BGvWJwnL
KlJCwa8/g7/Bha1Brfyi0Yf+hblXU1l9ZGQVe2g/gpFnNEyR4t9hsj+GPPx91EkG
EgrdOcyMCITTz3kd/UfTo5/wU4jtaIng0FaeD+Ayw9wJz8y2rIZ0iSIEShG0gjLQ
gFPSFGHpZ1lZt72PPfDnT0VdhueUjEP83vtv0Gh3LTg84y5oMRqXwfYuLB9rjnn8
rnltPKgPMTh6a3mf
=gqA2
-----END PGP PUBLIC KEY BLOCK-----
"""
ED_FPR = "553D763B445D4E514423F26C85F89802BE64ABB7"
RSA_FPR = "CDCE0F3C5134A60873EDC4580B894155D75F4048"


# ---------------------------------------------------------------- SSH
def test_ssh_fingerprints_match_ssh_keygen_format():
    ed = pk.parse_ssh_key(ED25519 + " daniel@example.com")
    assert ed.fingerprint == ED25519_FP and ed.algorithm == "ed25519" and ed.comment == "daniel@example.com"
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
    assert ed.fingerprint == ED_FPR and ed.version == 4 and ed.key_id == "85F89802BE64ABB7"
    assert ed.algorithm == "ed25519" and ed.expires == "2030-01-01T12:00:00Z" and not ed.revoked
    assert ed.identities == ["Daniel Hart <daniel@example.com>", "Daniel Q <daniel-hart@example.net>"]
    assert ed.emails == ["daniel@example.com", "daniel-hart@example.net"]
    assert ed.created and ed.created.startswith("2026-")
    assert rsa.fingerprint == RSA_FPR and rsa.algorithm == "rsa 2048" and rsa.revoked and rsa.expires is None
    assert rsa.emails == ["daniel.hart@example.org"]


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
    async with make_ctx(key_routes("github.com", "daniel-hart")) as ctx:
        result = await pk.github_keys(ent("username", "daniel-hart"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://github.com/daniel-hart"
    keys = {k.value: k for k in by_type(result.entities, "pgp_key")}
    assert set(keys) == {ED25519_FP, RSA2048_FP, ED_FPR, RSA_FPR}
    ssh = keys[ED25519_FP]
    assert ssh.label == "SSH key ed25519" and ssh.props["format"] == "SSH" and ssh.confidence == "confirmed"
    pgp = keys[ED_FPR]
    assert pgp.label == "PGP key 85F89802BE64ABB7" and pgp.props["format"] == "PGP" and pgp.props["key_id"] == "85F89802BE64ABB7"
    assert [t.label for t in pgp.times] == ["Key created", "Key expires"]
    assert keys[RSA_FPR].props["revoked"] == "yes"
    emails = {e.value: e for e in by_type(result.entities, "email")}
    assert set(emails) == {"daniel@example.com", "daniel-hart@example.net", "daniel.hart@example.org"}
    assert all(e.confidence == "likely" for e in emails.values())
    labels = {(ed.source, ed.target): ed.label for ed in result.edges}
    assert labels[(account.id, pgp.id)] == "publishes"
    assert labels[(pgp.id, emails["daniel@example.com"].id)] == "identity"


async def test_github_keys_missing_user_empty_lists_and_limits():
    async with make_ctx(routes({})) as ctx:
        assert (await pk.github_keys(ent("username", "nobody-here"), ctx)).entities == []
    async with make_ctx(key_routes("github.com", "daniel-hart", keys="", gpg="This user hasn't uploaded any GPG keys.")) as ctx:
        assert (await pk.github_keys(ent("username", "daniel-hart"), ctx)).entities == []
    async with make_ctx(routes({"github.com/daniel-hart.keys": httpx.Response(429)})) as ctx:
        with pytest.raises(SourceLimited):
            await pk.github_keys(ent("username", "daniel-hart"), ctx)
    async with make_ctx(key_routes("github.com", "daniel-hart", gpg=httpx.Response(503))) as ctx:
        result = await pk.github_keys(ent("username", "daniel-hart"), ctx)
    assert len(by_type(result.entities, "pgp_key")) == 2 and "HTTP 503" in result.note


async def test_gitlab_keys_and_the_same_key_on_two_platforms_is_one_node():
    async with make_ctx(key_routes("gitlab.com", "daniel.hart", keys=f"{ED25519} Daniel Hart (gitlab.com)\n{ED25519} daniel@example.com\n", gpg=None)) as ctx:
        result = await pk.gitlab_keys(ent("username", "daniel.hart"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://gitlab.com/daniel.hart" and account.label == "GitLab"
    (key,) = by_type(result.entities, "pgp_key")
    async with make_ctx(key_routes("github.com", "daniel-hart", gpg=None)) as ctx:
        on_github = await pk.github_keys(ent("username", "daniel-hart"), ctx)
    assert key.id in {k.id for k in by_type(on_github.entities, "pgp_key")}
    assert key.props["comment"] == "Daniel Hart (gitlab.com)"


def test_gitlab_and_keybase_name_rules():
    assert pk.gitlab_user(ent("username", "daniel.hart")) == "daniel.hart"
    for bad in ("-daniel", "daniel.git", "daniel.", ".daniel", "a b"):
        assert pk.gitlab_user(ent("username", bad)) is None
    assert pk.keybase_user(ent("username", "daniel_hart")) == "daniel_hart"
    assert pk.keybase_user(ent("username", "daniel-hart")) is None
    assert REGISTRY["keybase"].applies_to(ent("username", "daniel_hart"))
    assert not REGISTRY["keybase"].applies_to(ent("username", "daniel.hart"))


# ---------------------------------------------------------------- Keybase
KEYBASE = {
    "status": {"code": 0, "name": "OK"},
    "them": [
        {
            "basics": {"username": "daniel_hart", "ctime": 1420070400},
            "profile": {"full_name": "Daniel Hart", "location": "Lisbon", "bio": "Notes and keys"},
            "pictures": {"primary": {"url": "https://s3.amazonaws.com/keybase_processed_uploads/daniel.jpg"}},
            "public_keys": {
                "primary": {"key_fingerprint": ED_FPR.lower(), "bundle": ARMOR, "key_algo": 22, "ctime": 1797595386},
                "pgp_public_keys": [ARMOR],
            },
            "proofs_summary": {
                "all": [
                    {"proof_type": "github", "nametag": "daniel-hart", "state": 1, "service_url": "https://github.com/daniel-hart"},
                    {"proof_type": "twitter", "nametag": "daniel_hart", "state": 1, "service_url": "https://twitter.com/daniel_hart"},
                    {"proof_type": "dns", "nametag": "example.org", "state": 1, "service_url": "dns://example.org"},
                    {"proof_type": "generic_web_site", "nametag": "example.com", "state": 1, "service_url": "https://example.com"},
                    {"proof_type": "reddit", "nametag": "broken_one", "state": 2, "service_url": "https://reddit.com/user/broken_one"},
                    {"proof_type": "mastodon.example", "nametag": "daniel", "state": 1, "service_url": "https://mastodon.example/@daniel", "presentation_group": "mastodon.example"},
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
        result = await pk.keybase(ent("username", "daniel_hart"), ctx)
    assert calls[0]["usernames"] == "daniel_hart" and "proofs_summary" in calls[0]["fields"]
    accounts = {a.label: a for a in by_type(result.entities, "account")}
    keybase = accounts["Keybase"]
    assert keybase.value == "https://keybase.io/daniel_hart" and keybase.times[0].at == "2015-01-01T00:00:00Z"
    assert keybase.avatar.startswith("https://s3.amazonaws.com/")
    assert accounts["GitHub"].value == "https://github.com/daniel-hart" and accounts["GitHub"].confidence == "confirmed"
    assert accounts["X"].value == "https://x.com/daniel_hart"
    assert accounts["mastodon.example"].value == "https://mastodon.example/@daniel"
    assert "Reddit" not in accounts  # a broken proof proves nothing
    assert {d.value for d in by_type(result.entities, "domain")} == {"example.org", "example.com"}
    assert by_type(result.entities, "person")[0].label == "Daniel Hart"
    assert {k.value for k in by_type(result.entities, "pgp_key")} == {ED_FPR, RSA_FPR}
    assert {u.value for u in by_type(result.entities, "username")} == {"daniel-hart", "daniel_hart", "daniel"}


async def test_keybase_not_found_and_fallback_key_fields():
    async with make_ctx(lambda r: json_response({"status": {"code": 205, "name": "NOT_FOUND"}})) as ctx:
        assert (await pk.keybase(ent("username", "nobody"), ctx)).entities == []
    async with make_ctx(lambda r: json_response({"status": {"code": 0}, "them": [None]})) as ctx:
        assert (await pk.keybase(ent("username", "nobody"), ctx)).entities == []
    them = {"basics": {"username": "daniel_hart"}, "public_keys": {"primary": {"key_fingerprint": "ab" * 20, "key_algo": 1, "key_bits": 4096}}}
    async with make_ctx(lambda r: json_response({"status": {"code": 0}, "them": [them]})) as ctx:
        result = await pk.keybase(ent("username", "daniel_hart"), ctx)
    (key,) = by_type(result.entities, "pgp_key")
    assert key.value == "AB" * 20 and key.props["algorithm"] == "rsa 4096"
