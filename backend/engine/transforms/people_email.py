"""Email-shaped leads around a person: Libravatar pictures, likely company addresses built
from a name and a domain, and search links for paste sites.

- Libravatar is the open, federated counterpart of Gravatar; its central service answers
  for any address by hash, and is asked not to fall back to Gravatar.
- Email patterns turn "a name at a domain" into the addresses companies most often give
  people. They are guesses (unverified) and only made for a domain that receives mail;
  nothing is sent to the guessed addresses or their mail servers.
- Paste site search builds links to search engines limited to paste sites. Vantage does
  not open them, and never fetches a paste.
"""
from __future__ import annotations

import re
import unicodedata
from urllib.parse import quote_plus

from ..detect import validate
from ..hosts import within
from ..net import same_site
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..resolver import DnsError
from ..types import Entity
from ._util import check_status
from .email import is_disposable, is_freemail, sha256_hex, split_email

# ---------------------------------------------------------------- Libravatar
LIBRAVATAR = "https://seccdn.libravatar.org/avatar/"


def libravatar_url(email: str, size: int = 200) -> str:
    return f"{LIBRAVATAR}{sha256_hex(email)}?s={size}&gravatarproxy=n"


@register(
    "libravatar",
    "Libravatar",
    {"email"},
    "Whether the address has a picture on Libravatar, the open alternative to Gravatar",
)
async def libravatar(entity: Entity, ctx: Ctx) -> Result:
    split_email(entity.value)
    email = entity.value.strip().lower()
    # d=404: no picture is an answer, not a placeholder; gravatarproxy=n: only Libravatar's own
    res = await ctx.net.get(
        f"{LIBRAVATAR}{sha256_hex(email)}",
        params={"d": "404", "s": "200", "gravatarproxy": "n"},
        headers={"Accept": "image/*"},
        policy=same_site("libravatar.org"),
        max_bytes=64 * 1024,
    )
    if res.status == 404:
        return Result()
    if res.status == 429:
        raise SourceLimited("Libravatar is rate limiting this machine; try again later")
    check_status(res, "Libravatar")
    if not res.content_type.startswith("image/"):
        return Result()
    out = Result()
    out.annotate(entity, props={"libravatar": "yes"}, avatar=libravatar_url(email))
    return out


# ---------------------------------------------------------------- email patterns
# The local parts companies use most, most common first (first.last, then first, then
# initial and last name ...). Each guess says which pattern it came from.
PATTERNS = (
    ("first.last", "{first}.{last}"),
    ("first", "{first}"),
    ("flast", "{f}{last}"),
    ("firstlast", "{first}{last}"),
    ("f.last", "{f}.{last}"),
    ("first_last", "{first}_{last}"),
    ("firstl", "{first}{l}"),
    ("last", "{last}"),
    ("last.first", "{last}.{first}"),
    ("first-last", "{first}-{last}"),
)
_LOCAL = re.compile(r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?")
_WRAPPERS = str.maketrans({c: " " for c in "<>()[],;"})


def _ascii(word: str) -> str:
    decomposed = unicodedata.normalize("NFKD", word)
    return re.sub(r"[^a-z0-9]", "", decomposed.encode("ascii", "ignore").decode("ascii").lower())


def name_words(full_name: str) -> tuple[str, str] | None:
    """(first, last) in plain ASCII, or None without a usable first and last name."""
    words = [w for w in (_ascii(w) for w in full_name.split()[:6]) if w]
    if len(words) < 2 or not all(any(c.isalpha() for c in w) for w in (words[0], words[-1])):
        return None
    return words[0], words[-1]


def _name_and_domain(text: str) -> tuple[list[str], str] | None:
    tokens = text.translate(_WRAPPERS).split()
    if len(tokens) < 2:
        return None
    domain = tokens[-1].lstrip("@").rstrip(".").lower()
    rest = tokens[:-1]
    if rest and rest[-1].lower() in ("@", "at"):
        rest = rest[:-1]
    if validate("domain", domain) is not None or "@" in " ".join(rest):
        return None
    return rest, domain


def split_name_domain(text: str) -> tuple[str, str] | None:
    """("Daniel Hart", "example.com") from "Daniel Hart example.com", "Daniel Hart @ example.com",
    "Daniel Hart <example.com>" or "Daniel Hart, example.com"."""
    found = _name_and_domain(text)
    if found is None:
        return None
    name = " ".join(found[0])
    return (name, found[1]) if name_words(name) else None


def without_domain(text: str) -> str:
    """text without a domain typed after the name ("Ada example.com" gives "Ada")."""
    found = _name_and_domain(text)
    return " ".join(found[0]) if found else text


# Sites where people keep a profile or a blog under the site's own name. A profile's website
# field often points at one of them (a GitHub blog field holding linkedin.com/in/...), and
# addresses there would be guesses at the platform, not at the person's employer.
HOSTED_SITES = frozenset(
    """
    linkedin.com medium.com x.com twitter.com github.com github.io gitlab.com gitlab.io substack.com
    facebook.com instagram.com youtube.com youtu.be wordpress.com blogspot.com blogger.com tumblr.com
    tiktok.com reddit.com threads.net bsky.app mastodon.social t.me telegram.me discord.gg twitch.tv
    linktr.ee about.me carrd.co notion.site wixsite.com squarespace.com ghost.io hashnode.dev dev.to
    netlify.app vercel.app pages.dev herokuapp.com sites.google.com keybase.io gravatar.com
    patreon.com ko-fi.com buymeacoffee.com behance.net dribbble.com flickr.com pinterest.com
    """.split()
)


def is_hosted_site(domain: str) -> bool:
    """domain is (or is under) a site that hosts other people's profiles and blogs."""
    return any(within(domain, site) for site in HOSTED_SITES)


def _domain_prop(entity: Entity) -> str | None:
    for key in ("domain", "website", "company_domain"):
        value = (entity.props.get(key) or "").strip().lower().rstrip(".")
        if value and validate("domain", value) is None and not is_hosted_site(value):
            return value
    email = (entity.props.get("email") or "").strip().lower()
    if email and validate("email", email) is None:
        return email.split("@", 1)[1]
    return None


def name_and_domain(entity: Entity) -> tuple[str, str] | None:
    """The full name and the domain to build addresses at, when the entity has both: a name
    typed with its domain, or a person whose profile names a website or company domain."""
    if entity.type == "name":
        found = split_name_domain(entity.value)
    elif entity.type == "person":
        domain = _domain_prop(entity)
        found = (entity.label, domain) if domain and name_words(entity.label) else None
    else:
        found = None
    if found is None:
        return None
    name, domain = found
    if is_freemail(domain) or is_disposable(domain):
        return None
    return name, domain


def mx_exchange(record: str) -> str | None:
    """The mail server an MX record names ("10 mx.example.com." or just "mx.example.com"), or
    None for a null MX ("0 ." or an empty exchange)."""
    parts = record.split()
    host = (parts[-1] if parts else "").rstrip(".")
    return host or None


def guesses(full_name: str, domain: str) -> list[tuple[str, str]]:
    """(address, pattern) for each pattern, most common first."""
    words = name_words(full_name)
    if words is None:
        return []
    first, last = words
    out: list[tuple[str, str]] = []
    for pattern, template in PATTERNS:
        local = template.format(first=first, last=last, f=first[0], l=last[0])
        address = f"{local}@{domain}"
        if _LOCAL.fullmatch(local) and validate("email", address) is None and all(a != address for a, _ in out):
            out.append((address, pattern))
    return out


@register(
    "email_patterns",
    "Email patterns",
    {"name", "person"},
    "Addresses a company most often gives a person, built from a name and a domain that receives mail (guesses to check)",
    when=lambda e: name_and_domain(e) is not None,
)
async def email_patterns(entity: Entity, ctx: Ctx) -> Result:
    found = name_and_domain(entity)
    if found is None:
        raise SourceError("Type a full name and the company's domain, for example Daniel Hart example.com.")
    name, domain = found
    out = Result()
    try:
        # a null MX ("0 ." in RFC 7505, which the resolver writes as an empty exchange) says the
        # domain takes no mail at all
        mx = [m for m in await ctx.dns.query(domain, "MX") if mx_exchange(m)]
    except DnsError:
        mx = None
        out.note = f"Could not check whether {domain} receives mail"
    if mx is not None and not mx:
        out.note = f"{domain} has no mail server (no MX record, or one saying it takes no mail), so no addresses were guessed"
        return out
    for address, pattern in guesses(name, domain):
        out.link(
            entity,
            Entity(
                type="email",
                value=address,
                label=address,
                props={"pattern": pattern, "domain": domain},
                confidence="unverified",
                method="common company address pattern, not checked",
            ),
            "possible email",
        )
    return out


# ---------------------------------------------------------------- paste site search
PASTE_SITES = (
    "pastebin.com",
    "paste.ee",
    "rentry.co",
    "justpaste.it",
    "controlc.com",
    "dpaste.org",
    "pastes.io",
    "gist.github.com",
)
SEARCH_ENGINES = (
    ("Google", "https://www.google.com/search?q="),
    ("DuckDuckGo", "https://duckduckgo.com/?q="),
)


def paste_query(term: str) -> str:
    return f'"{term}" (' + " OR ".join(f"site:{site}" for site in PASTE_SITES) + ")"


def _searchable(entity: Entity) -> str | None:
    value = entity.value.strip()
    if entity.type == "email":
        return value.lower() if validate("email", value) is None else None
    value = value.lstrip("@")
    return value if validate("username", value) is None and '"' not in value else None


@register(
    "paste_search",
    "Paste site search",
    {"username", "email"},
    "Links that search paste sites for this username or address; Vantage does not open them or read any paste",
    network=False,
    when=lambda e: _searchable(e) is not None,
)
async def paste_search(entity: Entity, ctx: Ctx) -> Result:
    term = _searchable(entity)
    if term is None:
        raise SourceError("Nothing to search for.")
    query = paste_query(term)
    out = Result()
    for engine, base in SEARCH_ENGINES:
        url = base + quote_plus(query)
        out.link(
            entity,
            Entity(
                type="url",
                value=url,
                label=f"Paste sites on {engine}",
                props={"engine": engine, "query": query, "sites": ", ".join(PASTE_SITES)},
                confidence="unverified",
                method="search link, not opened by Vantage",
                url=url,
            ),
            "search",
        )
    return out
