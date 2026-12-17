"""Helpers the transforms share: status handling, JSON fetching, dates, small parsers."""
from __future__ import annotations

import email.utils
import re
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from ..net import BadResponse, Fetched
from ..registry import Ctx, SourceError, SourceLimited
from ..types import Finding

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

_COMPACT_TS = re.compile(r"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})")
_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}")
_YEAR_ONLY = re.compile(r"(19|20)\d{2}")
_EARLIEST = datetime(1980, 1, 1, tzinfo=timezone.utc)


def check_status(res: Fetched, source: str) -> None:
    """Turn a non-2xx answer into the error the run should show."""
    if res.ok:
        return
    if res.status == 429:
        raise SourceLimited(f"{source} is rate limiting this machine; try again later")
    if res.status >= 500:
        raise SourceError(f"{source} is having trouble right now (HTTP {res.status})")
    raise SourceError(f"{source} answered HTTP {res.status}")


def read_json(res: Fetched, source: str) -> Any:
    try:
        return res.json()
    except BadResponse as exc:
        raise SourceError(f"{source} sent an answer Vantage could not read ({exc})") from None


async def fetch_json(
    ctx: Ctx,
    url: str,
    source: str,
    *,
    params: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    missing: tuple[int, ...] = (404,),
) -> Any | None:
    """GET JSON. None when the status says "nothing here" (404 by default)."""
    res = await ctx.net.get(url, params=params, headers={"Accept": "application/json", **(headers or {})})
    if res.status in missing:
        return None
    check_status(res, source)
    return read_json(res, source)


def _fmt(dt: datetime) -> str | None:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt = dt.astimezone(timezone.utc)
    if dt < _EARLIEST:
        return None
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _from_number(value: float, unit: str) -> str | None:
    seconds = value / 1000.0 if unit == "ms" else value
    try:
        return _fmt(datetime.fromtimestamp(seconds, tz=timezone.utc))
    except (OverflowError, OSError, ValueError):
        return None


def iso_time(value: Any, unit: str = "s") -> str | None:
    """An ISO 8601 string (UTC, or a bare date/year) for the many date shapes sources use.

    unit applies to numbers: "s" for Unix seconds, "ms" for milliseconds.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return _from_number(float(value), unit)
    text = str(value).strip()
    if not text or len(text) > 64:
        return None
    if _YEAR_ONLY.fullmatch(text):
        return text
    if text.isascii() and text.isdigit():
        m = _COMPACT_TS.fullmatch(text)
        if m:  # Wayback's yyyymmddhhmmss
            try:
                return _fmt(datetime(*(int(g) for g in m.groups()), tzinfo=timezone.utc))
            except ValueError:
                return None
        return _from_number(float(text), unit)
    if _DATE_ONLY.fullmatch(text):
        try:
            return date.fromisoformat(text).isoformat()
        except ValueError:
            return None
    try:
        return _fmt(datetime.fromisoformat(text.replace("Z", "+00:00")))
    except ValueError:
        pass
    try:
        return _fmt(email.utils.parsedate_to_datetime(text))
    except (TypeError, ValueError, IndexError):
        return None


def dig(obj: Any, path: str) -> Any:
    """obj["a"]["b"][0]... for a dotted path like "a.b.0"; None when any step is missing."""
    cur = obj
    for part in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
        if cur is None:
            return None
    return cur


def text_of(value: Any, limit: int = 300) -> str | None:
    """A trimmed, single-line string, or None for empty / non-scalar values."""
    if value is None or isinstance(value, (dict, list)):
        return None
    text = " ".join(str(value).split())
    if not text:
        return None
    return text if len(text) <= limit else text[: limit - 1] + "…"


def finding(label: str, value: str, severity: str, source: str) -> Finding:
    return Finding(label=label, value=value, severity=severity, source=source)  # type: ignore[arg-type]


def plural(n: int, word: str, many: str | None = None) -> str:
    return f"{n} {word if n == 1 else (many or word + 's')}"


_TITLE = re.compile(r"<title[^>]{0,200}>([^<]{0,500})</title>", re.IGNORECASE)


def html_title(text: str) -> str | None:
    import html

    m = _TITLE.search(text)
    if not m:
        return None
    return text_of(html.unescape(m.group(1)), 200)
