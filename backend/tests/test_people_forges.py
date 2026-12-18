"""Codeberg and gitea.com profiles against canned answers. Offline; the people are fictional."""
import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_people_keys import ARMOR, ED25519, ED25519_FP, ED_FPR

from engine.registry import REGISTRY, SourceError, SourceLimited
from engine.transforms import people_forges as pf

USER = {
    "id": 7,
    "login": "ada-quill",
    "full_name": "Ada Quill",
    "email": "ada@example.org",
    "avatar_url": "https://codeberg.org/avatars/ada",
    "location": "Lisbon",
    "website": "https://notes.example.com/about",
    "description": "Field notes",
    "created": "2021-04-05T10:00:00+02:00",
    "followers_count": 12,
}
REPOS = [
    {"name": "old", "owner": {"login": "ada-quill"}, "html_url": "https://codeberg.org/ada-quill/old", "updated_at": "2022-01-01T00:00:00Z", "fork": False},
    {"name": "fork", "owner": {"login": "ada-quill"}, "html_url": "https://codeberg.org/ada-quill/fork", "updated_at": "2025-01-01T00:00:00Z", "fork": True},
    {
        "name": "Notes",
        "owner": {"login": "ada-quill"},
        "html_url": "https://codeberg.org/ada-quill/Notes.git",
        "description": "Plain text notes",
        "language": "Python",
        "stars_count": 4,
        "forks_count": 1,
        "created_at": "2021-05-01T00:00:00Z",
        "updated_at": "2024-06-01T00:00:00Z",
        "fork": False,
        "archived": False,
    },
    {"name": "elsewhere", "owner": {"login": "ada-quill"}, "html_url": "https://evil.example/ada-quill/elsewhere"},
]
ORGS = [{"username": "quill-press", "full_name": "Quill Press", "description": "Small press", "avatar_url": "https://codeberg.org/avatars/qp"}]


def codeberg(table=None):
    base = {
        "codeberg.org/api/v1/users/ada-quill": json_response(USER),
        "codeberg.org/api/v1/users/ada-quill/repos": json_response(REPOS),
        "codeberg.org/api/v1/users/ada-quill/orgs": json_response(ORGS),
        "codeberg.org/ada-quill.keys": httpx.Response(200, text=ED25519 + "\n"),
        "codeberg.org/ada-quill.gpg": httpx.Response(200, text=ARMOR),
    }
    base.update(table or {})
    return routes(base)


async def test_codeberg_profile_repositories_organisations_and_keys():
    async with make_ctx(codeberg()) as ctx:
        result = await pf.forges(ent("username", "ada-quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://codeberg.org/ada-quill" and account.label == "Codeberg"
    assert account.times[0].label == "Codeberg account created" and account.times[0].at == "2021-04-05T08:00:00Z"
    assert by_type(result.entities, "person")[0].label == "Ada Quill"
    assert by_type(result.entities, "location")[0].confidence == "likely"
    assert by_type(result.entities, "domain")[0].value == "notes.example.com"
    emails = {e.value: e for e in by_type(result.entities, "email")}
    assert emails["ada@example.org"].confidence == "confirmed"
    repos = by_type(result.entities, "repo")
    # newest own work first, forks after, and never a repository on another host
    assert [r.value for r in repos] == ["https://codeberg.org/ada-quill/notes", "https://codeberg.org/ada-quill/old", "https://codeberg.org/ada-quill/fork"]
    notes = repos[0]
    assert notes.label == "ada-quill/Notes" and notes.props["platform"] == "Codeberg" and notes.props["stars"] == "4"
    assert notes.props["fork"] == "no" and [t.label for t in notes.times] == ["Repository created", "Last push"]
    (org,) = by_type(result.entities, "org")
    assert org.value == "https://codeberg.org/quill-press" and org.label == "Quill Press"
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
    table = {"gitea.com/api/v1/users/ada-quill": httpx.Response(502)}
    async with make_ctx(codeberg(table)) as ctx:
        result = await pf.forges(ent("username", "ada-quill"), ctx)
    assert by_type(result.entities, "account") and "Gitea" in result.note
    async with make_ctx(lambda r: httpx.Response(503)) as ctx:
        with pytest.raises(SourceError):
            await pf.forges(ent("username", "ada-quill"), ctx)
    async with make_ctx(lambda r: httpx.Response(429)) as ctx:
        with pytest.raises(SourceLimited):
            await pf.forges(ent("username", "ada-quill"), ctx)


async def test_parts_that_fail_are_noted_not_fatal():
    table = {"codeberg.org/api/v1/users/ada-quill/repos": httpx.Response(500), "codeberg.org/ada-quill.keys": httpx.Response(500)}
    async with make_ctx(codeberg(table)) as ctx:
        result = await pf.forges(ent("username", "ada-quill"), ctx)
    assert by_type(result.entities, "account") and by_type(result.entities, "org")
    assert "repositories could not be read" in result.note and "keys could not be read" in result.note


async def test_noreply_and_hidden_emails_are_not_reported():
    hidden = {**USER, "email": "ada-quill@noreply.codeberg.org"}
    async with make_ctx(codeberg({"codeberg.org/api/v1/users/ada-quill": json_response(hidden)})) as ctx:
        result = await pf.forges(ent("username", "ada-quill"), ctx)
    emails = {e.value for e in by_type(result.entities, "email")}
    assert "ada-quill@noreply.codeberg.org" not in emails
    assert emails == {"ada@example.com", "ada-quill@example.net", "ada.quill@example.org"}  # from the PGP keys


def test_forge_name_rules():
    assert REGISTRY["forges"].applies_to(ent("username", "ada-quill"))
    for bad in ("-ada", "ada.", "_ada", "a/b"):
        assert pf.forge_user(ent("username", bad)) is None
