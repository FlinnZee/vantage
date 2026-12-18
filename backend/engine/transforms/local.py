"""Sources that work entirely on this machine: Discord ID decoding and username guesses from a name."""
from __future__ import annotations

import re
import time
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone

from ..registry import Ctx, Result, SourceError, register
from ..types import Entity, TimePoint
from .people_email import without_domain

# ---------------------------------------------------------------- discord snowflakes
DISCORD_EPOCH_MS = 1420070400000  # 2015-01-01T00:00:00Z
_DISCORD_ID = re.compile(r"[0-9]{17,20}")


@dataclass(frozen=True)
class Snowflake:
    created: datetime
    worker: int
    process: int
    increment: int


def decode_snowflake(value: str, now: float | None = None) -> Snowflake:
    text = value.strip()
    if not _DISCORD_ID.fullmatch(text):
        raise SourceError("A Discord ID is 17 to 20 digits.")
    n = int(text)
    if n >= 1 << 64:
        raise SourceError("That number is too large to be a Discord ID.")
    ms = (n >> 22) + DISCORD_EPOCH_MS
    limit = ((now if now is not None else time.time()) + 86400) * 1000
    if ms > limit:
        raise SourceError("That number is not a Discord ID: its timestamp is in the future.")
    return Snowflake(
        created=datetime.fromtimestamp(ms / 1000, tz=timezone.utc),
        worker=(n & 0x3E0000) >> 17,
        process=(n & 0x1F000) >> 12,
        increment=n & 0xFFF,
    )


@register(
    "discord",
    "Discord ID decoder",
    {"discord"},
    "When the Discord account (or server, channel or message) with this ID was created, from the ID itself",
    network=False,
)
async def discord_id(entity: Entity, ctx: Ctx) -> Result:
    flake = decode_snowflake(entity.value)
    at = flake.created.strftime("%Y-%m-%dT%H:%M:%SZ")
    out = Result()
    out.annotate(
        entity,
        props={
            "created": at,
            "worker_id": str(flake.worker),
            "process_id": str(flake.process),
            "increment": str(flake.increment),
        },
        times=[TimePoint("Account created", at)],
        url=f"https://discord.com/users/{entity.value.strip()}",
    )
    return out


# ---------------------------------------------------------------- name permutations
_USERNAME = re.compile(r"[a-z0-9._-]{3,40}")
MAX_CANDIDATES = 10


def _ascii_word(word: str) -> str:
    """Strip accents and anything that is not a letter or digit: "José" -> "jose"."""
    decomposed = unicodedata.normalize("NFKD", word)
    return re.sub(r"[^a-z0-9]", "", decomposed.encode("ascii", "ignore").decode("ascii").lower())


def name_parts(full_name: str) -> tuple[str, str, str] | None:
    """(first, middle initial or "", last) in plain ASCII, or None when there is no usable first and last name."""
    words = [w for w in (_ascii_word(w) for w in full_name.split()[:6]) if w]
    if len(words) < 2:
        return None
    middle = words[1][0] if len(words) > 2 else ""
    return words[0], middle, words[-1]


def permutations(full_name: str) -> list[str]:
    parts = name_parts(full_name)
    if parts is None:
        return []
    first, middle, last = parts
    f, l = first[0], last[0]
    candidates = [
        f"{first}{last}",
        f"{first}.{last}",
        f"{first}_{last}",
        f"{f}{last}",
        f"{first}{l}",
        f"{last}{first}",
        f"{f}.{last}",
        f"{last}.{first}",
        f"{first}-{last}",
        f"{first}{middle}{last}" if middle else f"{last}{f}",
        f"{last}{f}",
    ]
    out: list[str] = []
    for c in candidates:
        if _USERNAME.fullmatch(c) and c not in out:
            out.append(c)
    return out[:MAX_CANDIDATES]


def _full_name(entity: Entity) -> str:
    if entity.type != "name":
        return entity.label
    # "Daniel Hart example.com" is a name typed with its company's domain (for email patterns)
    return without_domain(entity.value)


def _has_full_name(entity: Entity) -> bool:
    return name_parts(_full_name(entity)) is not None


@register(
    "name_permutations",
    "Name permutations",
    {"name", "person"},
    "Usernames people commonly build from a full name (guesses to check, not results)",
    network=False,
    when=_has_full_name,
)
async def name_permutations(entity: Entity, ctx: Ctx) -> Result:
    out = Result()
    for handle in permutations(_full_name(entity)):
        out.link(
            entity,
            Entity(type="username", value=handle, label=handle, confidence="unverified", method="built from the full name"),
            "name variant",
        )
    return out
