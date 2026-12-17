"""GitHub: the public profile, and the email addresses in a user's recent public commits."""
from __future__ import annotations

import re
from collections import Counter
from typing import Any
from urllib.parse import quote

from ..detect import validate
from ..hosts import domain_from_url, http_url
from ..net import Fetched
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import check_status, iso_time, read_json, text_of

API = "https://api.github.com"
SOURCE = "GitHub"
LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}")
_REPO = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
_SHA = re.compile(r"[0-9a-f]{40}")
_PATCH_FROM = re.compile(r"From: [^\n]{0,300}?<([^<>\s]{3,254})>")
HEADERS = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
MAX_EMAILS = 6
PATCH_LOOKUPS = 3


def login_of(entity: Entity) -> str | None:
    login = entity.value.strip().lstrip("@")
    return login if LOGIN.fullmatch(login) else None


def _is_login(entity: Entity) -> bool:
    return login_of(entity) is not None


def _check_github(res: Fetched) -> None:
    if res.status in (403, 429) and (res.headers.get("x-ratelimit-remaining") == "0" or res.status == 429):
        raise SourceLimited("GitHub's hourly limit for lookups without an account is used up; try again later")
    check_status(res, SOURCE)


async def _get(ctx: Ctx, path: str, params: dict[str, Any] | None = None) -> Any | None:
    res = await ctx.net.get(f"{API}{path}", params=params, headers=HEADERS)
    if res.status == 404:
        return None
    _check_github(res)
    return read_json(res, SOURCE)


def github_account(login: str, data: dict[str, Any] | None = None) -> Entity:
    data = data or {}
    url = http_url(str(data.get("html_url") or "")) or f"https://github.com/{login}"
    created = iso_time(data.get("created_at"))
    return Entity(
        type="account",
        value=url,
        label="GitHub",
        props={
            "platform": "GitHub",
            "category": "Developer",
            "username": data.get("login") or login,
            "followers": data.get("followers"),
            "public_repos": data.get("public_repos"),
            "kind": "organization" if data.get("type") == "Organization" else None,
        },
        confidence="confirmed",
        method="GitHub API",
        url=url,
        avatar=http_url(str(data.get("avatar_url") or "")),
        times=[TimePoint("GitHub account created", created)] if created else [],
    )


def profile_result(entity: Entity, data: dict[str, Any]) -> Result:
    login = str(data.get("login") or entity.value)
    out = Result()
    account = out.link(entity, github_account(login, data), "account")
    created = iso_time(data.get("created_at"))

    name = text_of(data.get("name"), 120)
    if name:
        out.link(
            account,
            Entity(
                type="org" if data.get("type") == "Organization" else "person",
                value=account.value,
                label=name,
                props={
                    "login": login,
                    "bio": text_of(data.get("bio"), 300),
                    "company": text_of(data.get("company"), 120),
                    "followers": data.get("followers"),
                    "public_repos": data.get("public_repos"),
                },
                confidence="confirmed",
                method="GitHub API",
                url=account.url,
                avatar=account.avatar,
                times=[TimePoint("GitHub account created", created)] if created else [],
            ),
            "identity",
        )

    company = text_of(data.get("company"), 120)
    if company:
        org = company.lstrip("@").strip()
        if org:
            out.link(
                account,
                Entity(type="org", value=org, label=org, confidence="confirmed", method="profile company field"),
                "works at",
            )

    location = text_of(data.get("location"), 120)
    if location:
        out.link(
            account,
            Entity(type="location", value=location, label=location, confidence="likely", method="profile location field"),
            "location",
        )

    email = text_of(data.get("email"), 254)
    if email and validate("email", email) is None:
        out.link(
            account,
            Entity(type="email", value=email.lower(), label=email.lower(), confidence="confirmed", method="public email on the GitHub profile"),
            "email",
        )

    blog = text_of(data.get("blog"), 300)
    site = domain_from_url(blog) if blog else None
    if site:
        out.link(
            account,
            Entity(type="domain", value=site, label=site, confidence="confirmed", method="profile website field", url=http_url(blog or "")),
            "website",
        )

    twitter = text_of(data.get("twitter_username"), 40)
    if twitter and re.fullmatch(r"[A-Za-z0-9_]{1,15}", twitter):
        x = out.link(
            account,
            Entity(
                type="account",
                value=f"https://x.com/{twitter}",
                label="X",
                props={"platform": "X", "category": "Social", "username": twitter},
                confidence="confirmed",
                method="linked from the GitHub profile",
                url=f"https://x.com/{twitter}",
            ),
            "linked account",
        )
        if twitter.lower() != login.lower():
            out.link(
                x,
                Entity(type="username", value=twitter, label=twitter, confidence="confirmed", method="X handle linked from GitHub"),
                "handle",
            )
    return out


@register(
    "github",
    "GitHub profile",
    {"username"},
    "Public GitHub profile: name, company, location, website, linked X account and join date",
    when=_is_login,
)
async def github_profile(entity: Entity, ctx: Ctx) -> Result:
    login = login_of(entity)
    if login is None:
        raise SourceError("That is not a valid GitHub username.")
    data = await _get(ctx, f"/users/{quote(login, safe='')}")
    if not isinstance(data, dict) or data.get("type") not in ("User", "Organization"):
        return Result()
    return profile_result(entity, data)


# ---------------------------------------------------------------- commit emails
def is_noreply(email: str) -> bool:
    return "noreply" in email.lower()


def emails_from_events(events: list[Any]) -> tuple[dict[str, dict[str, Any]], list[tuple[str, str]]]:
    """Commit author emails found in PushEvents, plus (repo, head sha) pairs for pushes without commit details."""
    found: dict[str, dict[str, Any]] = {}
    heads: list[tuple[str, str]] = []
    for ev in events:
        if not isinstance(ev, dict) or ev.get("type") != "PushEvent":
            continue
        repo = str((ev.get("repo") or {}).get("name") or "")
        payload = ev.get("payload") or {}
        commits = payload.get("commits")
        if isinstance(commits, list) and commits:
            for commit in commits:
                author = (commit or {}).get("author") or {}
                _note(found, str(author.get("email") or ""), str(author.get("name") or ""), repo)
            continue
        head = str(payload.get("head") or "")
        if _REPO.fullmatch(repo) and _SHA.fullmatch(head) and (repo, head) not in heads:
            heads.append((repo, head))
    return found, heads


def _note(found: dict[str, dict[str, Any]], email: str, name: str, repo: str) -> None:
    email = email.strip().lower()
    if not email or is_noreply(email) or validate("email", email) is not None:
        return
    entry = found.setdefault(email, {"names": Counter(), "repos": [], "count": 0})
    entry["count"] += 1
    if name:
        entry["names"][name] += 1
    if repo and repo not in entry["repos"]:
        entry["repos"].append(repo)


def email_from_patch(text: str) -> str | None:
    m = _PATCH_FROM.search(text[:4000])
    return m.group(1) if m else None


async def _patch_emails(ctx: Ctx, heads: list[tuple[str, str]], found: dict[str, dict[str, Any]]) -> None:
    """GitHub stopped listing commits in PushEvents; the .patch of the pushed head still names its author."""
    seen_repos: set[str] = set()
    for repo, sha in heads:
        if len(seen_repos) >= PATCH_LOOKUPS:
            break
        if repo in seen_repos:
            continue
        seen_repos.add(repo)
        res = await ctx.net.get(f"https://github.com/{repo}/commit/{sha}.patch", headers={"Accept": "text/plain"})
        if res.status == 429:
            raise SourceLimited("GitHub is rate limiting this machine; try again later")
        if not res.ok:
            continue
        email = email_from_patch(res.text())
        if email:
            _note(found, email, "", repo)


@register(
    "github_emails",
    "GitHub commits",
    {"username"},
    "Email addresses in the author field of the user's recent public commits",
    when=_is_login,
)
async def github_emails(entity: Entity, ctx: Ctx) -> Result:
    login = login_of(entity)
    if login is None:
        raise SourceError("That is not a valid GitHub username.")
    events = await _get(ctx, f"/users/{quote(login, safe='')}/events/public", params={"per_page": 100})
    if not isinstance(events, list) or not events:
        return Result()
    found, heads = emails_from_events(events)
    if not found and heads:
        await _patch_emails(ctx, heads, found)
    if not found:
        return Result()
    out = Result()
    account = out.link(entity, github_account(login), "account")
    ranked = sorted(found.items(), key=lambda kv: -kv[1]["count"])[:MAX_EMAILS]
    for email, info in ranked:
        names = info["names"].most_common(1)
        out.link(
            account,
            Entity(
                type="email",
                value=email,
                label=email,
                props={
                    "commit_author": names[0][0] if names else None,
                    "commits": info["count"],
                    "repositories": ", ".join(info["repos"][:5]),
                },
                confidence="confirmed",
                method="public commit metadata",
            ),
            "commit email",
        )
    return out
