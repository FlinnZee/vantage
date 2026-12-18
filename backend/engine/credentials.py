"""API keys for the sources that need one, kept in the operating system's credential store.

Keys live in Windows Credential Manager on Windows, the login keychain on macOS and a
Secret Service keyring (GNOME Keyring, KWallet) on Linux, never in a file Vantage
writes. When none of those is available Vantage refuses to store a key and says so,
rather than fall back to something weaker such as a plain file.

Who reads what:
- a keyed source gets its key as ctx.key, read by registry.keyed() just before it runs;
- the HTTP API (/keys) only ever learns whether a key is set, never its value;
- nothing else reads keys, and no value is ever logged.

Store calls block (they talk to the OS), so async code runs them with asyncio.to_thread.
No lock is held while the OS store works: a slow store, or one waiting for the person to
unlock it, never holds up a call that does not need it.
"""
from __future__ import annotations

import importlib
import logging
import sys
import threading
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

log = logging.getLogger("vantage.credentials")

# Every key is one credential: service "Vantage/<name>", user name USER.
SERVICE_PREFIX = "Vantage/"
USER = "api-key"
MAX_KEY = 1024
# Every real service's keys are far longer. A very short value would also make masking it
# out of results (registry.mask_key) remove ordinary text.
MIN_KEY = 8


class CredentialError(Exception):
    """A key could not be stored, removed or read. The message is shown to the person as is."""

    status = 500


class UnknownKey(CredentialError):
    status = 404


class BadKeyValue(CredentialError):
    status = 422


class NoSecureStore(CredentialError):
    status = 503


class StoreLocked(CredentialError):
    """The store is there but locked, and the person did not unlock it when asked."""

    status = 423


@dataclass(frozen=True)
class KeySpec:
    """One key-based service, as the API keys page in Settings shows it."""

    name: str  # stable id: the {name} in /keys/{name} and the needs_key of its sources
    service: str  # who issues the key, the row title: "Shodan"
    adds: str  # what having the key adds, one plain sentence
    where: str  # where to get a key, plain text (the page shows it as text, not as a link)


KEYS: dict[str, KeySpec] = {}


def define_key(name: str, service: str, adds: str, where: str) -> KeySpec:
    """Add a key-based service to KEYS, or replace the wording of one already there.

    For keyed source modules whose service is not in the list below; call it at import
    time, before the register(..., needs_key=name) that uses it.
    """
    if not name or not name.replace("_", "").isalnum() or not name.islower() or not name.isascii():
        raise ValueError(f"key name {name!r} must be lowercase letters, digits and underscores")
    spec = KeySpec(name=name, service=service, adds=adds, where=where)
    KEYS[name] = spec
    return spec


define_key(
    "hibp",
    "Have I Been Pwned",
    "Every known breach and paste an email address appears in, from the largest breach index.",
    "Buy a key on haveibeenpwned.com under API key. It is a paid monthly subscription.",
)
define_key(
    "shodan",
    "Shodan",
    "Full host records for an IP address: every open port with its banner, software, certificate and known "
    "vulnerabilities.",
    "Create an account on shodan.io; the key is on your account page. Some lookups need a paid membership.",
)
define_key(
    "censys",
    "Censys",
    "Hosts, services and certificates from Censys's scans of the internet.",
    "Create an account on censys.com, then make a personal access token under Account, API access. "
    "A legacy Search API ID and secret also work: paste them as ID:SECRET.",
)
define_key(
    "abuseipdb",
    "AbuseIPDB",
    "Abuse reports filed against an IP address, with a confidence score.",
    "Create a free account on abuseipdb.com and make a key under Account, API.",
)
define_key(
    "securitytrails",
    "SecurityTrails",
    "Historical DNS records and subdomains for a domain.",
    "Create a free account on securitytrails.com; the key is under Account, API keys.",
)
define_key(
    "virustotal",
    "VirusTotal",
    "Reputation and antivirus detections for domains, IP addresses, links and file hashes.",
    "Create a free account on virustotal.com; the key is under your profile, API key.",
)
define_key(
    "hunter",
    "Hunter",
    "Email addresses published for a domain, and whether an address can receive mail.",
    "Create a free account on hunter.io; the key is under API in your dashboard.",
)
define_key(
    "numverify",
    "numverify",
    "Whether a phone number is valid, with its carrier and line type.",
    "Create a free account on numverify.com and copy the access key, or use a Number Verification key from "
    "apilayer.com. Vantage only connects over HTTPS, which some numverify.com plans lack.",
)
define_key(
    "whoisxml",
    "WhoisXML API",
    "Current and historical WHOIS records for a domain.",
    "Create a free account on whoisxmlapi.com; the key is on your account page.",
)


# ---------------------------------------------------------------- the store
# Backends that keep secrets encrypted under the user's login, by platform. Anything
# else keyring could offer (plain files, "fail", "null", whatever PYTHON_KEYRING_BACKEND
# names) is never used.
_SECURE: dict[str, list[tuple[str, str, str]]] = {
    "win32": [("keyring.backends.Windows", "WinVaultKeyring", "Windows Credential Manager")],
    "darwin": [("keyring.backends.macOS", "Keyring", "the macOS keychain")],
    "linux": [
        ("keyring.backends.SecretService", "Keyring", "the Secret Service keyring"),
        ("keyring.backends.kwallet", "DBusKeyring", "KWallet"),
        ("keyring.backends.libsecret", "Keyring", "the Secret Service keyring"),
    ],
}

NO_STORE = (
    "This system has no secure key store, so Vantage will not save API keys. Vantage only keeps keys in "
    "Windows Credential Manager, the macOS keychain or a Secret Service keyring such as GNOME Keyring or KWallet."
)


@dataclass
class _Store:
    backend: Any  # a keyring.backend.KeyringBackend
    label: str


# _lock guards the module's own state (which store, the set / not set cache). It is never
# held while the OS store is called.
_lock = threading.Lock()
# Saves and removals go one at a time, so the cache always ends up matching the store.
_write_lock = threading.Lock()
_store: _Store | None = None
_override = False  # set by use_backend(): the detected store is not consulted
# Whether each key is set, as last seen: kept up to date by every save, removal and read
# here, so a run can leave out sources whose key is missing without asking the store.
# A key added or removed outside Vantage shows up at the next read (GET /keys or a keyed
# source running).
_known: dict[str, bool] = {}
_generation = 0  # bumped by every save and removal; a read that overlapped one does not cache


def _platform() -> str:
    return "linux" if sys.platform.startswith(("linux", "freebsd", "openbsd")) else sys.platform


def _detect() -> _Store | None:
    for module, attr, label in _SECURE.get(_platform(), []):
        try:
            cls = getattr(importlib.import_module(module), attr)
            if not cls.viable:
                continue
            backend = cls()
        except Exception as exc:  # a missing library or D-Bus: try the next one
            log.debug("key store %s.%s unavailable: %s", module, attr, exc)
            continue
        if attr == "WinVaultKeyring":
            try:
                # keep keys on this machine instead of roaming with a domain profile
                backend.persist = "local machine"
            except Exception:
                pass
        return _Store(backend, label)
    return None


def _current() -> _Store | None:
    """The secure store, detected once it is found (a missing one is looked for again next time)."""
    global _store
    with _lock:
        if _store is not None or _override:
            return _store
    found = _detect()  # outside the lock: detection may talk to D-Bus
    with _lock:
        if _store is None and not _override:
            _store = found
        return _store


def use_backend(backend: Any | None, label: str = "a test key store") -> None:
    """Use this keyring backend instead of the detected one; None means "no secure store".

    For tests. reset_backend() goes back to detection.
    """
    global _store, _override
    with _lock:
        _override = True
        _store = _Store(backend, label) if backend is not None else None
        _known.clear()


def reset_backend() -> None:
    global _store, _override
    with _lock:
        _override = False
        _store = None
        _known.clear()


def store_info() -> dict[str, Any]:
    """Where keys are kept: {"available", "name", "message"}. Never touches a stored value."""
    store = _current()
    if store is None:
        return {"available": False, "name": None, "message": NO_STORE}
    return {"available": True, "name": store.label, "message": None}


def _spec(name: str) -> KeySpec:
    spec = KEYS.get(name)
    if spec is None:
        raise UnknownKey(f"Unknown API key: {name}")
    return spec


def _service(name: str) -> str:
    return SERVICE_PREFIX + name


def clean_value(value: Any) -> str:
    """A key as it will be stored, or BadKeyValue with a reason a person can read."""
    if not isinstance(value, str):
        raise BadKeyValue("The key must be text.")
    text = value.strip()
    if not text:
        raise BadKeyValue("Paste the key first.")
    if len(text) > MAX_KEY:
        raise BadKeyValue(f"That is longer than any API key ({MAX_KEY} characters at most).")
    if len(text) < MIN_KEY:
        raise BadKeyValue(f"That is shorter than any API key ({MIN_KEY} characters at least). Paste the whole key.")
    # keys go into HTTP headers and query strings: printable ASCII only, which also rules out CR/LF
    if any(not 0x21 <= ord(c) <= 0x7E for c in text):
        raise BadKeyValue("API keys only use letters, digits and punctuation, without spaces.")
    return text


def _failure(action: str, store: _Store, exc: Exception) -> CredentialError:
    # only the exception's class is logged: its text comes from the OS store, the value never does
    log.warning("could not %s an API key in %s: %s", action, store.label, exc.__class__.__name__)
    if exc.__class__.__name__ == "KeyringLocked":
        return StoreLocked(f"{store.label[0].upper()}{store.label[1:]} is locked. Unlock it and try again.")
    return CredentialError(f"Vantage could not {action} the key in {store.label}. Try again.")


def _remember(name: str, present: bool, generation: int | None = None) -> None:
    """Note whether name is set; a read (generation given) that overlapped a save or removal is not noted."""
    with _lock:
        if generation is None or generation == _generation:
            _known[name] = present


def _wrote(name: str, present: bool) -> None:
    global _generation
    with _lock:
        _generation += 1
        _known[name] = present


def _keeps_replaced(backend: Any) -> bool:
    """Does this backend keep a value it replaces? keyring's Windows Credential Manager backend
    moves the old value to a second credential, "api-key@Vantage/<name>", before writing the
    new one, so a replaced key would stay on the machine."""
    return callable(getattr(backend, "_compound_name", None))


def set_key(name: str, value: Any) -> None:
    """Save (or replace) the key for name. Refuses when there is no secure store."""
    _spec(name)
    text = clean_value(value)
    store = _current()
    if store is None:
        raise NoSecureStore(NO_STORE)
    with _write_lock:
        old: str | None = None
        removed = False
        try:
            if _keeps_replaced(store.backend):
                # removes both credentials, so nothing of the old key is left behind
                old = store.backend.get_password(_service(name), USER)
                _delete_quietly(store.backend, name)
                removed = True
            store.backend.set_password(_service(name), USER, text)
        except Exception as exc:
            with _lock:
                _known.pop(name, None)  # it may or may not have been written
            failure = _failure("save", store, exc)
            if removed and old is not None and not _put_back(store, name, old):
                failure = CredentialError(
                    f"Vantage could not save the key in {store.label}, and the key saved before was "
                    "removed. Save the key again."
                )
            raise failure from None
        _wrote(name, True)


def _put_back(store: _Store, name: str, old: str) -> bool:
    """Save the old key again after a replace that removed it first failed to save the new one."""
    try:
        store.backend.set_password(_service(name), USER, old)
    except Exception:
        return False
    return True


def _delete_quietly(backend: Any, name: str) -> None:
    try:
        backend.delete_password(_service(name), USER)
    except Exception as exc:
        if exc.__class__.__name__ != "PasswordDeleteError":  # that one means there was nothing to remove
            raise


def delete_key(name: str) -> None:
    """Remove the key for name. Removing a key that is not set is not an error."""
    _spec(name)
    store = _current()
    if store is None:
        raise NoSecureStore(NO_STORE)
    with _write_lock:
        try:
            _delete_quietly(store.backend, name)
        except Exception as exc:
            with _lock:
                _known.pop(name, None)
            raise _failure("remove", store, exc) from None
        _wrote(name, False)


def _get(name: str) -> str | None:
    """The stored value for name (None when there is none or no store); CredentialError when the store fails."""
    _spec(name)
    store = _current()
    if store is None:
        return None
    with _lock:
        generation = _generation
    try:
        value = store.backend.get_password(_service(name), USER)
    except Exception as exc:
        raise _failure("read", store, exc) from None
    _remember(name, bool(value), generation)
    return value or None


def is_set(name: str) -> bool | None:
    """Whether a key is saved for name, asking the store; None when it could not be asked (e.g. it is locked).

    The value is looked at only to see that it is there and is not kept.
    """
    _spec(name)
    try:
        return _get(name) is not None
    except CredentialError:
        return None


def read_key(name: str) -> str | None:
    """The saved key for name, or None. Only keyed sources use it, through registry.RunKeys, once per run."""
    return _get(name)


def key_states(names: Iterable[str]) -> dict[str, bool | str]:
    """For planning a run: whether each key is set (True / False), or the store's reason it could not tell.

    Uses what is already known and asks the store only about the rest, stopping at the first
    failure so a locked store is asked (and the person prompted to unlock it) once at most.
    Without a secure store every key counts as not set.
    """
    out: dict[str, bool | str] = {}
    failure: str | None = None
    for name in dict.fromkeys(names):
        _spec(name)
        with _lock:
            known = _known.get(name)
        if known is not None:
            out[name] = known
        elif failure is not None:
            out[name] = failure
        else:
            try:
                out[name] = _get(name) is not None
            except CredentialError as exc:
                failure = out[name] = str(exc)
    return out


def overview(sources: Iterable[tuple[str, str, str | None]]) -> dict[str, Any]:
    """The /keys answer. sources are (id, name, needs_key) for every source in the engine.

    Lists the key-based services at least one source uses, in KEYS order, each with
    whether a key is set (true, false, or null when the store could not be asked). Every
    key is asked about afresh; after the first failure the rest are not asked (they would
    fail the same way, and a locked store would ask the person to unlock it each time), and
    the store's message says why.
    """
    users: dict[str, list[dict[str, str]]] = {}
    for source_id, source_name, needs in sources:
        if needs:
            users.setdefault(needs, []).append({"id": source_id, "name": source_name})
    info = store_info()
    failure: str | None = None
    keys = []
    for name, spec in KEYS.items():
        if name not in users:
            continue
        state: bool | None = False
        if info["available"] and failure is None:
            try:
                state = _get(name) is not None
            except CredentialError as exc:
                failure, state = str(exc), None
        elif failure is not None:
            state = None
        keys.append(
            {
                "name": name,
                "service": spec.service,
                "adds": spec.adds,
                "where": spec.where,
                "set": state,
                "sources": users[name],
            }
        )
    if failure is not None:
        info = {**info, "message": failure}
    return {"store": info, "keys": keys}
