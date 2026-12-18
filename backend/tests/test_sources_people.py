"""Hardening of the people sources: hostile pages and key files, junk guesses, borrowed
credentials, and lookups that a slow site or a closed run used to spoil. Offline.

Daniel Hart, example.* names and the keys from test_people_keys are fictional.
"""
import asyncio
import json
import time

import httpx
import pytest
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes
from test_footprint import page as profile_page
from test_footprint import wmn
from test_people_keys import ARMOR, ED_FPR, ED25519
from test_transforms import CATALOGUE

from engine.registry import REGISTRY, SourceError
from engine.transforms import email, local, people_email, people_forges, people_keys, people_social
from engine.transforms import footprint as fp


# ---------------------------------------------------------------- hostile pages and key files
def test_tiktok_page_data_takes_linear_time_on_hostile_pages():
    for size in (512 * 1024, 2 * 1024 * 1024):  # 55.7 s for 512 KB with the old pattern
        text = '<script id="SIGI_STATE">' * (size // 25)
        started = time.perf_counter()
        assert people_social.tiktok_page_data(text, "daniel_hart") is None
        assert time.perf_counter() - started < 0.2
    text = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' * 30_000 + "</script>"
    started = time.perf_counter()
    people_social.tiktok_page_data(text, "daniel_hart")
    assert time.perf_counter() - started < 0.2


def test_tiktok_page_data_finds_the_first_block_of_either_layout():
    data = {"__DEFAULT_SCOPE__": {"webapp.user-detail": {"userInfo": {"user": {"uniqueId": "daniel_hart", "nickname": "Daniel"}, "stats": {"followerCount": 3}}}}}
    sigi = {"UserModule": {"users": {"daniel_hart": {"uniqueId": "daniel_hart", "nickname": "Daniel S"}}, "stats": {"daniel_hart": {"followerCount": 9}}}}
    page = (
        '<script id="SIGI_STATE"' + " " * 300 + ">{}</script>"  # attributes too long: not a match
        + f'<script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{json.dumps(data)}</script>'
        + f'<script id="SIGI_STATE" type="application/json">{json.dumps(sigi)}</script>'
    )
    info, stats = people_social.tiktok_page_data(page, "Daniel_Hart")
    assert info["nickname"] == "Daniel" and stats["followerCount"] == 3
    info, stats = people_social.tiktok_page_data(f'<script id="SIGI_STATE">{json.dumps(sigi)}</script>', "daniel_hart")
    assert info["nickname"] == "Daniel S" and stats["followerCount"] == 9


def test_telegram_and_meta_parsing_take_linear_time():
    hostile = {
        "description": '<div class="tgme_page_title">A</div>' + '<div class="tgme_page_description x">' * 13_000,
        "title": '<div class="tgme_page_title">' * 17_000,
        "posts": '<div class="tgme_widget_message x" data-post="abcd/1">' + '<div class="tgme_widget_message_text x">' * 12_000,
        "meta": "<meta " * 87_000,
    }
    for label, text in hostile.items():
        started = time.perf_counter()
        people_social.parse_telegram(text, "abcd")
        people_social.parse_posts(text, "abcd")
        people_social.meta_tags(text)
        assert time.perf_counter() - started < 0.3, label


def test_telegram_page_still_reads():
    text = (
        '<div class="tgme_page_title" dir="auto"><span dir="auto">Daniel Hart</span></div>'
        '<div class="tgme_page_extra">1 234 subscribers</div>'
        '<div class="tgme_page_description " dir="auto">Notes on <b>tide</b> pools</div>'
    )
    info = people_social.parse_telegram(text, "danielhart")
    assert info["name"] == "Daniel Hart" and info["bio"] == "Notes on tide pools" and info["kind"] == "channel" and info["count"] == "1234"
    posts = people_social.parse_posts(
        '<div class="tgme_widget_message js" data-post="danielhart/7"><div class="tgme_widget_message_text js" dir="auto">Low tide at 6</div>'
        '<time datetime="2026-12-01T06:00:00+00:00"></time>',
        "danielhart",
    )
    assert posts == [{"id": "7", "channel": "danielhart", "text": "Low tide at 6", "posted": "2026-12-01T06:00:00Z"}]


def test_pgp_armor_scan_takes_linear_time():
    begin = people_keys.ARMOR_BEGIN + "\n"
    hostile = begin * (400_000 // len(begin))  # 27 s with the old pattern
    started = time.perf_counter()
    assert people_keys.parse_pgp_armor(hostile) == []
    assert people_keys.parse_pgp_armor(hostile * 2 + ARMOR)[0].fingerprint == ED_FPR  # a BEGIN line restarts the block
    assert time.perf_counter() - started < 0.3


def test_two_octet_subpacket_lengths_from_224_up():
    body = b"x" * 9000
    length = len(body) + 1  # the type octet counts
    first, second = ((length - 192) >> 8) + 192, (length - 192) & 0xFF
    assert first >= 224
    area = bytes([first, second, 0x14]) + body + bytes([2, 0x1B, 0x03])
    assert [(kind, len(data)) for kind, data in people_keys._subpackets(area)] == [(0x14, 9000), (0x1B, 1)]
    with pytest.raises(ValueError, match="partial"):
        people_keys._length(bytes([224, 0]), 0)  # in a packet header the same octet is a partial length


# ---------------------------------------------------------------- guesses
async def test_null_mx_means_no_guesses():
    resolver = FakeResolver({("example.com", "MX"): [""]})  # "0 ." as the resolver writes it
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await people_email.email_patterns(ent("name", "Daniel Hart example.com"), ctx)
    assert result.entities == [] and "takes no mail" in result.note
    resolver = FakeResolver({("example.com", "MX"): ["", "mx.example.com"]})
    async with make_ctx(routes({}), resolver=resolver) as ctx:
        result = await people_email.email_patterns(ent("name", "Daniel Hart example.com"), ctx)
    assert len(by_type(result.entities, "email")) == 10


@pytest.mark.parametrize(
    "website", ["linkedin.com", "medium.com", "x.com", "twitter.com", "github.com", "daniel.github.io", "substack.com", "daniel.substack.com",
                "facebook.com", "instagram.com", "youtube.com", "daniel.wordpress.com", "daniel.blogspot.com", "daniel.tumblr.com"],
)
def test_blog_and_social_hosts_are_not_a_company_domain(website):
    person = ent("person", "https://github.com/daniel-hart", label="Daniel Hart", props={"website": website})
    assert people_email.name_and_domain(person) is None
    assert not REGISTRY["email_patterns"].applies_to(person)


def test_a_company_website_still_gives_guesses():
    person = ent("person", "https://github.com/daniel-hart", label="Daniel Hart", props={"website": "linkedin.com", "company_domain": "example.com"})
    assert people_email.name_and_domain(person) == ("Daniel Hart", "example.com")


def test_name_permutations_leave_out_a_typed_domain():
    for typed in ("Daniel Hart example.com", "Daniel Hart @ example.com", "Daniel Hart <example.com>"):
        handles = local.permutations(local._full_name(ent("name", typed)))
        assert handles[:3] == ["danielhart", "daniel.hart", "daniel_hart"]
        assert not any("example" in h for h in handles), handles


@pytest.mark.parametrize("typed", ["Daniel example.com", "Daniel @ example.com", "Daniel at example.com", "Daniel <example.com>", "Daniel @example.com"])
def test_a_given_name_typed_with_a_domain_gives_no_permutations(typed):
    entity = ent("name", typed)
    assert local._full_name(entity) == "Daniel"
    assert not REGISTRY["name_permutations"].applies_to(entity)
    assert local.permutations(local._full_name(entity)) == []


def test_names_without_a_domain_are_kept_whole():
    for typed in ("Daniel Hart", "Daniel Q. Hart", "Daniel Hart Jr.", "A.D. Hart"):
        assert local._full_name(ent("name", typed)) == typed


def test_a_company_site_at_google_still_gives_guesses():
    person = ent("person", "https://github.com/daniel-hart", label="Daniel Hart", props={"company_domain": "google.com"})
    assert not people_email.is_hosted_site("google.com")
    assert people_email.name_and_domain(person) == ("Daniel Hart", "google.com")
    assert people_email.is_hosted_site("sites.google.com")


@pytest.mark.parametrize(
    "comment, email_found",
    [
        ("daniel@example.com", "daniel@example.com"),
        ("Daniel@Example.org", "daniel@example.org"),
        ("daniel@daniel-mbp.local", None),
        ("root@localhost.localdomain", None),
        ("ubuntu@ip-10-0-0-1.ec2.internal", None),
        ("daniel@desk.lan", None),
        ("daniel@daniel-laptop.fritz.box", None),
        ("daniel@build-01.example.com", None),  # a machine's name under a domain, not a mailbox
        # left out on purpose: an address at a subdomain cannot be told apart from root@web01.example.com
        ("daniel@mail.example.com", None),
        ("daniel@cs.example.ac.uk", None),
        ("daniel@example.ac.uk", "daniel@example.ac.uk"),
        ("daniel@laptop", None),
        ("12345+daniel@users.noreply.github.com", None),
    ],
)
def test_ssh_comments_become_emails_only_at_real_domains(comment, email_found):
    assert people_keys.comment_email(comment) == email_found


async def test_ssh_key_with_a_machine_name_adds_no_email():
    keys = f"{ED25519} daniel@daniel-mbp.local\n"
    async with make_ctx(routes({"github.com/daniel-hart.keys": httpx.Response(200, text=keys), "github.com/daniel-hart.gpg": httpx.Response(404)})) as ctx:
        result = await people_keys.github_keys(ent("username", "daniel-hart"), ctx)
    assert by_type(result.entities, "pgp_key") and not by_type(result.entities, "email")


# ---------------------------------------------------------------- WhatsMyName
def test_checks_that_send_borrowed_credentials_are_left_out():
    for check in (
        "https://disqus.example/api/3.0/users/details?user=username:{account}&api_key=AbCdEf123",
        "https://api.imgur.example/account/v1/accounts/{account}?client_id=546c25a59c58ad7",
        "https://api.example.org/u/{account}?access_token=x",
    ):
        with pytest.raises(fp.Skip, match="API key"):
            fp.parse_wmn(wmn(uri_check=check))
    assert fp.parse_wmn(wmn(uri_check="https://example.org/token/{account}"))  # "token" in a path is fine
    assert fp.WMN_SKIPPED["sends someone else's API key"] == 2  # Disqus and Imgur in the bundled list
    assert not [s for s in fp.WMN_SITES if s.name in ("Disqus", "Imgur")]


@pytest.mark.parametrize(
    "check",
    [
        "https://auth.example.org/v1/usernames/validate?username={account}&birthday=2019-12-31",
        "https://www.example.org/api/v3/register/validate?username={account}",
        "https://login.example.org/wp-json/wporg/v1/username-available/{account}",
        "https://api.example.org/i/users/username_available.json?username={account}",
        "https://www.example.org/sign-up/?rs=checkUserName&rsargs[]={account}",
    ],
)
async def test_a_sign_up_form_check_is_never_confirmed(check):
    site = fp.parse_wmn(wmn(uri_check=check, uri_pretty="https://example.org/u/{account}", e_string='"taken"', m_string='"free"'))
    assert site.availability
    async with make_ctx(lambda r: json_response({"reason": "taken"})) as ctx:
        (found,) = await fp.scan(ctx.net, [site], "daniel-hart", deadline=5)
    assert found.state == "found" and found.confidence == "likely" and "sign-up" in found.method


async def test_a_check_on_the_profile_page_itself_is_not_an_api_check():
    # WhatsMyName writes Instagram-style entries with a trailing slash that the profile link drops
    site = fp.parse_wmn(wmn(uri_check="https://www.example.org/{account}/", uri_pretty=None))
    assert site.check == "https://www.example.org/{u}/" and site.url == "https://www.example.org/{u}"
    assert site.on_profile and not site.uses_api
    async with make_ctx(lambda r: profile_page(body='<div class="profile-header">x</div>')) as ctx:
        (found,) = await fp.scan(ctx.net, [site], "daniel-hart", deadline=5)
    assert found.confidence == "likely" and found.method == "WhatsMyName check on the profile page"
    api = fp.parse_wmn(wmn(uri_check="https://www.example.org/api/users/{account}", uri_pretty="https://www.example.org/{account}"))
    assert api.uses_api and api.own_api and not api.availability
    bundled = {s.name: s for s in fp.WMN_SITES}
    for name in ("Instagram", "Facebook", "cnet"):
        assert not bundled[name].uses_api, name
    for name in ("X", "Minds", "Roblox", "BoardGameGeek", "LevelBlue", "Wikimapia", "Wishlistr", "WordPress.org (Forums)"):
        assert bundled[name].availability, name


async def test_the_source_description_follows_a_swapped_list(tmp_path):
    source = REGISTRY["whatsmyname"]  # the engine's list of sources holds this same object
    before = (fp.WMN_SITES, fp.WMN_SKIPPED, source.description)
    path = tmp_path / "wmn-data.json"
    path.write_text(json.dumps({"license": [], "authors": ["x"], "categories": ["social"], "sites": [wmn(name=f"S{i}", uri_check=f"https://s{i}.example/{{account}}") for i in range(3)]}))
    try:
        assert fp.use_wmn(path) == 3
        assert REGISTRY["whatsmyname"] is source
        assert source.description == "Looks for a profile with exactly this username on 3 more sites from the WhatsMyName list"
        assert source.info(enabled=True)["description"] == source.description
    finally:
        fp.WMN_SITES, fp.WMN_SKIPPED = before[0], before[1]
        object.__setattr__(source, "description", before[2])


# ---------------------------------------------------------------- breach catalogue
@pytest.fixture
def catalogue():
    email.BREACH_CATALOGUE.clear()
    yield email.BREACH_CATALOGUE
    email.BREACH_CATALOGUE.clear()


async def test_a_download_lost_with_another_run_is_tried_again(catalogue):
    started = asyncio.Event()

    async def dying_run(request):  # the run that started the download ends mid-way
        started.set()
        await asyncio.sleep(0.05)
        raise httpx.ConnectError("connection closed")

    hits = []

    def healthy_run(request):
        hits.append(request.url.path)
        return json_response(CATALOGUE)

    async with make_ctx(dying_run) as first, make_ctx(healthy_run) as second:
        lost = asyncio.ensure_future(catalogue.get(first))
        await started.wait()
        found = await catalogue.get(second)  # waits on the first run's download, then asks itself
        assert await lost is None
    assert found and "oldforum" in found and hits == ["/v1/breaches"]
    assert not catalogue.resting()


async def test_a_bad_answer_rests_for_everyone(catalogue):
    hits = []

    def handler(request):
        hits.append(1)
        return httpx.Response(503)

    async with make_ctx(handler) as first, make_ctx(handler) as second:
        assert await catalogue.get(first) is None
        assert await catalogue.get(second) is None
    assert len(hits) == 1 and catalogue.resting()


async def test_no_answer_rests_only_for_that_run(catalogue):
    hits = []

    def handler(request):
        hits.append(1)
        raise httpx.ConnectError("unreachable")

    async with make_ctx(handler) as ctx:
        assert await catalogue.get(ctx) is None
        assert await catalogue.get(ctx) is None  # the same run does not ask again
    assert len(hits) == 1 and catalogue.resting(ctx.net) and not catalogue.resting()


# ---------------------------------------------------------------- forges
async def test_a_hanging_forge_does_not_cost_the_other_ones_answers(monkeypatch):
    monkeypatch.setattr(people_forges, "time_allowed", lambda ctx, budget: 2.0)  # 0.7 s per forge

    async def handler(request):
        if request.url.host == "gitea.com":
            if request.url.path == "/api/v1/users/daniel-hart":
                return json_response({"login": "daniel-hart", "full_name": "Daniel Hart", "id": 2})
            await asyncio.sleep(5)  # everything after the profile hangs
        if request.url.host == "codeberg.org" and request.url.path == "/api/v1/users/daniel-hart":
            return json_response({"login": "daniel-hart", "full_name": "Daniel Hart", "id": 1})
        if request.url.path.endswith((".keys", ".gpg")):
            return httpx.Response(200, text="")
        return json_response([])

    started = time.perf_counter()
    async with make_ctx(handler) as ctx:
        result = await people_forges.forges(ent("username", "daniel-hart"), ctx)
    assert time.perf_counter() - started < 2.0
    accounts = {a.value for a in by_type(result.entities, "account")}
    assert accounts == {"https://codeberg.org/daniel-hart", "https://gitea.com/daniel-hart"}  # the slow one's profile is kept
    assert "Gitea did not answer in time" in result.note


async def test_forge_keys_are_asked_for_together_for_a_known_user():
    order = []

    async def handler(request):
        order.append(("start", request.url.path))
        await asyncio.sleep(0.05)
        order.append(("end", request.url.path))
        return httpx.Response(200, text="")

    async with make_ctx(handler) as ctx:
        assert await people_keys.key_files(ctx, "codeberg.org", "daniel-hart", "Codeberg", known_user=True) == ([], [], None)
    assert order[:2] == [("start", "/daniel-hart.gpg"), ("start", "/daniel-hart.keys")] or order[:2] == [("start", "/daniel-hart.keys"), ("start", "/daniel-hart.gpg")]
    with pytest.raises(SourceError):
        async with make_ctx(lambda r: httpx.Response(500)) as ctx:
            await people_keys.key_files(ctx, "codeberg.org", "daniel-hart", "Codeberg", known_user=True)
