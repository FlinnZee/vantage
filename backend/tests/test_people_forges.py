"""Codeberg and gitea.com profiles against canned answers. Offline; the people are fictional."""
import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_people_keys import ARMOR, ED25519, ED25519_FP, ED_FPR

from engine.registry import REGISTRY, SourceError, SourceLimited
from engine.transforms import people_forges as pf

USER = {
    "id": 7,
    "login": "daniel-hart",
    "full_name": "Daniel Hart",
    "email": "daniel@example.org",
    "avatar_url": "https://codeberg.org/avatars/daniel",
    "location": "Lisbon",
    "website": "https://notes.example.com/about",
    "description": "Field notes",
    "created": "2021-04-05T10:00:00+02:00",
    "followers_count": 12,
}
REPOS = [
    {"name": "old", "owner": {"login": "daniel-hart"}, "html_url": "https://codeberg.org/daniel-hart/old", "updated_at": "2022-01-01T00:00:00Z", "fork": False},
    {"name": "fork", "owner": {"login": "daniel-hart"}, "html_url": "https://codeberg.org/daniel-hart/fork", "updated_at": "2025-01-01T00:00:00Z", "fork": True},
    {
        "name": "Notes",
        "owner": {"login": "daniel-hart"},
        "html_url": "https://codeberg.org/daniel-hart/Notes.git",
        "description": "Plain text notes",
        "language": "Python",
        "stars_count": 4,
        "forks_count": 1,
        "created_at": "2021-05-01T00:00:00Z",
        "updated_at": "2024-06-01T00:00:00Z",
        "fork": False,
        "archived": False,
    },
    {"name": "elsewhere", "owner": {"login": "daniel-hart"}, "html_url": "https://evil.example/daniel-hart/elsewhere"},
]
ORGS = [{"username": "hart-press", "full_name": "Hart Press", "description": "Small press", "avatar_url": "https://codeberg.org/avatars/qp"}]


def codeberg(table=None):
    base = {
        "codeberg.org/api/v1/users/daniel-hart": json_response(USER),
        "codeberg.org/api/v1/users/daniel-hart/repos": json_response(REPOS),
        "codeberg.org/api/v1/users/daniel-hart/orgs": json_response(ORGS),
        "codeberg.org/daniel-hart.keys": httpx.Response(200, text=ED25519 + "\n"),
        "codeberg.org/daniel-hart.gpg": httpx.Response(200, text=ARMOR),
    }
    base.update(table or {})
    return routes(base)


async def test_codeberg_profile_repositories_organisations_and_keys():
    async with make_ctx(codeberg()) as ctx:
        result = await pf.forges(ent("username", "daniel-hart"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://codeberg.org/daniel-hart" and account.label == "Codeberg"
    assert account.times[0].label == "Codeberg account created" and account.times[0].at == "2021-04-05T08:00:00Z"
    assert by_type(result.entities, "person")[0].label == "Daniel Hart"
    assert by_type(result.entities, "location")[0].confidence == "likely"
    assert by_type(result.entities, "domain")[0].value == "notes.example.com"
    emails = {e.value: e for e in by_type(result.entities, "email")}
    assert emails["daniel@example.org"].confidence == "confirmed"
    repos = by_type(result.entities, "repo")
    # newest own work first, forks after, and never a repository on another host
    assert [r.value for r in repos] == ["https://codeberg.org/daniel-hart/notes", "https://codeberg.org/daniel-hart/old", "https://codeberg.org/daniel-hart/fork"]
    notes = repos[0]
    assert notes.label == "daniel-hart/Notes" and notes.props["platform"] == "Codeberg" and notes.props["stars"] == "4"
    assert notes.props["fork"] == "no" and [t.label for t in notes.times] == ["Repository created", "Last push"]
    (org,) = by_type(result.entities, "org")
    assert org.value == "https://codeberg.org/hart-press" and org.label == "Hart Press"
    assert {k.value for k in by_type(result.entities, "pgp_key")} >= {ED25519_FP, ED_FPR}
    labels = {e.label for e in result.edges}
    assert {"account", "identity", "owns", "member of", "publishes", "website", "email"} <= labels
    assert result.note is None


async def test_a_name_on_neither_forge_costs_one_request_each():
    hosts = []

    def handler(request):
        hosts.append(request.url.host)
        return httpx.Response(404)

    async with make_ctx(handler) as ctx:
        result = await pf.forges(ent("username", "nobody"), ctx)
    assert result.entities == [] and sorted(hosts) == ["codeberg.org", "gitea.com"]


async def test_one_forge_down_is_a_note_both_down_an_error():
    table = {"gitea.com/api/v1/users/daniel-hart": httpx.Response(502)}
    async with make_ctx(codeberg(table)) as ctx:
        result = await pf.forges(ent("username", "daniel-hart"), ctx)
    assert by_type(result.entities, "account") and "Gitea" in result.note
    async with make_ctx(lambda r: httpx.Response(503)) as ctx:
        with pytest.raises(SourceError):
            await pf.forges(ent("username", "daniel-hart"), ctx)
    async with make_ctx(lambda r: httpx.Response(429)) as ctx:
        with pytest.raises(SourceLimited):
            await pf.forges(ent("username", "daniel-hart"), ctx)


async def test_parts_that_fail_are_noted_not_fatal():
    table = {"codeberg.org/api/v1/users/daniel-hart/repos": httpx.Response(500), "codeberg.org/daniel-hart.keys": httpx.Response(500)}
    async with make_ctx(codeberg(table)) as ctx:
        result = await pf.forges(ent("username", "daniel-hart"), ctx)
    assert by_type(result.entities, "account") and by_type(result.entities, "org")
    assert "repositories could not be read" in result.note and "keys could not be read" in result.note


async def test_noreply_and_hidden_emails_are_not_reported():
    hidden = {**USER, "email": "daniel-hart@noreply.codeberg.org"}
    async with make_ctx(codeberg({"codeberg.org/api/v1/users/daniel-hart": json_response(hidden)})) as ctx:
        result = await pf.forges(ent("username", "daniel-hart"), ctx)
    emails = {e.value for e in by_type(result.entities, "email")}
    assert "daniel-hart@noreply.codeberg.org" not in emails
    assert emails == {"daniel@example.com", "daniel-hart@example.net", "daniel.hart@example.org"}  # from the PGP keys


def test_forge_name_rules():
    assert REGISTRY["forges"].applies_to(ent("username", "daniel-hart"))
    for bad in ("-daniel", "daniel.", "_ada", "a/b"):
        assert pf.forge_user(ent("username", bad)) is None
