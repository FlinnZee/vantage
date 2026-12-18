"""Public keys people publish: SSH and PGP keys on GitHub and GitLab, and Keybase profiles.

Keys become pgp_key entities ("Public key" in the app; see CONTRACTS_2_1.md):
- an SSH key's value is its fingerprint as `ssh-keygen -l` prints it (SHA256:<base64>);
- a PGP key's value is its full fingerprint in uppercase hex (40 characters for v4 keys,
  64 for v6), worked out here from the key packet itself.
The same key on two platforms is one node, which links the two accounts. Email addresses
in a PGP key's user IDs become email entities, marked likely: the key's owner wrote them,
nobody checked them.

Only what each platform serves to anyone without an account is read: the plain-text
github.com/<user>.keys and .gpg files (and GitLab's and Gitea's equivalents), and
Keybase's public user lookup API. Nothing here verifies signatures; a key is reported
as published, not as trusted.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from ..detect import validate
from ..hosts import domain_from_url, http_url, is_registrable
from ..net import Fetched, FetchError, same_site
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import check_status, dig, iso_time, read_json, text_of
from .footprint import valid_username
from .github import github_account, is_noreply, login_of

MAX_KEYS = 10
MAX_ARMOR = 400_000

# ---------------------------------------------------------------- SSH keys
_SSH_TYPES = {
    "ssh-ed25519": "ed25519",
    "ssh-rsa": "rsa",
    "ssh-dss": "dsa",
    "ecdsa-sha2-nistp256": "ecdsa 256",
    "ecdsa-sha2-nistp384": "ecdsa 384",
    "ecdsa-sha2-nistp521": "ecdsa 521",
    "sk-ssh-ed25519@openssh.com": "ed25519-sk",
    "sk-ecdsa-sha2-nistp256@openssh.com": "ecdsa-sk 256",
    "ssh-ed448": "ed448",
}


@dataclass(frozen=True)
class SshKey:
    fingerprint: str  # SHA256:<base64 without padding>
    algorithm: str  # "ed25519", "rsa 4096"
    comment: str | None = None


def _ssh_string(blob: bytes, i: int) -> tuple[bytes, int]:
    if i + 4 > len(blob):
        raise ValueError("short SSH key")
    n = int.from_bytes(blob[i : i + 4], "big")
    if i + 4 + n > len(blob):
        raise ValueError("SSH key field runs past the end")
    return blob[i + 4 : i + 4 + n], i + 4 + n


def _mpint_bits(raw: bytes) -> int:
    raw = raw.lstrip(b"\x00")
    return raw[0].bit_length() + 8 * (len(raw) - 1) if raw else 0


def ssh_fingerprint(blob: bytes) -> str:
    return "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode("ascii").rstrip("=")


def parse_ssh_key(line: str) -> SshKey | None:
    """One line of an authorized_keys style list ("ssh-ed25519 AAAA... comment"), or None."""
    parts = line.strip().split(None, 2)
    if len(parts) < 2 or parts[0] not in _SSH_TYPES or len(parts[1]) > 16_384:
        return None
    try:
        blob = base64.b64decode(parts[1], validate=True)
        kind, i = _ssh_string(blob, 0)
        if kind.decode("ascii", errors="replace") != parts[0]:
            return None
        algorithm = _SSH_TYPES[parts[0]]
        if parts[0] == "ssh-rsa":
            _, i = _ssh_string(blob, i)  # public exponent
            n, _ = _ssh_string(blob, i)
            algorithm = f"rsa {_mpint_bits(n)}"
        elif parts[0] == "ssh-dss":
            p, _ = _ssh_string(blob, i)
            algorithm = f"dsa {_mpint_bits(p)}"
    except (binascii.Error, ValueError):
        return None
    comment = text_of(parts[2], 120) if len(parts) > 2 else None
    return SshKey(ssh_fingerprint(blob), algorithm, comment)


def parse_ssh_keys(text: str) -> list[SshKey]:
    out: list[SshKey] = []
    seen: set[str] = set()
    for line in text.splitlines()[:200]:
        key = parse_ssh_key(line)
        if key and key.fingerprint not in seen:
            seen.add(key.fingerprint)
            out.append(key)
    return out


# ---------------------------------------------------------------- OpenPGP keys (RFC 4880 / RFC 9580)
ARMOR_BEGIN = "-----BEGIN PGP PUBLIC KEY BLOCK-----"
ARMOR_END = "-----END PGP PUBLIC KEY BLOCK-----"
_EMAIL_IN_UID = re.compile(r"<([^<>\s]{3,254})>")
_CURVES = {
    "2b06010401da470f01": "ed25519",
    "2b060104019755010501": "cv25519",
    "2b6571": "ed448",
    "2b656f": "x448",
    "2a8648ce3d030107": "nistp256",
    "2b81040022": "nistp384",
    "2b81040023": "nistp521",
    "2b2403030208010107": "brainpoolP256r1",
    "2b240303020801010b": "brainpoolP384r1",
    "2b240303020801010d": "brainpoolP512r1",
}
_ALGOS = {1: "rsa", 2: "rsa", 3: "rsa", 16: "elgamal", 17: "dsa", 18: "ecdh", 19: "ecdsa", 20: "elgamal", 22: "eddsa", 25: "x25519", 26: "x448", 27: "ed25519", 28: "ed448"}
_SELF_SIGS = frozenset({0x10, 0x11, 0x12, 0x13, 0x1F})


@dataclass
class PgpKey:
    fingerprint: str  # uppercase hex, no spaces
    version: int
    algorithm: str
    created: str | None = None
    expires: str | None = None
    identities: list[str] = field(default_factory=list)
    revoked: bool = False

    @property
    def key_id(self) -> str:
        """The 64-bit key ID: the low 64 bits of a v4 fingerprint, the high 64 bits of a v6 one."""
        return self.fingerprint[-16:] if self.version == 4 else self.fingerprint[:16]

    @property
    def emails(self) -> list[str]:
        out: list[str] = []
        for uid in self.identities:
            m = _EMAIL_IN_UID.search(uid)
            email = (m.group(1) if m else uid).strip().lower()
            if validate("email", email) is None and not is_noreply(email) and email not in out:
                out.append(email)
        return out


def armored_blocks(text: str) -> list[str]:
    """What lies between each BEGIN and END line of a public key block. str.find only, each
    search going on from the last, so a body made of BEGIN lines still takes linear time."""
    out: list[str] = []
    pos = 0
    while True:
        begin = text.find(ARMOR_BEGIN, pos)
        if begin < 0:
            return out
        start = begin + len(ARMOR_BEGIN)
        end = text.find(ARMOR_END, start)
        if end < 0:
            return out
        # a BEGIN line inside starts the block over, as a reader of the armor would
        inner = text.rfind(ARMOR_BEGIN, start, end)
        if inner >= 0:
            start = inner + len(ARMOR_BEGIN)
        if end - start <= MAX_ARMOR:
            out.append(text[start:end])
        pos = end + len(ARMOR_END)


def dearmor(text: str) -> list[bytes]:
    """The binary contents of every ASCII-armored public key block in text."""
    blocks: list[bytes] = []
    for block in armored_blocks(text):
        lines = [ln.strip() for ln in block.strip().splitlines()]
        if "" in lines:  # armor headers (Version:, Comment:) end at the first blank line
            lines = lines[lines.index("") + 1 :]
        data = [ln for ln in lines if ln and ":" not in ln and not (ln.startswith("=") and len(ln) == 5)]
        try:
            blocks.append(base64.b64decode("".join(data), validate=True))
        except (binascii.Error, ValueError):
            continue
    return blocks


def _length(data: bytes, i: int, *, subpacket: bool = False) -> tuple[int, int]:
    """A new-format packet or subpacket length at data[i]: (length, next index). A first octet
    of 224 to 254 starts a two-octet length in a subpacket, but a partial body length in a
    packet (RFC 4880 5.2.3.1 and 4.2.2.4)."""
    first = data[i]
    if first < 192:
        return first, i + 1
    if first < 224 or (subpacket and first < 255):
        if i + 1 >= len(data):
            raise ValueError("length runs past the end")
        return ((first - 192) << 8) + data[i + 1] + 192, i + 2
    if first == 255:
        if i + 5 > len(data):
            raise ValueError("length runs past the end")
        return int.from_bytes(data[i + 1 : i + 5], "big"), i + 5
    raise ValueError("partial body lengths are not used in key material")


def packets(data: bytes) -> Iterator[tuple[int, bytes]]:
    """(tag, body) for each OpenPGP packet in data."""
    i = 0
    while i < len(data):
        head = data[i]
        if not head & 0x80:
            raise ValueError("not an OpenPGP packet")
        if head & 0x40:  # new format
            tag = head & 0x3F
            length, i = _length(data, i + 1)
        else:
            tag = (head >> 2) & 0x0F
            kind = head & 0x03
            if kind == 3:
                length, i = len(data) - (i + 1), i + 1
            else:
                size = (1, 2, 4)[kind]
                length, i = int.from_bytes(data[i + 1 : i + 1 + size], "big"), i + 1 + size
        if i + length > len(data):
            raise ValueError("packet runs past the end")
        yield tag, data[i : i + length]
        i += length


def _iso(seconds: int) -> str | None:
    if seconds <= 0:
        return None
    try:
        return datetime.fromtimestamp(seconds, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (OverflowError, OSError, ValueError):
        return None


def _key_algorithm(algo: int, material: bytes) -> str:
    name = _ALGOS.get(algo, f"algorithm {algo}")
    try:
        if algo in (1, 2, 3, 16, 17, 20) and len(material) >= 2:
            return f"{name} {int.from_bytes(material[:2], 'big')}"
        if algo in (18, 19, 22) and material:
            oid = material[1 : 1 + material[0]].hex()
            curve = _CURVES.get(oid)
            if curve:
                return curve if algo == 22 else f"{name} {curve}"
    except IndexError:
        pass
    return name


def _public_key(body: bytes) -> tuple[int, str, int, str] | None:
    """(version, fingerprint, created, algorithm) of a public key packet; None for v3 and unknown versions."""
    if len(body) < 6:
        return None
    version = body[0]
    created = int.from_bytes(body[1:5], "big")
    algo = body[5]
    if version == 4:
        digest = hashlib.sha1(b"\x99" + len(body).to_bytes(2, "big") + body, usedforsecurity=False).hexdigest()
        material = body[6:]
    elif version in (5, 6):
        prefix = b"\x9a" if version == 5 else b"\x9b"
        digest = hashlib.sha256(prefix + len(body).to_bytes(4, "big") + body).hexdigest()
        material = body[10:]
    else:
        return None
    return version, digest.upper(), created, _key_algorithm(algo, material)


def _subpackets(area: bytes) -> Iterator[tuple[int, bytes]]:
    i = 0
    while i < len(area):
        length, i = _length(area, i, subpacket=True)
        if length < 1 or i + length > len(area):
            raise ValueError("bad subpacket")
        yield area[i] & 0x7F, area[i + 1 : i + length]
        i += length


@dataclass(frozen=True)
class _Sig:
    kind: int
    created: int
    key_expires: int | None  # seconds after the key's creation
    issuers: frozenset[str]  # issuer key IDs and fingerprints, uppercase hex


def _signature(body: bytes) -> _Sig | None:
    if len(body) < 6 or body[0] not in (4, 5, 6):
        return None
    version, kind = body[0], body[1]
    wide = version != 4  # v5 and v6 count subpacket areas in four octets
    size = 4 if wide else 2
    try:
        at = 4
        hashed_len = int.from_bytes(body[at : at + size], "big")
        hashed = body[at + size : at + size + hashed_len]
        at = at + size + hashed_len
        unhashed_len = int.from_bytes(body[at : at + size], "big")
        unhashed = body[at + size : at + size + unhashed_len]
        created, expires, issuers = 0, None, set()
        for area, trusted in ((hashed, True), (unhashed, False)):
            for typ, data in _subpackets(area):
                if typ == 2 and trusted and len(data) == 4:
                    created = int.from_bytes(data, "big")
                elif typ == 9 and trusted and len(data) == 4:
                    expires = int.from_bytes(data, "big")
                elif typ == 16 and len(data) == 8:
                    issuers.add(data.hex().upper())
                elif typ == 33 and len(data) > 1:
                    issuers.add(data[1:].hex().upper())
    except (ValueError, IndexError):
        return None
    return _Sig(kind, created, expires, frozenset(issuers))


def parse_pgp(data: bytes) -> list[PgpKey]:
    """Every primary key in a run of OpenPGP packets, with its user IDs and the expiry and
    revocation its own most recent self-signature states. Nothing is verified."""
    keys: list[PgpKey] = []
    current: PgpKey | None = None
    created_at = 0
    best: _Sig | None = None
    in_primary = False

    def close() -> None:
        if current is not None and best is not None and best.key_expires:
            current.expires = _iso(created_at + best.key_expires)

    try:
        for tag, body in packets(data):
            if tag == 6:
                close()
                parsed = _public_key(body)
                current, best, in_primary = None, None, False
                if parsed is None:
                    continue
                version, fingerprint, created_at, algorithm = parsed
                current = PgpKey(fingerprint, version, algorithm, created=_iso(created_at))
                keys.append(current)
                in_primary = True
            elif current is None:
                continue
            elif tag == 14:  # subkeys and their bindings follow the primary key's own packets
                in_primary = False
            elif tag == 13 and in_primary:
                uid = text_of(body.decode("utf-8", errors="replace"), 200)
                if uid and uid not in current.identities:
                    current.identities.append(uid)
            elif tag == 2 and in_primary:
                sig = _signature(body)
                own = sig is not None and (current.key_id in sig.issuers or current.fingerprint in sig.issuers)
                if sig is None or not own:
                    continue
                if sig.kind == 0x20:
                    current.revoked = True
                elif sig.kind in _SELF_SIGS and (best is None or sig.created >= best.created):
                    best = sig
    except (ValueError, IndexError):
        pass  # keep what was read before the damage
    close()
    return keys


def parse_pgp_armor(text: str) -> list[PgpKey]:
    out: list[PgpKey] = []
    seen: set[str] = set()
    for block in dearmor(text):
        for key in parse_pgp(block):
            if key.fingerprint not in seen:
                seen.add(key.fingerprint)
                out.append(key)
    return out


# ---------------------------------------------------------------- entities
def ssh_entity(key: SshKey, *, method: str, title: Any = None, created: Any = None) -> Entity:
    at = iso_time(created)
    return Entity(
        type="pgp_key",
        value=key.fingerprint,
        label=f"SSH key {key.algorithm}",
        props={
            "format": "SSH",
            "algorithm": key.algorithm,
            "fingerprint": key.fingerprint,
            "comment": key.comment,
            "title": text_of(title, 120),
            "created": at,
        },
        confidence="confirmed",
        method=method,
        times=[TimePoint("Key created", at)] if at else [],
    )


def pgp_entity(key: PgpKey, *, method: str) -> Entity:
    times = []
    if key.created:
        times.append(TimePoint("Key created", key.created))
    if key.expires:
        times.append(TimePoint("Key expires", key.expires))
    return Entity(
        type="pgp_key",
        value=key.fingerprint,
        label=f"PGP key {key.key_id}",
        props={
            "format": "PGP",
            "algorithm": key.algorithm,
            "key_id": key.key_id,
            "identities": ", ".join(key.identities[:8]),
            "created": key.created,
            "expires": key.expires,
            "revoked": "yes" if key.revoked else None,
        },
        confidence="confirmed",
        method=method,
        times=times,
    )


# Names a machine has on a home or office network. An SSH key's comment is "user@host" by
# default (ada@ada-mbp.local, root@localhost.localdomain), which reads like an address but is not.
_LOCAL_NAMES = ("local", "localdomain", "localhost", "lan", "home", "home.arpa", "internal", "intranet", "corp", "private", "domain", "localnet", "fritz.box", "invalid", "test")


def comment_email(comment: str | None) -> str | None:
    """The email address an SSH key's comment holds, if it is one: an address at a domain people
    register, not a machine's own name."""
    if not comment or validate("email", comment) is not None or is_noreply(comment):
        return None
    email = comment.strip().lower()
    host = email.rsplit("@", 1)[1].rstrip(".")
    # Only the registrable domain itself: a server's key says root@web01.example.com, and that
    # cannot be told apart from a real address at mail.example.com, so both are left out.
    if "." not in host or not is_registrable(host):
        return None
    if any(host == name or host.endswith("." + name) for name in _LOCAL_NAMES):
        return None
    return email


def link_keys(out: Result, owner: Entity, ssh: list[SshKey], pgp: list[PgpKey], *, platform: str) -> None:
    """Add owner -> key "publishes" for each key, and key -> email "identity" for the emails in it."""
    for key in ssh[:MAX_KEYS]:
        node = out.link(owner, ssh_entity(key, method=f"public SSH keys on {platform}"), "publishes")
        email = comment_email(key.comment)
        if email:
            _identity(out, node, email, "comment on the SSH key")
    for key in pgp[:MAX_KEYS]:
        node = out.link(owner, pgp_entity(key, method=f"public PGP keys on {platform}"), "publishes")
        for email in key.emails[:6]:
            _identity(out, node, email, "user ID in the PGP key")


def _identity(out: Result, key: Entity, email: str, method: str) -> None:
    out.link(key, Entity(type="email", value=email, label=email, confidence="likely", method=method), "identity")


# ---------------------------------------------------------------- fetching key lists
def _check(res: Fetched, service: str) -> None:
    if res.status == 429:
        raise SourceLimited(f"{service} is rate limiting this machine; try again later")
    check_status(res, service)


async def key_files(
    ctx: Ctx, host: str, user: str, service: str, *, known_user: bool = False
) -> tuple[list[SshKey], list[PgpKey], str | None] | None:
    """The SSH and PGP keys a forge serves at https://<host>/<user>.keys and .gpg (GitHub,
    GitLab, Gitea and Forgejo all do). None when there is no such user; the note says when
    the PGP half could not be read. For a user known to exist both lists are asked for at
    once; otherwise .gpg only after .keys showed the user is there."""
    base = f"https://{host}/{quote(user, safe='')}"
    policy = same_site(host)

    async def pgp_keys() -> tuple[list[PgpKey], str | None]:
        try:
            gpg = await ctx.net.get(f"{base}.gpg", headers={"Accept": "text/plain"}, policy=policy, max_bytes=MAX_ARMOR)
        except FetchError as exc:
            return [], f"PGP keys could not be read: {exc}"
        if not gpg.ok and gpg.status != 404:
            return [], f"{service} answered HTTP {gpg.status} for the PGP keys"
        return (parse_pgp_armor(gpg.text()) if gpg.ok else []), None

    pending = asyncio.ensure_future(pgp_keys()) if known_user else None
    try:
        res = await ctx.net.get(f"{base}.keys", headers={"Accept": "text/plain"}, policy=policy)
        if res.status == 404:
            return None
        _check(res, service)
        ssh = parse_ssh_keys(res.text()) if "html" not in res.content_type else []
        pgp, note = await (pending if pending is not None else pgp_keys())
    finally:
        if pending is not None and not pending.done():
            pending.cancel()
    return ssh, pgp, note


# ---------------------------------------------------------------- GitHub
@register(
    "github_keys",
    "GitHub keys",
    {"username"},
    "SSH and PGP public keys the user has added to GitHub, with the email addresses in the PGP keys",
    when=lambda e: login_of(e) is not None,
)
async def github_keys(entity: Entity, ctx: Ctx) -> Result:
    login = login_of(entity)
    if login is None:
        raise SourceError("That is not a valid GitHub username.")
    found = await key_files(ctx, "github.com", login, "GitHub")
    if found is None:
        return Result()
    ssh, pgp, note = found
    out = Result(note=note)
    if not ssh and not pgp:
        return out
    account = out.link(entity, github_account(login), "account")
    link_keys(out, account, ssh, pgp, platform="GitHub")
    return out


# ---------------------------------------------------------------- GitLab
def gitlab_user(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    if not valid_username(name) or name[0] in "-." or name.endswith((".", ".git", ".atom", ".keys", ".gpg")):
        return None
    return name


def gitlab_account(user: str) -> Entity:
    url = f"https://gitlab.com/{user}"
    return Entity(
        type="account",
        value=url,
        label="GitLab",
        props={"platform": "GitLab", "category": "Developer", "username": user},
        confidence="confirmed",
        method="public key list on GitLab",
        url=url,
    )


@register(
    "gitlab_keys",
    "GitLab keys",
    {"username"},
    "SSH and PGP public keys the user has added to GitLab, with the email addresses in the PGP keys",
    when=lambda e: gitlab_user(e) is not None,
)
async def gitlab_keys(entity: Entity, ctx: Ctx) -> Result:
    user = gitlab_user(entity)
    if user is None:
        raise SourceError("That is not a valid GitLab username.")
    found = await key_files(ctx, "gitlab.com", user, "GitLab")
    if found is None:
        return Result()
    ssh, pgp, note = found
    out = Result(note=note)
    if not ssh and not pgp:
        return out
    account = out.link(entity, gitlab_account(user), "account")
    link_keys(out, account, ssh, pgp, platform="GitLab")
    return out


# ---------------------------------------------------------------- Keybase
KEYBASE_API = "https://keybase.io/_/api/1.0/user/lookup.json"
KEYBASE_USER = re.compile(r"[A-Za-z0-9_]{2,16}")
_KEYBASE_ALGOS = {1: "rsa", 16: "elgamal", 17: "dsa", 18: "ecdh", 19: "ecdsa", 22: "eddsa"}
# proof types whose nametag is a handle on a site with profile pages
_PROOF_SITES = {
    "github": ("GitHub", "https://github.com/{}", "Developer"),
    "twitter": ("X", "https://x.com/{}", "Social"),
    "reddit": ("Reddit", "https://www.reddit.com/user/{}", "Social"),
    "hackernews": ("Hacker News", "https://news.ycombinator.com/user?id={}", "Developer"),
    "facebook": ("Facebook", "https://www.facebook.com/{}", "Social"),
}
_HANDLE = re.compile(r"[A-Za-z0-9_.-]{1,40}")


def keybase_user(entity: Entity) -> str | None:
    name = entity.value.strip().lstrip("@")
    return name if KEYBASE_USER.fullmatch(name) else None


def _keybase_key(primary: dict[str, Any]) -> PgpKey | None:
    """The primary PGP key: parsed from its bundle, or from the API's own fields when that fails."""
    bundle = primary.get("bundle")
    if isinstance(bundle, str):
        keys = parse_pgp_armor(bundle[:MAX_ARMOR])
        if keys:
            return keys[0]
    fingerprint = str(primary.get("key_fingerprint") or "").upper()
    if not re.fullmatch(r"[0-9A-F]{40}|[0-9A-F]{64}", fingerprint):
        return None
    algo = _KEYBASE_ALGOS.get(primary.get("key_algo") if isinstance(primary.get("key_algo"), int) else -1, "pgp")
    bits = primary.get("key_bits")
    created, expires = primary.get("ctime"), primary.get("etime")
    return PgpKey(
        fingerprint=fingerprint,
        version=4 if len(fingerprint) == 40 else 6,
        algorithm=f"{algo} {bits}" if isinstance(bits, int) and algo in ("rsa", "dsa", "elgamal") else algo,
        created=_iso(created) if isinstance(created, int) else None,
        expires=_iso(expires) if isinstance(expires, int) else None,
    )


def keybase_result(entity: Entity, them: dict[str, Any]) -> Result:
    basics = them.get("basics") if isinstance(them.get("basics"), dict) else {}
    profile = them.get("profile") if isinstance(them.get("profile"), dict) else {}
    username = str(basics.get("username") or entity.value)
    if not KEYBASE_USER.fullmatch(username):
        return Result()
    url = f"https://keybase.io/{username}"
    created = iso_time(basics.get("ctime"))
    picture = dig(them, "pictures.primary.url")
    out = Result()
    account = out.link(
        entity,
        Entity(
            type="account",
            value=url,
            label="Keybase",
            props={
                "platform": "Keybase",
                "category": "Developer",
                "username": username,
                "display_name": text_of(profile.get("full_name"), 120),
                "bio": text_of(profile.get("bio"), 300),
            },
            confidence="confirmed",
            method="Keybase API",
            url=url,
            avatar=http_url(picture) if isinstance(picture, str) else None,
            times=[TimePoint("Keybase account created", created)] if created else [],
        ),
        "account",
    )
    name = text_of(profile.get("full_name"), 120)
    if name and len(name.split()) >= 2 and "@" not in name:
        out.link(
            account,
            Entity(type="person", value=url, label=name, confidence="confirmed", method="Keybase profile name", url=url, avatar=account.avatar),
            "identity",
        )
    location = text_of(profile.get("location"), 120)
    if location:
        out.link(account, Entity(type="location", value=location, label=location, confidence="likely", method="Keybase profile location"), "location")

    keys = them.get("public_keys") if isinstance(them.get("public_keys"), dict) else {}
    pgp: list[PgpKey] = []
    primary = keys.get("primary")
    if isinstance(primary, dict):
        key = _keybase_key(primary)
        if key:
            pgp.append(key)
    bundles = keys.get("pgp_public_keys")
    for bundle in (bundles if isinstance(bundles, list) else [])[:MAX_KEYS]:
        if isinstance(bundle, str):
            for key in parse_pgp_armor(bundle[:MAX_ARMOR]):
                if all(k.fingerprint != key.fingerprint for k in pgp):
                    pgp.append(key)
    link_keys(out, account, [], pgp, platform="Keybase")

    proofs = dig(them, "proofs_summary.all")
    for proof in (proofs if isinstance(proofs, list) else [])[:20]:
        _proof(out, account, proof)
    return out


def _proof(out: Result, account: Entity, proof: Any) -> None:
    """A linked account or domain whose ownership Keybase checked (state 1 means the proof holds)."""
    if not isinstance(proof, dict) or proof.get("state") != 1:
        return
    kind = str(proof.get("proof_type") or "")
    tag = str(proof.get("nametag") or "").strip()
    if kind in ("dns", "generic_web_site"):
        site = domain_from_url(str(proof.get("service_url") or "")) or (tag.lower() if validate("domain", tag) is None else None)
        if site:
            out.link(
                account,
                Entity(type="domain", value=site, label=site, confidence="confirmed", method="ownership proven on Keybase", url=http_url(str(proof.get("service_url") or ""))),
                "proves ownership of",
            )
        return
    if not _HANDLE.fullmatch(tag):
        return
    known = _PROOF_SITES.get(kind)
    if known:
        platform, template, category = known
        url = template.format(tag)
    else:
        link = http_url(str(proof.get("service_url") or ""))
        if not link:
            return
        platform, url, category = text_of(proof.get("presentation_group") or kind, 60) or "Account", link, "Social"
    linked = out.link(
        account,
        Entity(
            type="account",
            value=url,
            label=platform,
            props={"platform": platform, "category": category, "username": tag},
            confidence="confirmed",
            method="account proven on Keybase",
            url=url,
        ),
        "linked account",
    )
    out.link(linked, Entity(type="username", value=tag, label=tag, confidence="confirmed", method=f"{platform} handle proven on Keybase"), "handle")


@register(
    "keybase",
    "Keybase",
    {"username"},
    "Keybase profile: name, PGP key, and the accounts and domains the user has proven they own",
    when=lambda e: keybase_user(e) is not None,
)
async def keybase(entity: Entity, ctx: Ctx) -> Result:
    user = keybase_user(entity)
    if user is None:
        raise SourceError("A Keybase username is 2 to 16 letters, numbers or underscores.")
    res = await ctx.net.get(
        KEYBASE_API,
        params={"usernames": user, "fields": "basics,profile,pictures,proofs_summary,public_keys"},
        headers={"Accept": "application/json"},
        max_bytes=MAX_ARMOR * 2,
    )
    if res.status == 404:
        return Result()
    _check(res, "Keybase")
    data = read_json(res, "Keybase")
    status = data.get("status") if isinstance(data, dict) else None
    if isinstance(status, dict) and status.get("code") not in (0, None):
        if status.get("name") == "NOT_FOUND" or status.get("code") == 205:
            return Result()
        raise SourceError(f"Keybase answered: {text_of(status.get('desc') or status.get('name'), 120) or 'an error'}")
    them = data.get("them") if isinstance(data, dict) else None
    first = them[0] if isinstance(them, list) and them else None
    if not isinstance(first, dict):
        return Result()
    return keybase_result(entity, first)
