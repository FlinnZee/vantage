"""Email address sources: recon (Gravatar avatar, mail servers, username guess), Gravatar profile,
breach index and the disposable-domain check."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
import weakref
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote, unquote, urlsplit

from ..hosts import host_of, http_url, registrable_domain
from ..net import BadResponse, FetchError, Net
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..resolver import DnsError
from ..types import Entity, TimePoint
from ._util import DATA_DIR, dig, fetch_json, finding, iso_time, read_json, text_of

log = logging.getLogger("vantage.email")

FREEMAIL = frozenset(
    """
    gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com ymail.com rocketmail.com
    icloud.com me.com mac.com aol.com proton.me protonmail.com protonmail.ch pm.me gmx.com gmx.de gmx.net
    web.de yandex.com yandex.ru ya.ru mail.ru inbox.ru list.ru bk.ru rambler.ru zoho.com zohomail.com
    tutanota.com tuta.io tutamail.com fastmail.com hey.com qq.com 163.com 126.com sina.com naver.com
    daum.net hanmail.net rediffmail.com seznam.cz libero.it laposte.net orange.fr free.fr t-online.de
    btinternet.com comcast.net verizon.net att.net sbcglobal.net cox.net
    """.split()
)

# local parts that name a role or a mailbox, not a person
_ROLE_LOCALS = frozenset(
    "admin administrator contact info hello hi support help sales billing office mail email noreply no-reply "
    "postmaster webmaster abuse security team jobs careers press marketing hr test user".split()
)
_USERNAME = re.compile(r"[A-Za-z0-9._-]{3,40}")

_PROVIDERS = (
    ("google", "Google Workspace"),
    ("outlook", "Microsoft 365"),
    ("microsoft", "Microsoft 365"),
    ("zoho", "Zoho Mail"),
    ("protonmail", "Proton Mail"),
    ("proton.ch", "Proton Mail"),
    ("icloud", "iCloud Mail"),
    ("yahoodns", "Yahoo Mail"),
    ("secureserver", "GoDaddy Email"),
    ("pphosted", "Proofpoint"),
    ("mimecast", "Mimecast"),
    ("messagelabs", "Broadcom Email Security"),
    ("barracuda", "Barracuda"),
    ("messagingengine", "Fastmail"),
    ("mailgun", "Mailgun"),
    ("sendgrid", "SendGrid"),
    ("awsapps", "Amazon WorkMail"),
    ("amazonses", "Amazon SES"),
    ("yandex", "Yandex Mail"),
    ("migadu", "Migadu"),
    ("improvmx", "ImprovMX"),
    ("forwardemail", "Forward Email"),
    ("mxroute", "MXroute"),
    ("ovh", "OVH Mail"),
    ("ionos", "IONOS Mail"),
    ("hostinger", "Hostinger Mail"),
    ("privateemail", "Namecheap Private Email"),
    ("titan.email", "Titan Mail"),
    ("tutanota", "Tuta Mail"),
)


def split_email(value: str) -> tuple[str, str]:
    email = value.strip().lower()
    if email.count("@") != 1:
        raise SourceError("That is not an email address.")
    local, domain = email.split("@")
    return local, domain


def is_freemail(domain: str) -> bool:
    return domain.lower() in FREEMAIL


def mail_provider(mx_hosts: list[str]) -> str | None:
    joined = " ".join(mx_hosts).lower()
    for key, name in _PROVIDERS:
        if key in joined:
            return name
    return None


def mail_host_entity(mx_hosts: list[str]) -> Entity:
    provider = mail_provider(mx_hosts)
    value = provider or registrable_domain(mx_hosts[0])
    return Entity(
        type="org",
        value=value,
        label=value,
        props={"mail_servers": ", ".join(mx_hosts[:4]), "role": "mail provider"},
        confidence="confirmed",
        method="MX record",
    )


def username_guess(local: str) -> str | None:
    handle = local.split("+", 1)[0]
    if not _USERNAME.fullmatch(handle) or handle.lower() in _ROLE_LOCALS or not re.search(r"[a-z]", handle):
        return None
    return handle


def sha256_hex(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()


def md5_hex(email: str) -> str:
    return hashlib.md5(email.strip().lower().encode("utf-8"), usedforsecurity=False).hexdigest()


# ---------------------------------------------------------------- email recon
@register(
    "email",
    "Email recon",
    {"email"},
    "Gravatar avatar, the domain's mail servers and a username guessed from the address",
)
async def email_recon(entity: Entity, ctx: Ctx) -> Result:
    local, domain = split_email(entity.value)
    out = Result()
    notes: list[str] = []

    digest = sha256_hex(entity.value)
    try:
        res = await ctx.net.get(f"https://www.gravatar.com/avatar/{digest}", params={"d": "404", "s": "200"})
        if res.status == 200:
            out.annotate(
                entity,
                props={"gravatar": "yes"},
                avatar=f"https://www.gravatar.com/avatar/{digest}?s=200",
            )
        elif res.status != 404:
            notes.append(f"Gravatar answered HTTP {res.status}")
    except FetchError as exc:
        notes.append(f"Gravatar check failed: {exc}")

    if is_freemail(domain):
        out.annotate(entity, props={"mail_provider": f"{domain} (free mail service)"})
    else:
        out.link(
            entity,
            Entity(type="domain", value=domain, label=domain, confidence="confirmed", method="domain of the email address"),
            "domain",
        )
        try:
            mx = await ctx.dns.query(domain, "MX")
        except DnsError as exc:
            mx = None
            notes.append(str(exc))
        if mx:
            out.link(entity, mail_host_entity(mx), "mail host")
        elif mx is not None:
            out.annotate(
                entity,
                findings=[
                    finding(
                        "No mail server",
                        f"{domain} has no MX record, so this address probably cannot receive mail",
                        "medium",
                        "Email recon",
                    )
                ],
            )

    handle = username_guess(local)
    if handle:
        out.link(
            entity,
            Entity(type="username", value=handle, label=handle, confidence="unverified", method="local part of the email address"),
            "handle",
        )
    if notes:
        out.note = "; ".join(notes)
    return out


# ---------------------------------------------------------------- gravatar profile
# hosts whose profile URLs carry a username that is worth searching on its own
_HANDLE_HOSTS = {
    "github.com": "GitHub",
    "gitlab.com": "GitLab",
    "twitter.com": "X",
    "x.com": "X",
    "instagram.com": "Instagram",
    "tiktok.com": "TikTok",
    "reddit.com": "Reddit",
    "twitch.tv": "Twitch",
    "medium.com": "Medium",
    "youtube.com": "YouTube",
    "keybase.io": "Keybase",
}
_SKIP_SEGMENTS = frozenset({"user", "u", "users", "c", "channel"})


def handle_from_url(url: str) -> str | None:
    host = host_of(url)
    if not host:
        return None
    base = host[4:] if host.startswith("www.") else host
    if base not in _HANDLE_HOSTS:
        return None
    segments = [s for s in unquote(urlsplit(url).path).split("/") if s]
    while segments and segments[0].lower() in _SKIP_SEGMENTS:
        segments.pop(0)
    if not segments:
        return None
    handle = segments[0].lstrip("@")
    return handle if _USERNAME.fullmatch(handle) or re.fullmatch(r"[A-Za-z0-9_]{1,2}", handle) else None


@dataclass
class LinkedAccount:
    label: str
    url: str
    username: str | None
    verified: bool


@dataclass
class GravatarProfile:
    profile_url: str
    display_name: str | None = None
    avatar_url: str | None = None
    location: str | None = None
    about: str | None = None
    job_title: str | None = None
    company: str | None = None
    accounts: list[LinkedAccount] = field(default_factory=list)
    links: list[tuple[str, str]] = field(default_factory=list)


def parse_v3(data: dict[str, Any]) -> GravatarProfile | None:
    url = http_url(str(data.get("profile_url") or ""))
    if not url:
        return None
    profile = GravatarProfile(
        profile_url=url,
        display_name=text_of(data.get("display_name"), 120),
        avatar_url=http_url(str(data.get("avatar_url") or "")),
        location=text_of(data.get("location"), 120),
        about=text_of(data.get("description"), 300),
        job_title=text_of(data.get("job_title"), 120),
        company=text_of(data.get("company"), 120),
    )
    for acc in data.get("verified_accounts") or []:
        if not isinstance(acc, dict) or acc.get("is_hidden"):
            continue
        link = http_url(str(acc.get("url") or ""))
        if link:
            label = text_of(acc.get("service_label"), 60) or (host_of(link) or "Account")
            profile.accounts.append(LinkedAccount(label, link, handle_from_url(link), True))
    for item in data.get("links") or []:
        if isinstance(item, dict):
            link = http_url(str(item.get("url") or ""))
            if link:
                profile.links.append((text_of(item.get("label"), 80) or link, link))
    return profile


def parse_legacy(data: dict[str, Any]) -> GravatarProfile | None:
    entry = dig(data, "entry.0")
    if not isinstance(entry, dict):
        return None
    url = http_url(str(entry.get("profileUrl") or ""))
    if not url:
        return None
    profile = GravatarProfile(
        profile_url=url,
        display_name=text_of(entry.get("displayName") or dig(entry, "name.formatted"), 120),
        avatar_url=http_url(str(entry.get("thumbnailUrl") or "")),
        location=text_of(entry.get("currentLocation"), 120),
        about=text_of(entry.get("aboutMe"), 300),
    )
    for acc in entry.get("accounts") or []:
        if not isinstance(acc, dict):
            continue
        link = http_url(str(acc.get("url") or ""))
        if not link:
            continue
        label = text_of(acc.get("name") or acc.get("shortname") or acc.get("domain"), 60) or "Account"
        username = text_of(acc.get("username"), 40)
        if username and not _USERNAME.fullmatch(username):
            username = None
        verified = str(acc.get("verified")).lower() == "true"
        profile.accounts.append(LinkedAccount(label, link, username or handle_from_url(link), verified))
    for item in entry.get("urls") or []:
        if isinstance(item, dict):
            link = http_url(str(item.get("value") or ""))
            if link:
                profile.links.append((text_of(item.get("title"), 80) or link, link))
    return profile


async def fetch_gravatar(ctx: Ctx, email: str) -> GravatarProfile | None:
    res = await ctx.net.get(
        f"https://api.gravatar.com/v3/profiles/{sha256_hex(email)}", headers={"Accept": "application/json"}
    )
    if res.status == 404:
        return None
    if res.ok:
        data = read_json(res, "Gravatar")
        return parse_v3(data) if isinstance(data, dict) else None
    if res.status == 429:
        raise SourceLimited("Gravatar is rate limiting this machine; try again later")
    # the v3 API wants a key from some networks; the old public JSON endpoint does not
    data = await fetch_json(ctx, f"https://en.gravatar.com/{md5_hex(email)}.json", "Gravatar")
    return parse_legacy(data) if isinstance(data, dict) else None


def gravatar_result(entity: Entity, profile: GravatarProfile) -> Result:
    out = Result()
    account = out.link(
        entity,
        Entity(
            type="account",
            value=profile.profile_url,
            label="Gravatar",
            props={
                "platform": "Gravatar",
                "category": "Social",
                "display_name": profile.display_name,
                "about": profile.about,
                "job_title": profile.job_title,
                "company": profile.company,
            },
            confidence="confirmed",
            method="Gravatar API",
            url=profile.profile_url,
            avatar=profile.avatar_url,
        ),
        "profile",
    )
    if profile.avatar_url:
        out.annotate(entity, avatar=profile.avatar_url)

    anchor: Entity = account
    name = profile.display_name
    if name and " " in name and "@" not in name:
        anchor = out.link(
            account,
            Entity(
                type="person",
                value=profile.profile_url,
                label=name,
                props={"job_title": profile.job_title, "company": profile.company},
                confidence="confirmed",
                method="Gravatar profile name",
                url=profile.profile_url,
                avatar=profile.avatar_url,
            ),
            "identity",
        )
    if profile.location:
        out.link(
            anchor,
            Entity(type="location", value=profile.location, label=profile.location, confidence="likely", method="Gravatar profile location"),
            "location",
        )
    if profile.company:
        out.link(
            anchor,
            Entity(type="org", value=profile.company, label=profile.company, confidence="likely", method="Gravatar profile company"),
            "works at",
        )
    for acc in profile.accounts[:15]:
        confidence = "confirmed" if acc.verified else "likely"
        linked = out.link(
            account,
            Entity(
                type="account",
                value=acc.url,
                label=acc.label,
                props={"platform": acc.label, "username": acc.username},
                confidence=confidence,
                method="verified on Gravatar" if acc.verified else "listed on Gravatar",
                url=acc.url,
            ),
            "linked account",
        )
        if acc.username:
            out.link(
                linked,
                Entity(
                    type="username",
                    value=acc.username,
                    label=acc.username,
                    confidence=confidence,
                    method=f"handle of the {acc.label} account linked on Gravatar",
                ),
                "handle",
            )
    for title, link in profile.links[:8]:
        out.link(account, Entity(type="url", value=link, label=title, confidence="confirmed", method="link on the Gravatar profile", url=link), "website")
    return out


@register(
    "gravatar",
    "Gravatar profile",
    {"email"},
    "Public Gravatar profile: display name, location, avatar and linked accounts",
)
async def gravatar_profile(entity: Entity, ctx: Ctx) -> Result:
    split_email(entity.value)
    profile = await fetch_gravatar(ctx, entity.value)
    if profile is None:
        return Result()
    return gravatar_result(entity, profile)


# ---------------------------------------------------------------- breaches
XON = "https://api.xposedornot.com/v1"
_DATA_CLASS_SPLIT = re.compile(r"[;,]")


@dataclass
class Breach:
    name: str
    year: str | None = None
    exposed: list[str] = field(default_factory=list)
    records: int | None = None
    domain: str | None = None
    industry: str | None = None
    verified: str | None = None
    # from XposedOrNot's breach catalogue (see BreachCatalogue)
    breached: str | None = None  # the day it happened, YYYY-MM-DD
    added: str | None = None  # when XposedOrNot added it
    about: str | None = None
    passwords: str | None = None  # how the passwords were stored, in plain words
    sensitive: bool = False


def parse_analytics(data: Any) -> list[Breach] | None:
    """Breaches from /breach-analytics; None when the answer has no breach section at all."""
    if not isinstance(data, dict):
        return None
    exposed = data.get("ExposedBreaches")
    if exposed is None:
        return [] if "ExposedBreaches" in data else None
    details = exposed.get("breaches_details") if isinstance(exposed, dict) else None
    if not isinstance(details, list):
        return None
    out: list[Breach] = []
    for row in details:
        if not isinstance(row, dict):
            continue
        name = text_of(row.get("breach"), 120)
        if not name:
            continue
        classes = [c.strip().lower() for c in _DATA_CLASS_SPLIT.split(str(row.get("xposed_data") or "")) if c.strip()]
        records = row.get("xposed_records")
        out.append(
            Breach(
                name=name,
                year=iso_time(text_of(row.get("xposed_date"), 20)),
                exposed=classes,
                records=records if isinstance(records, int) and not isinstance(records, bool) else None,
                domain=text_of(row.get("domain"), 120),
                industry=text_of(row.get("industry"), 80),
                verified=text_of(row.get("verified"), 10),
                passwords=_PASSWORD_RISK.get(str(row.get("password_risk") or "").lower().replace(" ", "")),
            )
        )
    return out


def parse_check_email(data: Any) -> list[Breach]:
    names = data.get("breaches") if isinstance(data, dict) else None
    if isinstance(names, list) and names and isinstance(names[0], list):
        names = names[0]
    if not isinstance(names, list):
        return []
    return [Breach(name=n) for n in (text_of(x, 120) for x in names) if n]


def breach_entity(b: Breach) -> Entity:
    passwords = any("password" in c for c in b.exposed)
    severity = "high" if passwords or not b.exposed else "medium"
    when = b.breached or b.year
    value = f"{b.name} ({when[:4]})" if when else b.name
    return Entity(
        type="breach",
        value=b.name,
        label=b.name,
        props={
            "exposed": ", ".join(b.exposed),
            "records": f"{b.records:,}" if b.records else None,
            "domain": b.domain,
            "industry": b.industry,
            "verified": b.verified,
            "breached": b.breached,
            "added": b.added,
            "passwords": b.passwords,
            "sensitive": "yes" if b.sensitive else None,
            "about": b.about,
        },
        findings=[finding("Breached in", value, severity, "XposedOrNot")],
        confidence="confirmed",
        method="breach index",
        times=[TimePoint(f"{b.name} breach", when)] if when else [],
    )


# ---------------------------------------------------------------- breach catalogue
# XposedOrNot's list of every breach it knows, with the day each one happened, when it was
# added, what kind of data leaked and how passwords were stored. It is one download for
# all addresses, kept for a day; it never holds anyone's data, only facts about breaches.
XON_CATALOGUE = f"{XON}/breaches"
CATALOGUE_TTL = 24 * 3600.0
CATALOGUE_RETRY = 15 * 60.0  # after a failed download, how long to go without
CATALOGUE_MAX_BYTES = 8 * 1024 * 1024
_PASSWORD_RISK = {
    "plaintext": "stored in plain text",
    "easytocrack": "weakly hashed, easy to crack",
    "hardtocrack": "strongly hashed, hard to crack",
}


@dataclass(frozen=True)
class BreachDetails:
    breached: str | None
    added: str | None
    exposed: tuple[str, ...]
    records: int | None
    domain: str | None
    industry: str | None
    verified: str | None
    about: str | None
    passwords: str | None
    sensitive: bool


def _yes_no(value: Any) -> str | None:
    """"Yes" or "No" (the analytics answer's own words) for a boolean or a yes/no/true/false string."""
    text = str(value).strip().lower() if isinstance(value, (bool, str)) else ""
    return {"true": "Yes", "yes": "Yes", "false": "No", "no": "No"}.get(text)


def _day(value: Any) -> str | None:
    at = iso_time(text_of(value, 40))
    return at[:10] if at and len(at) >= 10 else at


def parse_catalogue(data: Any) -> dict[str, BreachDetails] | None:
    """Breach name (lowercased) -> details, from /v1/breaches; None when the answer is not the catalogue."""
    rows = data.get("exposedBreaches") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return None
    out: dict[str, BreachDetails] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = text_of(row.get("breachID"), 120)
        if not name:
            continue
        exposed = row.get("exposedData")
        if isinstance(exposed, str):
            exposed = _DATA_CLASS_SPLIT.split(exposed)
        classes = tuple(c.strip().lower() for c in exposed if isinstance(c, str) and c.strip()) if isinstance(exposed, list) else ()
        records = row.get("exposedRecords")
        risk = str(row.get("passwordRisk") or "").lower().replace(" ", "").replace("_", "")
        out[name.lower()] = BreachDetails(
            breached=_day(row.get("breachedDate")),
            added=_day(row.get("addedDate")),
            exposed=classes,
            records=records if isinstance(records, int) and not isinstance(records, bool) and records > 0 else None,
            domain=text_of(row.get("domain"), 120),
            industry=text_of(row.get("industry"), 80),
            verified=_yes_no(row.get("verified")),
            about=text_of(row.get("exposureDescription"), 300),
            passwords=_PASSWORD_RISK.get(risk),
            sensitive=row.get("sensitive") is True,
        )
    return out


class BreachCatalogue:
    """The catalogue, fetched at most once a day for every run; lookups running at the same time
    share one download.

    A download goes through the Net of the run that started it. When XposedOrNot answers with
    something unusable, nobody asks again for CATALOGUE_RETRY. When no answer came at all (the
    network failed, or the run that started the download ended and closed its connections),
    only that run stops asking: the other runs waiting on it try once with their own Net.
    """

    def __init__(self) -> None:
        self.entries: dict[str, BreachDetails] = {}
        self.fetched_at: float | None = None
        self.failed_at: float | None = None
        self._pending: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Task[None]] = weakref.WeakKeyDictionary()
        self._unanswered: weakref.WeakSet[Net] = weakref.WeakSet()  # runs whose download got no answer

    def fresh(self) -> bool:
        return self.fetched_at is not None and time.monotonic() - self.fetched_at < CATALOGUE_TTL

    def resting(self, net: Net | None = None) -> bool:
        if self.failed_at is not None and time.monotonic() - self.failed_at < CATALOGUE_RETRY:
            return True
        return net is not None and net in self._unanswered

    def clear(self) -> None:
        self.entries = {}
        self.fetched_at = None
        self.failed_at = None
        self._pending = weakref.WeakKeyDictionary()
        self._unanswered = weakref.WeakSet()

    async def get(self, ctx: Ctx) -> dict[str, BreachDetails] | None:
        """The catalogue, or None when it cannot be had right now."""
        loop = asyncio.get_running_loop()
        for _ in range(2):  # another run's download, then at most one of this run's own
            if self.fresh():
                return self.entries
            if self.resting(ctx.net):
                return None
            task = self._pending.get(loop)
            if task is None or task.done():
                task = loop.create_task(self._download(ctx.net))
                self._pending[loop] = task
            # shielded: a lookup that is cancelled does not cancel the download others wait for
            await asyncio.shield(task)
        return self.entries if self.fresh() else None

    async def _download(self, net: Net) -> None:
        answered = True
        try:
            res = await net.get(XON_CATALOGUE, headers={"Accept": "application/json"}, max_bytes=CATALOGUE_MAX_BYTES)
            parsed = parse_catalogue(res.json()) if res.ok else None
        except asyncio.CancelledError:
            raise
        except BadResponse:
            parsed = None
        except Exception as exc:  # the network failed, or the run that started it ended
            if not isinstance(exc, FetchError):
                log.info("breach catalogue download stopped: %r", exc)
            parsed, answered = None, False
        if parsed:
            self.entries = parsed
            self.fetched_at = time.monotonic()
            self.failed_at = None
        elif answered:
            self.failed_at = time.monotonic()
        else:
            self._unanswered.add(net)


BREACH_CATALOGUE = BreachCatalogue()


def add_details(breaches: list[Breach], catalogue: dict[str, BreachDetails]) -> None:
    """Fill in what the catalogue knows; what the address's own answer said is kept."""
    for b in breaches:
        d = catalogue.get(b.name.lower())
        if d is None:
            continue
        b.breached = d.breached
        b.added = d.added
        b.about = d.about
        b.passwords = d.passwords or b.passwords
        b.sensitive = d.sensitive
        b.exposed = b.exposed or list(d.exposed)
        b.records = b.records or d.records
        b.domain = b.domain or d.domain
        b.industry = b.industry or d.industry
        b.verified = b.verified or d.verified


async def _breaches(ctx: Ctx, email: str) -> tuple[list[Breach], dict[str, BreachDetails] | None]:
    """The address's breaches, and the catalogue when it was wanted and could be had."""
    try:
        res = await ctx.net.get(f"{XON}/breach-analytics", params={"email": email}, headers={"Accept": "application/json"})
    except FetchError:
        res = None
    if res is not None:
        if res.status == 404:
            return [], None
        if res.status == 429:
            raise SourceLimited("XposedOrNot is rate limiting this machine; try again later")
        if res.ok:
            try:
                parsed = parse_analytics(res.json())
            except BadResponse:
                parsed = None
            if parsed is not None:
                return parsed, (await BREACH_CATALOGUE.get(ctx) if parsed else None)
    # the analytics endpoint failed or changed shape; the plain check still lists breach
    # names, and the catalogue (asked first, so the address is the last thing sent) adds the rest
    catalogue = await BREACH_CATALOGUE.get(ctx)
    data = await fetch_json(ctx, f"{XON}/check-email/{quote(email, safe='@')}", "XposedOrNot")
    return (parse_check_email(data) if data is not None else []), catalogue


@register(
    "xposedornot",
    "XposedOrNot breaches",
    {"email"},
    "Known data breaches that included this address: when each happened and what kind of data leaked, never the data",
)
async def xposedornot(entity: Entity, ctx: Ctx) -> Result:
    split_email(entity.value)
    breaches, catalogue = await _breaches(ctx, entity.value.strip().lower())
    out = Result()
    if not breaches:
        return out
    if catalogue is not None:
        add_details(breaches, catalogue)
    else:
        out.note = "Breach dates and details could not be loaded from XposedOrNot's catalogue this time"
    for b in breaches[:40]:
        out.link(entity, breach_entity(b), "breached in")
    return out


# ---------------------------------------------------------------- disposable
def _load_disposable() -> frozenset[str]:
    lines = (DATA_DIR / "disposable_domains.txt").read_text(encoding="utf-8").splitlines()
    return frozenset(line.strip().lower() for line in lines if line.strip() and not line.startswith("#"))


DISPOSABLE = _load_disposable()


def is_disposable(domain: str) -> bool:
    d = domain.lower().rstrip(".")
    return d in DISPOSABLE or registrable_domain(d) in DISPOSABLE


@register(
    "disposable",
    "Disposable email check",
    {"email"},
    f"Flags addresses on {len(DISPOSABLE)} known throwaway inbox services",
    network=False,
)
async def disposable_email(entity: Entity, ctx: Ctx) -> Result:
    _, domain = split_email(entity.value)
    if not is_disposable(domain):
        return Result()
    out = Result()
    out.annotate(
        entity,
        findings=[
            finding(
                "Disposable email domain",
                f"{domain} is a throwaway inbox service, so the address says little about its owner",
                "medium",
                "Disposable email check",
            )
        ],
        props={"disposable": "yes"},
    )
    return out
