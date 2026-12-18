"""Public profiles on Twitch, TikTok and Telegram, as each site shows them to anyone
without an account.

- Twitch: the channel page's own preview tags (name, bio, picture).
- TikTok: the documented oEmbed API for creator profiles, then the profile page's
  embedded data for the bio, counts and join date when TikTok serves it.
- Telegram: the t.me page every public username has (name, bio, picture, and whether it
  is a person, bot, group or channel), and for a public channel its newest posts from
  the t.me/s/ preview.
Nothing here logs in, solves a challenge or works around a block: a site that will not
show a profile to a plain visitor is reported as such.
"""
from __future__ import annotations

import html
import json
import re
from typing import Any
from urllib.parse import quote

from ..hosts import domain_from_url, http_url
from ..net import BadResponse, Fetched, same_site
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import (
    check_status,
    dig,
    html_tags,
    inner_html,
    iso_time,
    tag_attrs,
    text_of,
)

HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"
# a tag ends at the next ">" or, unclosed, at the next "<", so stripping tags stays linear
_TAGS = re.compile(r"<[^<>]{0,2000}>")
_BR = re.compile(r"<br\s{0,4}/?>", re.IGNORECASE)
_NAME_WORD = re.compile(r"[^\W\d_][^\W\d_'’.-]{0,40}")


def meta_tags(text: str) -> dict[str, str]:
    """property/name -> content for the page's <meta> tags (first one wins)."""
    out: dict[str, str] = {}
    for tag in html_tags(text[:300_000], "meta", limit=3000):
        attrs = tag_attrs(tag)
        key = (attrs.get("property") or attrs.get("name") or "").lower()
        content = attrs.get("content")
        if key and content is not None and key not in out:
            out[key] = content.strip()
    return out


def plain_text(fragment: str, limit: int) -> str | None:
    """Visible text of an HTML fragment, on one line."""
    return text_of(html.unescape(_TAGS.sub(" ", _BR.sub(" ", fragment))), limit)


def looks_like_name(text: str | None) -> bool:
    """Two to four words of letters: worth a person entity (a display name such as
    "ada_quill" or an emoji is not)."""
    if not text:
        return False
    words = text.split()
    return 2 <= len(words) <= 4 and all(_NAME_WORD.fullmatch(w) for w in words)


def _limited(res: Fetched, service: str) -> None:
    if res.status == 429:
        raise SourceLimited(f"{service} is rate limiting this machine; try again later")


def _count(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def social_account(platform: str, url: str, user: str, *, method: str, confidence: str = "confirmed", **props: Any) -> Entity:
    return Entity(
        type="account",
        value=url,
        label=platform,
        props={"platform": platform, "category": "Social", "username": user, **props},
        confidence=confidence,  # type: ignore[arg-type]
        method=method,
        url=url,
    )


def add_person(out: Result, account: Entity, name: str | None, platform: str) -> None:
    if looks_like_name(name):
        out.link(
            account,
            Entity(type="person", value=account.value, label=name or "", confidence="likely", method=f"{platform} display name", url=account.url, avatar=account.avatar),
            "identity",
        )


def add_website(out: Result, account: Entity, link: str | None, platform: str) -> None:
    url = http_url(link or "")
    site = domain_from_url(url) if url else None
    if site:
        out.link(account, Entity(type="domain", value=site, label=site, confidence="confirmed", method=f"link on the {platform} profile", url=url), "website")


# ---------------------------------------------------------------- Twitch
TWITCH_LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_]{2,24}")
_TWITCH_PICTURE = "jtv_user_pictures"


def twitch_login(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    return name if TWITCH_LOGIN.fullmatch(name) else None


def parse_twitch(text: str) -> tuple[str | None, str | None, str | None] | None:
    """(display name, bio, picture) from a channel page's preview tags; None when the page
    is Twitch's generic one (no such channel, or one that is gone)."""
    meta = meta_tags(text)
    title = meta.get("og:title") or meta.get("twitter:title") or ""
    picture = meta.get("og:image") or ""
    if _TWITCH_PICTURE not in picture or not title or title.strip() == "Twitch":
        return None
    name = title[: -len(" - Twitch")] if title.endswith(" - Twitch") else title
    bio = meta.get("og:description") or meta.get("description")
    return text_of(name, 80), text_of(bio, 300), http_url(picture)


@register(
    "twitch",
    "Twitch channel",
    {"username"},
    "Public Twitch channel: display name, bio and picture",
    when=lambda e: twitch_login(e) is not None,
)
async def twitch(entity: Entity, ctx: Ctx) -> Result:
    login = twitch_login(entity)
    if login is None:
        raise SourceError("A Twitch username is 3 to 25 letters, numbers or underscores.")
    res = await ctx.net.get(f"https://www.twitch.tv/{login.lower()}", headers={"Accept": HTML_ACCEPT}, policy=same_site("twitch.tv"))
    if res.status == 404 or res.blocked_redirect:
        return Result()
    _limited(res, "Twitch")
    check_status(res, "Twitch")
    parsed = parse_twitch(res.text())
    if parsed is None:
        return Result()
    name, bio, picture = parsed
    out = Result()
    # the form the WhatsMyName list reports a channel in, so both land on one node
    url = f"https://twitch.tv/{login.lower()}"
    account = social_account("Twitch", url, login, method="Twitch channel page", display_name=name, bio=bio)
    account.props["category"] = "Creative"
    account.avatar = picture
    out.link(entity, account, "account")
    add_person(out, account, name, "Twitch")
    return out


# ---------------------------------------------------------------- TikTok
TIKTOK_USER = re.compile(r"[A-Za-z0-9_.]{1,23}[A-Za-z0-9_]")
TIKTOK_OEMBED = "https://www.tiktok.com/oembed"
TIKTOK_PAGE_BYTES = 2 * 1024 * 1024
TIKTOK_DATA_IDS = ("__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE")
MAX_TIKTOK_DATA = 1_500_000


def tiktok_user(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    return name if TIKTOK_USER.fullmatch(name) else None


def embedded_data(text: str) -> tuple[str, str] | None:
    """(which layout, the JSON text) of the first <script id="..."> block TikTok keeps its page
    data in. Found with str.find only: the page is TikTok's (or whatever answered), up to 2 MB."""
    found: list[tuple[int, str, str]] = []
    for name in TIKTOK_DATA_IDS:
        pos = 0
        while True:
            at = text.find(f'id="{name}"', pos)
            if at < 0:
                break
            pos = at + 1
            tag = text.rfind("<script", max(0, at - 207), at)
            if tag < 0 or ">" in text[tag:at]:
                continue
            gt = text.find(">", at, at + len(name) + 207)
            if gt < 0:
                continue
            end = text.find("</script>", gt)
            if end < 0:
                break  # no closing tag anywhere after this one, so none after any later one either
            if end - gt - 1 <= MAX_TIKTOK_DATA:
                found.append((tag, name, text[gt + 1 : end]))
            break
    if not found:
        return None
    _, name, data = min(found)
    return name, data


def tiktok_page_data(text: str, user: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """(user, stats) from the data TikTok embeds in a profile page, either layout."""
    block = embedded_data(text)
    if block is None:
        return None
    layout, raw = block
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if layout == "SIGI_STATE":
        users = dig(data, "UserModule.users")
        stats = dig(data, "UserModule.stats")
        if not isinstance(users, dict):
            return None
        key = next((k for k in users if k.lower() == user.lower()), None)
        if key is None:
            return None
        info = users[key]
        stat = stats.get(key) if isinstance(stats, dict) else None
        return (info, stat if isinstance(stat, dict) else {}) if isinstance(info, dict) else None
    detail = dig(data, "__DEFAULT_SCOPE__.webapp.user-detail") if isinstance(data, dict) else None
    if not isinstance(detail, dict):
        scope = data.get("__DEFAULT_SCOPE__") if isinstance(data, dict) else None
        detail = scope.get("webapp.user-detail") if isinstance(scope, dict) else None
    info = dig(detail, "userInfo.user") if isinstance(detail, dict) else None
    stats = dig(detail, "userInfo.stats") if isinstance(detail, dict) else None
    if not isinstance(info, dict) or str(info.get("uniqueId") or "").lower() != user.lower():
        return None
    return info, stats if isinstance(stats, dict) else {}


def _yes(value: Any) -> str | None:
    return ("yes" if value else "no") if isinstance(value, bool) else None


@register(
    "tiktok",
    "TikTok profile",
    {"username"},
    "Public TikTok profile: display name, bio, follower and video counts, and join date when TikTok shows them",
    when=lambda e: tiktok_user(e) is not None,
)
async def tiktok(entity: Entity, ctx: Ctx) -> Result:
    user = tiktok_user(entity)
    if user is None:
        raise SourceError("A TikTok username is 2 to 24 letters, numbers, underscores or dots.")
    url = f"https://www.tiktok.com/@{user}"
    # 400 and 404 mean no such profile (or one that cannot be embedded); anything else
    # unexpected is TikTok declining to answer a visitor without an account
    refused: list[int] = []
    res = await ctx.net.get(TIKTOK_OEMBED, params={"url": url}, headers={"Accept": "application/json"}, policy=same_site("tiktok.com"))
    _limited(res, "TikTok")
    embed: dict[str, Any] | None = None
    if res.ok:
        try:
            parsed = res.json()
        except BadResponse:
            parsed = None
        if isinstance(parsed, dict) and (parsed.get("author_unique_id") or parsed.get("author_url")):
            unique = str(parsed.get("author_unique_id") or "")
            author = str(parsed.get("author_url") or "")
            if unique.lower() == user.lower() or author.lower().rstrip("/").endswith(f"/@{user.lower()}"):
                embed = parsed
    elif res.status not in (400, 404):
        refused.append(res.status)
    page = await ctx.net.get(url, headers={"Accept": HTML_ACCEPT}, policy=same_site("tiktok.com"), max_bytes=TIKTOK_PAGE_BYTES)
    _limited(page, "TikTok")
    found = tiktok_page_data(page.text(), user) if page.ok else None
    if not page.ok and page.status != 404:
        refused.append(page.status)
    if embed is None and found is None:
        if len(refused) == 2:
            raise SourceError(f"TikTok did not show the profile to a visitor without an account (HTTP {refused[-1]})")
        return Result()
    info, stats = found or ({}, {})
    unique = str(info.get("uniqueId") or (embed or {}).get("author_unique_id") or user)
    nickname = text_of(info.get("nickname") or (embed or {}).get("author_name"), 80)
    created = iso_time(info.get("createTime")) if _count(info.get("createTime")) else None
    profile = f"https://www.tiktok.com/@{unique}"
    account = social_account(
        "TikTok",
        profile,
        unique,
        method="TikTok profile page" if found else "TikTok oEmbed API",
        display_name=nickname,
        bio=text_of(info.get("signature"), 300),
        followers=_count(stats.get("followerCount")),
        following=_count(stats.get("followingCount")),
        likes=_count(stats.get("heartCount") if "heartCount" in stats else stats.get("heart")),
        videos=_count(stats.get("videoCount")),
        verified=_yes(info.get("verified")),
        private=_yes(info.get("privateAccount")),
        region=text_of(info.get("region"), 10),
    )
    avatar = info.get("avatarLarger") or info.get("avatarMedium") or (embed or {}).get("thumbnail_url")
    account.avatar = http_url(avatar) if isinstance(avatar, str) else None
    if created:
        account.times = [TimePoint("TikTok account created", created)]
    out = Result()
    out.link(entity, account, "account")
    add_person(out, account, nickname, "TikTok")
    add_website(out, account, dig(info, "bioLink.link") if isinstance(info.get("bioLink"), dict) else None, "TikTok")
    return out


# ---------------------------------------------------------------- Telegram
TELEGRAM_USER = re.compile(r"[A-Za-z][A-Za-z0-9_]{3,31}")
MAX_POSTS = 5
_TG_PHOTO = re.compile(r'<img class="tgme_page_photo_image"[^>]{0,200}src="(https://[^"]{1,500})"')
_TG_COUNT = re.compile(r"([\d][\d\s,.]{0,14})\s+(subscribers?|members?)", re.IGNORECASE)
_TG_POST = re.compile(r'<div class="tgme_widget_message [^"]{0,200}"[^>]{0,500}data-post="([A-Za-z0-9_]{4,32})/(\d{1,12})"')
_TG_TIME = re.compile(r'<time[^>]{0,200}datetime="([^"]{10,40})"')


def telegram_user(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    return name if TELEGRAM_USER.fullmatch(name) else None


_TG_FREE = ("<title>Telegram Messenger</title>", 'you can contact <a class="tgme_username_link"')


def parse_telegram(text: str, user: str) -> dict[str, Any] | None:
    """What a t.me page says about a username; None for the page every free name gets."""
    if any(marker in text for marker in _TG_FREE):
        return None
    title = inner_html(text, '<div class="tgme_page_title"', "</div>", 2000)
    name = plain_text(title[0], 120) if title else None
    if not name:
        return None
    extra_m = inner_html(text, '<div class="tgme_page_extra"', "</div>", 500)
    extra = plain_text(extra_m[0], 120) if extra_m else ""
    desc_m = inner_html(text, '<div class="tgme_page_description', "</div>", 6000)
    photo = _TG_PHOTO.search(text)
    count = _TG_COUNT.search(extra or "")
    if count:
        kind = "channel" if count.group(2).lower().startswith("subscriber") else "group"
        number = re.sub(r"[^\d]", "", count.group(1))
    else:
        kind = "bot" if user.lower().endswith("bot") else "person"
        number = ""
    return {
        "name": name,
        "bio": plain_text(desc_m[0], 300) if desc_m else None,
        "photo": http_url(html.unescape(photo.group(1))) if photo else None,
        "kind": kind,
        "count": number,
        "preview": f'href="/s/{user}"' in text or f"t.me/s/{user}" in text,
    }


def parse_posts(text: str, user: str) -> list[dict[str, Any]]:
    """The newest posts of a public channel preview (t.me/s/<name>), newest first."""
    starts = [(m.start(), m.group(1), m.group(2)) for m in _TG_POST.finditer(text)]
    posts: list[dict[str, Any]] = []
    for i, (start, channel, number) in enumerate(starts):
        if channel.lower() != user.lower():
            continue
        end = starts[i + 1][0] if i + 1 < len(starts) else len(text)
        chunk = text[start:end]
        body = inner_html(chunk, '<div class="tgme_widget_message_text', "</div>", 20000)
        when = _TG_TIME.search(chunk)
        posts.append(
            {
                "id": number,
                "channel": channel,
                "text": plain_text(body[0], 280) if body else None,
                "posted": iso_time(when.group(1)) if when else None,
            }
        )
    return list(reversed(posts))[:MAX_POSTS]


def post_entity(post: dict[str, Any], author: str) -> Entity:
    url = f"https://t.me/{post['channel']}/{post['id']}"
    excerpt = post.get("text")
    label = excerpt if excerpt and len(excerpt) <= 80 else ((excerpt[:79] + "…") if excerpt else f"Post {post['id']} on Telegram")
    return Entity(
        type="post",
        value=url,
        label=label,
        props={"platform": "Telegram", "author": author, "posted": post.get("posted"), "text": excerpt},
        confidence="confirmed",
        method="public channel preview on t.me",
        url=url,
        times=[TimePoint("Posted", post["posted"])] if post.get("posted") else [],
    )


@register(
    "telegram",
    "Telegram profile",
    {"username"},
    "Public Telegram username: name, bio and picture, whether it is a person, bot, group or channel, and a channel's newest posts",
    when=lambda e: telegram_user(e) is not None,
)
async def telegram(entity: Entity, ctx: Ctx) -> Result:
    user = telegram_user(entity)
    if user is None:
        raise SourceError("A Telegram username is 4 to 32 letters, numbers or underscores and starts with a letter.")
    url = f"https://t.me/{user}"
    res = await ctx.net.get(url, headers={"Accept": HTML_ACCEPT}, policy=same_site("t.me"))
    if res.status == 404 or res.blocked_redirect:
        return Result()
    _limited(res, "Telegram")
    check_status(res, "Telegram")
    info = parse_telegram(res.text(), user)
    if info is None:
        return Result()
    props: dict[str, Any] = {"display_name": info["name"], "bio": info["bio"], "kind": info["kind"]}
    if info["count"]:
        props["subscribers" if info["kind"] == "channel" else "members"] = info["count"]
    account = social_account("Telegram", url, user, method="Telegram's public page for the username", **props)
    account.avatar = info["photo"]
    out = Result()
    out.link(entity, account, "account")
    if info["kind"] == "person":
        add_person(out, account, info["name"], "Telegram")
    if info["kind"] == "channel" and info["preview"]:
        preview = await ctx.net.get(f"https://t.me/s/{quote(user, safe='')}", headers={"Accept": HTML_ACCEPT}, policy=same_site("t.me"))
        if preview.ok:
            for post in parse_posts(preview.text(), user):
                out.link(account, post_entity(post, info["name"]), "posted")
        elif preview.status == 429:
            out.note = "Telegram is rate limiting this machine, so the channel's posts were not read"
    return out
