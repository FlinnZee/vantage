"""Libravatar, email pattern guesses and paste site search links. Offline; names are fictional."""
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from conftest import FakeResolver, by_type, ent, make_ctx, routes

from engine.registry import REGISTRY, SourceLimited
from engine.resolver import DnsError
from engine.transforms import people_email as pe
from engine.transforms.email import sha256_hex

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


# ---------------------------------------------------------------- Libravatar
async def test_libravatar_picture():
    seen = []

    def handler(request):
        seen.append(request.url)
        return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})

    async with make_ctx(handler) as ctx:
        result = await pe.libravatar(ent("email", "Ada@Example.com"), ctx)
    (note,) = result.entities
    assert note.id == ent("email", "Ada@Example.com").id  # an annotation of the address itself
    assert note.props["libravatar"] == "yes"
    assert note.avatar == f"https://seccdn.libravatar.org/avatar/{sha256_hex('ada@example.com')}?s=200&gravatarproxy=n"
    params = seen[0].params
    assert seen[0].host == "seccdn.libravatar.org" and params["d"] == "404" and params["gravatarproxy"] == "n"


async def test_libravatar_none_and_limits():
    async with make_ctx(routes({})) as ctx:
        assert (await pe.libravatar(ent("email", "ada@example.com"), ctx)).entities == []
    async with make_ctx(lambda r: httpx.Response(200, text="<html>", headers={"content-type": "text/html"})) as ctx:
        assert (await pe.libravatar(ent("email", "ada@example.com"), ctx)).entities == []
    async with make_ctx(lambda r: httpx.Response(429)) as ctx:
        with pytest.raises(SourceLimited):
            await pe.libravatar(ent("email", "ada@example.com"), ctx)


# ---------------------------------------------------------------- email patterns
@pytest.mark.parametrize(
    "text, expected",
    [
        ("Ada Quill example.com", ("Ada Quill", "example.com")),
        ("Ada Quill @ example.com", ("Ada Quill", "example.com")),
        ("Ada Quill at example.com", ("Ada Quill", "example.com")),
        ("Ada Quill <example.com>", ("Ada Quill", "example.com")),
        ("Ada Quill, Example.COM", ("Ada Quill", "example.com")),
        ("Ada Maria Quill (example.co.uk)", ("Ada Maria Quill", "example.co.uk")),
        ("Ada Quill", None),
        ("Ada example.com", None),
        ("Ada Quill ada@example.com", None),
        ("Ada Quill notadomain", None),
    ],
)
def test_name_and_domain_from_what_was_typed(text, expected):
    assert pe.split_name_domain(text) == expected


def test_guesses_follow_the_common_patterns_in_order():
    got = pe.guesses("José Ó'Quill", "example.com")
    assert [a for a, _ in got][:5] == [
        "jose.oquill@example.com",
        "jose@example.com",
        "joquill@example.com",
        "joseoquill@example.com",
        "j.oquill@example.com",
    ]
    assert len(got) == len(pe.PATTERNS) and dict((p, a) for a, p in got)["last.first"] == "oquill.jose@example.com"


def test_which_entities_get_guesses():
    assert REGISTRY["email_patterns"].applies_to(ent("name", "Ada Quill example.com"))
    assert not REGISTRY["email_patterns"].applies_to(ent("name", "Ada Quill"))
    assert not REGISTRY["email_patterns"].applies_to(ent("name", "Ada Quill gmail.com"))  # free mail is not a company
    person = ent("person", "https://github.com/ada-quill", label="Ada Quill", props={"website": "quill.example"})
    assert pe.name_and_domain(person) == ("Ada Quill", "quill.example")
    assert pe.name_and_domain(ent("person", "x", label="Ada Quill", props={"email": "ada@example.org"})) == ("Ada Quill", "example.org")
    assert pe.name_and_domain(ent("person", "x", label="Ada Quill")) is None


async def test_email_patterns_only_for_a_domain_that_receives_mail():
    resolver = FakeResolver({("example.com", "MX"): ["mx.example.com"]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await pe.email_patterns(ent("name", "Ada Quill example.com"), ctx)
    emails = by_type(result.entities, "email")
    assert emails[0].value == "ada.quill@example.com" and len(emails) == len(pe.PATTERNS)
    assert all(e.confidence == "unverified" and e.props["pattern"] for e in emails)
    assert {e.label for e in result.edges} == {"possible email"} and result.note is None

    async with make_ctx(routes({}), resolver=FakeResolver({("example.com", "MX"): []})) as ctx:
        result = await pe.email_patterns(ent("name", "Ada Quill example.com"), ctx)
    assert result.entities == [] and "no mail server" in result.note

    async with make_ctx(routes({}), resolver=FakeResolver({("example.com", "MX"): DnsError("timed out")})) as ctx:
        result = await pe.email_patterns(ent("name", "Ada Quill example.com"), ctx)
    assert len(result.entities) == len(pe.PATTERNS) and "Could not check" in result.note


# ---------------------------------------------------------------- paste site search
async def test_paste_search_links_send_nothing():
    def handler(request):
        raise AssertionError("paste search must not touch the network")

    async with make_ctx(handler) as ctx:
        result = await pe.paste_search(ent("username", "ada-quill"), ctx)
        by_mail = await pe.paste_search(ent("email", "Ada@Example.com"), ctx)
    links = by_type(result.entities, "url")
    assert [link.label for link in links] == ["Paste sites on Google", "Paste sites on DuckDuckGo"]
    query = parse_qs(urlsplit(links[0].value).query)["q"][0]
    assert query.startswith('"ada-quill" (site:pastebin.com OR ') and "site:gist.github.com" in query
    assert links[0].url == links[0].value and all(link.confidence == "unverified" for link in links)
    assert '"ada@example.com"' in parse_qs(urlsplit(by_type(by_mail.entities, "url")[1].value).query)["q"][0]
    assert REGISTRY["paste_search"].network is False
