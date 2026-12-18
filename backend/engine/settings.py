"""Backend settings (BackendSettings in src/engine/types.ts): validation and persistence."""
from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

log = logging.getLogger("vantage.settings")

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
PROXY_SCHEMES = ("http", "https", "socks5", "socks5h")

TIMEOUT_RANGE = (3.0, 60.0)
CONCURRENCY_RANGE = (1, 64)
MAX_ENTITIES_RANGE = (50, 2000)
USER_AGENT_MAX = 300


class SettingsError(ValueError):
    """A setting failed validation; the message is shown to the person as is."""


class SettingsSaveError(Exception):
    """settings.json could not be written. The settings in effect stay as they were."""


@dataclass(frozen=True)
class Settings:
    proxy: str | None = None
    user_agent: str = DEFAULT_USER_AGENT
    timeout: float = 10.0
    concurrency: int = 16
    disabled_sources: tuple[str, ...] = field(default_factory=tuple)
    max_entities: int = 500

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["disabled_sources"] = list(self.disabled_sources)
        return d


def check_proxy(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise SettingsError("Proxy must be a URL or null.")
    text = value.strip()
    if not text:
        return None
    if len(text) > 2048 or any(ord(c) < 0x21 for c in text):
        raise SettingsError("Proxy URL contains characters that are not allowed.")
    parts = urlsplit(text)
    if parts.scheme.lower() not in PROXY_SCHEMES:
        raise SettingsError("Proxy must start with http://, https://, socks5:// or socks5h://.")
    try:
        port = parts.port
    except ValueError:
        raise SettingsError("Proxy port is not a valid number.") from None
    if not parts.hostname:
        raise SettingsError("Proxy URL needs a host, e.g. socks5://127.0.0.1:9050.")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise SettingsError("Proxy URL should only have a scheme, host and port.")
    if port is not None and not 1 <= port <= 65535:
        raise SettingsError("Proxy port is out of range.")
    return text


def check_user_agent(value: Any) -> str:
    if not isinstance(value, str):
        raise SettingsError("User agent must be text.")
    text = value.strip()
    if not 1 <= len(text) <= USER_AGENT_MAX:
        raise SettingsError(f"User agent must be 1 to {USER_AGENT_MAX} characters.")
    # header values must be printable ASCII; CR/LF in particular would let a value inject headers
    if any(not 0x20 <= ord(c) <= 0x7E for c in text):
        raise SettingsError("User agent can only contain printable ASCII characters.")
    return text


def _number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SettingsError(f"{label} must be a number.")
    return float(value)


def check_timeout(value: Any) -> float:
    n = _number(value, "Timeout")
    lo, hi = TIMEOUT_RANGE
    if not lo <= n <= hi:
        raise SettingsError(f"Timeout must be between {lo:g} and {hi:g} seconds.")
    return n


def _whole(value: Any, label: str, bounds: tuple[int, int]) -> int:
    n = _number(value, label)
    if not n.is_integer():
        raise SettingsError(f"{label} must be a whole number.")
    lo, hi = bounds
    if not lo <= n <= hi:
        raise SettingsError(f"{label} must be between {lo} and {hi}.")
    return int(n)


def check_concurrency(value: Any) -> int:
    return _whole(value, "Concurrency", CONCURRENCY_RANGE)


def check_max_entities(value: Any) -> int:
    return _whole(value, "Result cap", MAX_ENTITIES_RANGE)


def check_disabled(value: Any, known: Iterable[str]) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise SettingsError("Disabled sources must be a list of source ids.")
    known_set = set(known)
    unknown = [v for v in value if v not in known_set]
    if unknown:
        raise SettingsError(f"Unknown source: {unknown[0]}")
    return tuple(dict.fromkeys(value))


def apply_patch(current: Settings, patch: dict[str, Any], known_sources: Iterable[str]) -> Settings:
    """Validate a partial update and return the merged settings. Unknown keys are rejected."""
    if not isinstance(patch, dict):
        raise SettingsError("Settings must be a JSON object.")
    checks = {
        "proxy": check_proxy,
        "user_agent": check_user_agent,
        "timeout": check_timeout,
        "concurrency": check_concurrency,
        "max_entities": check_max_entities,
        "disabled_sources": lambda v: check_disabled(v, known_sources),
    }
    unknown = [k for k in patch if k not in checks]
    if unknown:
        raise SettingsError(f"Unknown setting: {unknown[0]}")
    changes = {key: checks[key](value) for key, value in patch.items()}
    return replace(current, **changes)


def from_stored(data: Any, known_sources: Iterable[str]) -> Settings:
    """Load what was on disk, keeping every field that is still valid and defaulting the rest."""
    base = Settings()
    if not isinstance(data, dict):
        return base
    known = list(known_sources)
    merged = base
    for key, value in data.items():
        if key == "disabled_sources" and isinstance(value, list):
            # sources can disappear between versions; forget those rather than reject the file
            value = [v for v in value if v in known]
        try:
            merged = apply_patch(merged, {key: value}, known)
        except SettingsError as exc:
            log.warning("ignoring stored setting %s: %s", key, exc)
    return merged


# Kept in settings.json next to the settings but not part of BackendSettings: the active
# sources whose off-by-default has already been applied, so one the person turned on stays
# on, and one that arrives in a later version still starts off.
ACTIVE_SEEN_KEY = "active_seen"


def with_active_defaults(
    settings: Settings, active: Iterable[str], seen: Iterable[str]
) -> tuple[Settings, tuple[str, ...]]:
    """Switch off every active source not seen before. Returns the settings and the new seen list."""
    seen_list = list(dict.fromkeys(seen))
    fresh = [a for a in dict.fromkeys(active) if a not in seen_list]
    if not fresh:
        return settings, tuple(seen_list)
    disabled = tuple(dict.fromkeys([*settings.disabled_sources, *fresh]))
    return replace(settings, disabled_sources=disabled), tuple([*seen_list, *fresh])


class SettingsStore:
    """Holds the live settings and writes them to <data dir>/settings.json when one is configured.

    active_sources are the ids of sources that start switched off (in disabled_sources) until
    the person turns them on: those that touch the target directly and those that spend paid
    API credits. Each is switched off once; the person's choice sticks after that.
    """

    def __init__(self, data_dir: Path | None, known_sources: Iterable[str], active_sources: Iterable[str] = ()):
        self._path = data_dir / "settings.json" if data_dir else None
        self._known = list(known_sources)
        self._lock = threading.Lock()
        stored, seen = self._load()
        active = [a for a in active_sources if a in self._known]
        # sources that no longer exist drop out of the seen list, like they do from disabled_sources
        self._current, self._seen = with_active_defaults(stored, active, [s for s in seen if s in self._known])

    @property
    def current(self) -> Settings:
        return self._current

    def update(self, patch: dict[str, Any]) -> Settings:
        with self._lock:
            updated = apply_patch(self._current, patch, self._known)
            try:
                self._save(updated)
            except OSError as exc:
                log.warning("could not write %s: %s", self._path, exc)
                raise SettingsSaveError(f"Settings could not be saved ({exc.strerror or exc}).") from exc
            self._current = updated
            return updated

    def _load(self) -> tuple[Settings, list[str]]:
        if not self._path or not self._path.is_file():
            return Settings(), []
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("settings file unreadable, using defaults: %s", exc)
            return Settings(), []
        seen: list[str] = []
        if isinstance(data, dict):
            data = dict(data)
            raw_seen = data.pop(ACTIVE_SEEN_KEY, [])
            if isinstance(raw_seen, list):
                seen = [v for v in raw_seen if isinstance(v, str)]
        return from_stored(data, self._known), seen

    def _save(self, settings: Settings) -> None:
        if not self._path:
            return
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps({**settings.to_dict(), ACTIVE_SEEN_KEY: list(self._seen)}, indent=2)
        # write to a sibling temp file and swap it in, so a crash never leaves half a file
        fd, tmp = tempfile.mkstemp(prefix=".settings-", suffix=".json", dir=self._path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
            os.replace(tmp, self._path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
