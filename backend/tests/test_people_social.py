"""Twitch, TikTok and Telegram profiles against canned pages. Offline; every profile is fictional."""
import json

import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes

from engine.registry import REGISTRY, SourceError, SourceLimited
from engine.transforms import people_social as ps


def page(body: str, status: int = 200) -> httpx.Response:
    return httpx.Response(status, text=body, headers={"content-type": "text/html; charset=utf-8"})


# ---------------------------------------------------------------- Twitch
TWITCH_CHANNEL = """<html><head>
<meta property="og:title" content="Ada Quill - Twitch">
<meta property="og:description" content="Live note taking &amp; quiet streams">
<meta property="og:image" content="https://static-cdn.jtvnw.net/jtv_user_pictures/ada-profile_image-300x300.png">
</head><body></body></html>"""
TWITCH_GENERIC = """<html><head>
<meta property="og:title" content="Twitch">
<meta property="og:description" content="Twitch is the world's leading video platform">
<meta property="og:image" content="https://static.twitchcdn.net/assets/favicon-32.png">
</head></html>"""


async def test_twitch_channel():
    async with make_ctx(routes({"www.twitch.tv/ada_quill": page(TWITCH_CHANNEL)})) as ctx:
        result = await ps.twitch(ent("username", "Ada_Quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://twitch.tv/ada_quill" and account.label == "Twitch"
    assert account.props["display_name"] == "Ada Quill" and account.props["bio"] == "Live note taking & quiet streams"
    assert account.avatar.startswith("https://static-cdn.jtvnw.net/jtv_user_pictures/")
    assert account.confidence == "confirmed"
    assert by_type(result.entities, "person")[0].confidence == "likely"


async def test_twitch_generic_page_and_limits():
    async with make_ctx(routes({"www.twitch.tv/ada_quill": page(TWITCH_GENERIC)})) as ctx:
        assert (await ps.twitch(ent("username", "ada_quill"), ctx)).entities == []
    async with make_ctx(lambda r: httpx.Response(429)) as ctx:
        with pytest.raises(SourceLimited):
            await ps.twitch(ent("username", "ada_quill"), ctx)
    assert not REGISTRY["twitch"].applies_to(ent("username", "ada.quill"))


# ---------------------------------------------------------------- TikTok
OEMBED = {
    "version": "1.0",
    "type": "rich",
    "author_url": "https://www.tiktok.com/@ada.quill",
    "author_name": "Ada Quill",
    "author_unique_id": "ada.quill",
    "provider_name": "TikTok",
}
UNIVERSAL = {
    "__DEFAULT_SCOPE__": {
        "webapp.user-detail": {
            "statusCode": 0,
            "userInfo": {
                "user": {
                    "id": "1",
                    "uniqueId": "ada.quill",
                    "nickname": "Ada Quill",
                    "signature": "Notes in sixty seconds",
                    "avatarLarger": "https://p16-sign.tiktokcdn.com/ada.jpeg",
                    "verified": False,
                    "privateAccount": False,
                    "createTime": 1600000000,
                    "bioLink": {"link": "https://notes.example.com"},
                },
                "stats": {"followerCount": 120, "followingCount": 8, "heartCount": 900, "videoCount": 14},
            },
        }
    }
}


def tiktok_page(data) -> httpx.Response:
    script = json.dumps(data).replace("</", "<\\/")
    return page(f'<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{script}</script></body></html>')


async def test_tiktok_profile_from_oembed_and_page():
    seen = []

    def handler(request):
        seen.append(str(request.url))
        if request.url.path == "/oembed":
            assert request.url.params["url"] == "https://www.tiktok.com/@ada.quill"
            return json_response(OEMBED)
        return tiktok_page(UNIVERSAL)

    async with make_ctx(handler) as ctx:
        result = await ps.tiktok(ent("username", "ada.quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://www.tiktok.com/@ada.quill" and account.method == "TikTok profile page"
    assert account.props["followers"] == "120" and account.props["videos"] == "14" and account.props["likes"] == "900"
    assert account.props["bio"] == "Notes in sixty seconds" and account.props["verified"] == "no"
    assert account.times[0].label == "TikTok account created" and account.times[0].at == "2020-09-13T12:26:40Z"
    assert by_type(result.entities, "domain")[0].value == "notes.example.com"
    assert len(seen) == 2


async def test_tiktok_oembed_alone_is_enough():
    def handler(request):
        if request.url.path == "/oembed":
            return json_response(OEMBED)
        return page("<html><body>Please wait...</body></html>")

    async with make_ctx(handler) as ctx:
        result = await ps.tiktok(ent("username", "ada.quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.method == "TikTok oEmbed API" and account.props["display_name"] == "Ada Quill"


async def test_tiktok_missing_user_and_older_page_layout():
    missing = {"__DEFAULT_SCOPE__": {"webapp.user-detail": {"statusCode": 10221}}}

    def handler(request):
        if request.url.path == "/oembed":
            return json_response({"code": 400, "message": "Something went wrong"}, 400)
        return tiktok_page(missing)

    async with make_ctx(handler) as ctx:
        result = await ps.tiktok(ent("username", "nobody.here"), ctx)
    assert result.entities == [] and result.note is None

    sigi = {"UserModule": {"users": {"ada.quill": {"uniqueId": "ada.quill", "nickname": "ada"}}, "stats": {"ada.quill": {"followerCount": 3}}}}

    def old_layout(request):
        if request.url.path == "/oembed":
            return httpx.Response(400)
        script = json.dumps(sigi)
        return page(f'<script id="SIGI_STATE" type="application/json">{script}</script>')

    async with make_ctx(old_layout) as ctx:
        result = await ps.tiktok(ent("username", "ada.quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.props["followers"] == "3" and by_type(result.entities, "person") == []


async def test_tiktok_refusing_both_requests_is_an_error():
    async with make_ctx(lambda r: httpx.Response(403)) as ctx:
        with pytest.raises(SourceError, match="HTTP 403"):
            await ps.tiktok(ent("username", "ada.quill"), ctx)
    assert ps.tiktok_user(ent("username", "ada.")) is None
    assert ps.tiktok_user(ent("username", "a" * 25)) is None


# ---------------------------------------------------------------- Telegram
TG_PERSON = """<html><head><title>Telegram: Contact @ada_quill</title></head><body>
<div class="tgme_page">
<div class="tgme_page_photo"><img class="tgme_page_photo_image" src="https://cdn4.telesco.pe/file/ada.jpg"></div>
<div class="tgme_page_title" dir="auto"><span dir="auto">Ada Quill</span></div>
<div class="tgme_page_extra">@ada_quill</div>
<div class="tgme_page_description" dir="auto">Notes &amp; maps<br/>Lisbon</div>
</div></body></html>"""
TG_FREE = """<html><head><title>Telegram Messenger</title></head><body>
<div class="tgme_page_description">If you have <strong>Telegram</strong>, you can contact <a class="tgme_username_link" href="tg://resolve?domain=nobody_here">@nobody_here</a> right away.</div>
</body></html>"""
TG_CHANNEL = """<html><head><title>Telegram: View @quill_notes</title></head><body>
<div class="tgme_page_title" dir="auto"><span dir="auto">Quill Notes</span></div>
<div class="tgme_page_extra">1 204 subscribers</div>
<div class="tgme_page_description" dir="auto">Daily notes</div>
<a class="tgme_action_button_new" href="/s/quill_notes">Preview channel</a>
</body></html>"""


def tg_post(number: int, text: str, when: str) -> str:
    return (
        f'<div class="tgme_widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="quill_notes/{number}">'
        f'<div class="tgme_widget_message_text js-message_text" dir="auto">{text}</div>'
        f'<a class="tgme_widget_message_date" href="https://t.me/quill_notes/{number}"><time datetime="{when}" class="time">12:00</time></a></div></div>'
    )


TG_PREVIEW = "<html><body>" + "".join(tg_post(n, f"Note number {n} <b>bold</b>", f"2026-0{n}-01T12:00:00+00:00") for n in range(1, 8)) + "</body></html>"


async def test_telegram_person():
    async with make_ctx(routes({"t.me/ada_quill": page(TG_PERSON)})) as ctx:
        result = await ps.telegram(ent("username", "ada_quill"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.value == "https://t.me/ada_quill" and account.props["kind"] == "person"
    assert account.props["display_name"] == "Ada Quill" and account.props["bio"] == "Notes & maps Lisbon"
    assert account.avatar == "https://cdn4.telesco.pe/file/ada.jpg"
    assert by_type(result.entities, "person")[0].label == "Ada Quill"


async def test_telegram_free_name_is_empty():
    async with make_ctx(routes({"t.me/nobody_here": page(TG_FREE)})) as ctx:
        assert (await ps.telegram(ent("username", "nobody_here"), ctx)).entities == []


async def test_telegram_channel_and_its_newest_posts():
    table = {"t.me/quill_notes": page(TG_CHANNEL), "t.me/s/quill_notes": page(TG_PREVIEW)}
    async with make_ctx(routes(table)) as ctx:
        result = await ps.telegram(ent("username", "quill_notes"), ctx)
    (account,) = by_type(result.entities, "account")
    assert account.props["kind"] == "channel" and account.props["subscribers"] == "1204"
    assert by_type(result.entities, "person") == []
    posts = by_type(result.entities, "post")
    assert [p.value for p in posts] == [f"https://t.me/quill_notes/{n}" for n in (7, 6, 5, 4, 3)]
    newest = posts[0]
    assert newest.label == "Note number 7 bold" and newest.props["text"] == "Note number 7 bold"
    assert newest.props["platform"] == "Telegram" and newest.props["author"] == "Quill Notes"
    assert newest.times[0].label == "Posted" and newest.times[0].at == "2026-07-01T12:00:00Z"
    assert {e.label for e in result.edges} == {"account", "posted"}


def test_meta_and_name_helpers():
    assert ps.meta_tags('<meta content="x" property="og:title"><meta name=\'description\' content=\'y\'>') == {"og:title": "x", "description": "y"}
    assert ps.looks_like_name("Ada Quill") and not ps.looks_like_name("ada_quill") and not ps.looks_like_name("Ada")
    assert ps.telegram_user(ent("username", "1ada")) is None and ps.telegram_user(ent("username", "ada")) is None
