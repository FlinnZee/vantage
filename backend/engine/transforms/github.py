"""GitHub: the public profile, the email addresses in a user's recent public commits, and
the user's public repositories and organisations."""
from __future__ import annotations

import re
from collections import Counter
from typing import Any
from urllib.parse import quote, urlsplit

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


EVENTS_MAX_BYTES = 6 * 1024 * 1024


async def _get(ctx: Ctx, path: str, params: dict[str, Any] | None = None, max_bytes: int | None = None) -> Any | None:
    extra = {"max_bytes": max_bytes} if max_bytes else {}
    res = await ctx.net.get(f"{API}{path}", params=params, headers=HEADERS, **extra)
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
                    "website": domain_from_url(text_of(data.get("blog"), 300) or ""),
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
        if company.startswith("@") and LOGIN.fullmatch(org):
            # "@login" names a GitHub organisation: keyed by its page, like its own profile and
            # memberships, so it never merges with an unrelated org of the same name
            page = f"https://github.com/{org}"
            out.link(
                account,
                Entity(type="org", value=page, label=org, props={"platform": "GitHub", "login": org}, confidence="confirmed", method="profile company field", url=page),
                "works at",
            )
        elif org:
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
    # 100 events of a busy account (push payloads with their commits) run past the default cap
    events = await _get(ctx, f"/users/{quote(login, safe='')}/events/public", params={"per_page": 100}, max_bytes=EVENTS_MAX_BYTES)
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


# ---------------------------------------------------------------- repositories and organisations
MAX_REPOS = 20
REPO_PAGE = 30
_REPO_NAME = re.compile(r"[A-Za-z0-9_.-]{1,100}")


def repo_url(url: str) -> str | None:
    """The repository's https URL as the repo type's value: host and path lowercased, no
    trailing slash or .git (https://github.com/ada-quill/notes)."""
    link = http_url(url)
    if not link or not link.startswith("https://"):
        return None
    parts = urlsplit(link)
    path = parts.path.rstrip("/")
    if path.lower().endswith(".git"):
        path = path[:-4]
    segments = [p for p in path.split("/") if p]
    if len(segments) < 2:
        return None
    return f"https://{(parts.hostname or '').lower()}/{'/'.join(segments).lower()}"


def yes_no(value: Any) -> str | None:
    return ("yes" if value else "no") if isinstance(value, bool) else None


def repo_entity(
    platform: str,
    url: str,
    *,
    owner: str,
    name: str,
    description: Any = None,
    language: Any = None,
    stars: Any = None,
    forks: Any = None,
    created: Any = None,
    updated: Any = None,
    fork: Any = None,
    archived: Any = None,
    method: str,
) -> Entity | None:
    """A repo entity (see the repo type in CONTRACTS_2_1.md); None when url is not a repository URL."""
    value = repo_url(url)
    if value is None:
        return None
    created_at, updated_at = iso_time(created), iso_time(updated)
    times = []
    if created_at:
        times.append(TimePoint("Repository created", created_at))
    if updated_at:
        times.append(TimePoint("Last push", updated_at))
    return Entity(
        type="repo",
        value=value,
        label=f"{owner}/{name}",
        props={
            "platform": platform,
            "owner": owner,
            "name": name,
            "description": text_of(description, 300),
            "language": text_of(language, 40),
            "stars": stars if isinstance(stars, int) and not isinstance(stars, bool) else None,
            "forks": forks if isinstance(forks, int) and not isinstance(forks, bool) else None,
            "created": created_at,
            "updated": updated_at,
            "fork": yes_no(fork),
            "archived": yes_no(archived),
        },
        confidence="confirmed",
        method=method,
        url=value,
        times=times,
    )


def pick_repos(rows: list[Any], newest: str = "pushed_at") -> list[dict[str, Any]]:
    """The repositories worth showing: the user's own work first (newest push first), forks after."""
    repos = [r for r in rows if isinstance(r, dict)]
    repos.sort(key=lambda r: str(r.get(newest) or r.get("updated_at") or ""), reverse=True)
    own = [r for r in repos if not r.get("fork")]
    forks = [r for r in repos if r.get("fork")]
    return (own + forks)[:MAX_REPOS]


def github_repo(row: dict[str, Any]) -> Entity | None:
    owner = str((row.get("owner") or {}).get("login") or "")
    name = str(row.get("name") or "")
    if not LOGIN.fullmatch(owner) or not _REPO_NAME.fullmatch(name):
        return None
    return repo_entity(
        "GitHub",
        str(row.get("html_url") or f"https://github.com/{owner}/{name}"),
        owner=owner,
        name=name,
        description=row.get("description"),
        language=row.get("language"),
        stars=row.get("stargazers_count"),
        forks=row.get("forks_count"),
        created=row.get("created_at"),
        updated=row.get("pushed_at"),
        fork=row.get("fork"),
        archived=row.get("archived"),
        method="GitHub API",
    )


def org_entity(
    platform: str,
    login: str,
    *,
    url: str,
    method: str,
    value: str | None = None,
    avatar: Any = None,
    description: Any = None,
    name: Any = None,
) -> Entity:
    """An organisation the user belongs to, keyed by value (its page on the platform, so it meets
    the org's own profile and a GitHub profile's "@login" company field, and never an unrelated
    org of the same name), or by login when no value is given."""
    return Entity(
        type="org",
        value=value or login,
        label=text_of(name, 120) or login,
        props={"platform": platform, "login": login, "description": text_of(description, 300)},
        confidence="confirmed",
        method=method,
        url=url,
        avatar=http_url(str(avatar or "")),
    )


@register(
    "github_repos",
    "GitHub repositories",
    {"username"},
    "Public repositories the user owns and the organisations they show on their GitHub profile",
    when=_is_login,
)
async def github_repos(entity: Entity, ctx: Ctx) -> Result:
    login = login_of(entity)
    if login is None:
        raise SourceError("That is not a valid GitHub username.")
    path = f"/users/{quote(login, safe='')}"
    # newest push first; a repository listing is ~6 KB each, so one page of 30 stays well
    # under the size cap
    rows = await _get(ctx, f"{path}/repos", params={"type": "owner", "sort": "pushed", "per_page": REPO_PAGE})
    if rows is None:  # no such user
        return Result()
    orgs = await _get(ctx, f"{path}/orgs", params={"per_page": 100})
    out = Result()
    account = out.link(entity, github_account(login), "account")
    shown = pick_repos(rows if isinstance(rows, list) else [])
    for row in shown:
        repo = github_repo(row)
        if repo is not None:
            out.link(account, repo, "owns")
    for row in orgs if isinstance(orgs, list) else []:
        org_login = str((row or {}).get("login") or "") if isinstance(row, dict) else ""
        if not LOGIN.fullmatch(org_login):
            continue
        out.link(
            account,
            org_entity(
                "GitHub",
                org_login,
                url=f"https://github.com/{org_login}",
                value=f"https://github.com/{org_login}",
                avatar=row.get("avatar_url"),
                description=row.get("description"),
                method="public organisation membership on GitHub",
            ),
            "member of",
        )
    if len(out.entities) == 1:  # the account alone says nothing the profile source does not
        return Result()
    if isinstance(rows, list) and len(rows) > len(shown):
        out.note = f"Showing the {len(shown)} most recently pushed repositories"
    return out
