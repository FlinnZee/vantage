"""Codeberg and gitea.com: public profiles on the two big public Gitea-family forges.

Both run Gitea or its fork Forgejo and answer the same keyless API: the profile
(/api/v1/users/<name>), its repositories and organisations, plus the plain-text key
lists every Gitea serves at /<name>.keys and /<name>.gpg. A name that does not exist
costs one request per forge; the rest is only asked for when the profile is there.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from ..detect import validate
from ..hosts import domain_from_url, http_url
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import check_status, iso_time, read_json, text_of, time_allowed
from .footprint import valid_username
from .github import is_noreply, org_entity, pick_repos, repo_entity
from .people_keys import key_files, link_keys

MAX_ORGS = 20
BUDGET = 4.0  # the source's budget, as a multiple of the request timeout


@dataclass(frozen=True)
class Forge:
    name: str
    host: str


FORGES = (Forge("Codeberg", "codeberg.org"), Forge("Gitea", "gitea.com"))


def forge_user(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    if not valid_username(name) or name[0] in "-._" or name[-1] in "-._":
        return None
    return name


async def _get(ctx: Ctx, forge: Forge, path: str, params: dict[str, Any] | None = None) -> Any | None:
    res = await ctx.net.get(f"https://{forge.host}/api/v1{path}", params=params, headers={"Accept": "application/json"})
    if res.status == 404:
        return None
    if res.status == 429:
        raise SourceLimited(f"{forge.name} is rate limiting this machine; try again later")
    check_status(res, forge.name)
    return read_json(res, forge.name)


def forge_account(forge: Forge, login: str, data: dict[str, Any]) -> Entity:
    url = f"https://{forge.host}/{login}"
    created = iso_time(data.get("created"))
    return Entity(
        type="account",
        value=url,
        label=forge.name,
        props={
            "platform": forge.name,
            "category": "Developer",
            "username": login,
            "followers": data.get("followers_count"),
            "bio": text_of(data.get("description"), 300),
        },
        confidence="confirmed",
        method=f"{forge.name} API",
        url=url,
        avatar=http_url(str(data.get("avatar_url") or "")),
        times=[TimePoint(f"{forge.name} account created", created)] if created else [],
    )


def profile_entities(out: Result, forge: Forge, account: Entity, data: dict[str, Any]) -> None:
    login = str(account.props.get("username") or "")
    name = text_of(data.get("full_name"), 120)
    if name and name.lower() != login.lower():
        out.link(
            account,
            Entity(
                type="person",
                value=account.value,
                label=name,
                props={"login": login, "bio": text_of(data.get("description"), 300)},
                confidence="confirmed",
                method=f"{forge.name} profile name",
                url=account.url,
                avatar=account.avatar,
            ),
            "identity",
        )
    location = text_of(data.get("location"), 120)
    if location:
        out.link(account, Entity(type="location", value=location, label=location, confidence="likely", method=f"{forge.name} profile location"), "location")
    website = text_of(data.get("website"), 300)
    site = domain_from_url(website) if website else None
    if site:
        out.link(
            account,
            Entity(type="domain", value=site, label=site, confidence="confirmed", method="profile website field", url=http_url(website or "")),
            "website",
        )
    email = (text_of(data.get("email"), 254) or "").lower()
    if email and validate("email", email) is None and not is_noreply(email):
        out.link(account, Entity(type="email", value=email, label=email, confidence="confirmed", method=f"public email on the {forge.name} profile"), "email")


def repo_entities(out: Result, forge: Forge, account: Entity, rows: Any) -> int:
    shown = pick_repos(rows if isinstance(rows, list) else [], newest="updated_at")
    for row in shown:
        owner = str((row.get("owner") or {}).get("login") or "") if isinstance(row.get("owner"), dict) else ""
        name = str(row.get("name") or "")
        if not owner or not name or not valid_username(owner):
            continue
        repo = repo_entity(
            forge.name,
            str(row.get("html_url") or f"https://{forge.host}/{owner}/{name}"),
            owner=owner,
            name=name,
            description=row.get("description"),
            language=row.get("language"),
            stars=row.get("stars_count"),
            forks=row.get("forks_count"),
            created=row.get("created_at"),
            updated=row.get("updated_at"),
            fork=row.get("fork"),
            archived=row.get("archived"),
            method=f"{forge.name} API",
        )
        if repo is not None and repo.value.startswith(f"https://{forge.host}/"):
            out.link(account, repo, "owns")
    return len(shown)


def org_entities(out: Result, forge: Forge, account: Entity, rows: Any) -> None:
    for row in (rows if isinstance(rows, list) else [])[:MAX_ORGS]:
        if not isinstance(row, dict):
            continue
        login = str(row.get("username") or row.get("name") or "")
        if not valid_username(login):
            continue
        url = f"https://{forge.host}/{login}"
        # keyed by the forge URL: the same short name on another forge is not the same organisation
        org = org_entity(
            forge.name,
            login,
            value=url,
            url=url,
            avatar=row.get("avatar_url"),
            description=row.get("description"),
            name=row.get("full_name"),
            method=f"public organisation membership on {forge.name}",
        )
        out.link(account, org, "member of")


async def look_up(ctx: Ctx, forge: Forge, entity: Entity, user: str, out: Result, notes: list[str]) -> None:
    """Everything one forge shows about user, added to out as it arrives (so a forge that runs
    out of time keeps what it had), with notes on what could not be read."""
    path = f"/users/{quote(user, safe='')}"
    data = await _get(ctx, forge, path)
    if not isinstance(data, dict) or not data.get("login"):
        return
    login = str(data["login"])
    account = out.link(entity, forge_account(forge, login, data), "account")
    profile_entities(out, forge, account, data)
    repos, orgs, keys = await asyncio.gather(
        _get(ctx, forge, f"{path}/repos", params={"limit": 30}),
        _get(ctx, forge, f"{path}/orgs", params={"limit": 50}),
        key_files(ctx, forge.host, login, forge.name, known_user=True),
        return_exceptions=True,
    )
    for part, label in ((repos, "repositories"), (orgs, "organisations"), (keys, "keys")):
        if isinstance(part, SourceLimited):
            raise part
        if isinstance(part, BaseException):
            if not isinstance(part, Exception):
                raise part
            notes.append(f"{forge.name} {label} could not be read")
    if not isinstance(repos, BaseException):
        repo_entities(out, forge, account, repos)
    if not isinstance(orgs, BaseException):
        org_entities(out, forge, account, orgs)
    if isinstance(keys, tuple):
        ssh, pgp, note = keys
        link_keys(out, account, ssh, pgp, platform=forge.name)
        if note:
            notes.append(note)


@register(
    "forges",
    "Codeberg and Gitea",
    {"username"},
    "Public profiles on Codeberg and gitea.com: name, location, website, repositories, organisations and keys",
    when=lambda e: forge_user(e) is not None,
    budget=BUDGET,
)
async def forges(entity: Entity, ctx: Ctx) -> Result:
    user = forge_user(entity)
    if user is None:
        raise SourceError("That is not a valid Codeberg or Gitea username.")
    # each forge gets the source's time less a margin, so one that hangs cannot cost the other's answers
    allowed = time_allowed(ctx, BUDGET) * 0.85 - 1.0
    parts = [(Result(), []) for _ in FORGES]

    async def one(forge: Forge, part: Result, part_notes: list[str]) -> None:
        try:
            await asyncio.wait_for(look_up(ctx, forge, entity, user, part, part_notes), timeout=allowed)
        except asyncio.TimeoutError:
            raise SourceError(f"{forge.name} did not answer in time") from None

    answers = await asyncio.gather(*(one(f, *p) for f, p in zip(FORGES, parts, strict=True)), return_exceptions=True)
    out = Result()
    notes: list[str] = []
    failures: list[BaseException] = []
    for forge, (part, part_notes), answer in zip(FORGES, parts, answers, strict=True):
        if isinstance(answer, BaseException) and not isinstance(answer, Exception):
            raise answer
        out.entities += part.entities
        out.edges += part.edges
        notes += part_notes
        if isinstance(answer, BaseException):
            failures.append(answer)
            notes.append(f"{forge.name}: {answer}" if not str(answer).startswith(forge.name) else str(answer))
    if len(failures) == len(FORGES) and not out.entities:
        limited = [f for f in failures if isinstance(f, SourceLimited)]
        raise limited[0] if limited else SourceError("; ".join(notes))
    if notes:
        out.note = "; ".join(notes)
    return out
