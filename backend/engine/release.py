"""The latest published Vantage release, for the app's update check.

The app asks the engine rather than calling GitHub from the webview, so the check
goes through the same guarded client as the lookups and honours the proxy, user
agent and timeout the user set. Without that, every launch would tell GitHub the
user's real address even with Tor configured.
"""
from __future__ import annotations

import posixpath
from typing import Any

import httpx

from .net import BadResponse, FetchError, Net, same_site

REPO = "FlinnZee/vantage"
LATEST_URL = f"https://api.github.com/repos/{REPO}/releases/latest"
RELEASES_PAGE = f"https://github.com/{REPO}/releases"
# GitHub allows 60 unauthenticated API calls an hour per address, and the app
# checks at launch and whenever Settings is opened
CACHE_SECONDS = 600.0

UNREADABLE = "GitHub sent an answer Vantage could not read. Try again later."
RATE_LIMITED = "GitHub is limiting requests from this network. Try again in an hour."
_UNREACHABLE = {
    "timeout": "GitHub did not answer in time. Try again later.",
    "proxy": "The proxy refused the connection to GitHub. Check the proxy and try again.",
}


class ReleaseError(Exception):
    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


def _is_release_page(link: Any) -> bool:
    """True for a link under this project's releases page, judged after resolving any ../ in it."""
    if not isinstance(link, str) or not link.startswith(f"{RELEASES_PAGE}/"):
        return False
    # browsers read a backslash as a slash, so "..\\" would climb out after this check
    if "\\" in link:
        return False
    try:
        url = httpx.URL(link)
    except (httpx.InvalidURL, ValueError, UnicodeError):
        return False
    path = posixpath.normpath(url.path)
    prefix = httpx.URL(RELEASES_PAGE).path
    return url.scheme == "https" and url.host == "github.com" and path.startswith(f"{prefix}/") and "%2e" not in link.lower()


def parse_release(data: Any) -> dict[str, Any]:
    tag = data.get("tag_name") if isinstance(data, dict) else None
    if not isinstance(tag, str) or not tag.strip():
        raise ReleaseError(UNREADABLE, 502)
    tag = tag.strip()
    html_url = data.get("html_url")
    # the link is opened in the browser, so it may only lead to this project's releases
    url = html_url if _is_release_page(html_url) else RELEASES_PAGE
    notes = data.get("body")
    published = data.get("published_at")
    return {
        "version": tag.removeprefix("v"),
        "tag": tag,
        "url": url,
        "notes": notes if isinstance(notes, str) else None,
        "published_at": published if isinstance(published, str) else None,
    }


async def latest_release(net: Net) -> dict[str, Any]:
    try:
        res, data = await net.get_json(
            LATEST_URL,
            headers={"Accept": "application/vnd.github+json"},
            policy=same_site("api.github.com"),
        )
    except FetchError as exc:
        message = _UNREACHABLE.get(exc.kind, "GitHub could not be reached. Check the connection and try again.")
        if exc.kind == "network" and net.proxied:
            message = "GitHub could not be reached through the proxy. Check that the proxy is running, or clear it in Settings."
        raise ReleaseError(message, 502) from None
    except BadResponse:
        raise ReleaseError(UNREADABLE, 502) from None
    if res.status == 404:
        raise ReleaseError("No release has been published yet.", 404)
    if res.status in (403, 429):
        raise ReleaseError(RATE_LIMITED, 429)
    if res.blocked_redirect:
        raise ReleaseError(f"GitHub sent a redirect Vantage did not follow ({res.blocked_redirect}). Try again later.", 502)
    if not res.ok:
        raise ReleaseError(f"GitHub answered with status {res.status}. Try again later.", 502)
    return parse_release(data)
