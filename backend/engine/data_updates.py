"""Data updates: fresh copies of the lists Vantage bundles, fetched by the engine through the proxy.

The lists (LISTS):
- the offline IP databases, DB-IP Lite country and ASN (engine/geo_offline.py), published monthly;
- the WhatsMyName site list that the WhatsMyName source checks (engine/transforms/footprint.py);
- the technology fingerprints (engine/transforms/net_tech.py), listed so the page can say why
  they are never updated: later Wappalyzer releases are no longer MIT licensed.

Nothing is fetched on its own. When the person asks (POST /data/update), each list is fetched
through engine/net.py with their settings (proxy or Tor, user agent), checked, and saved to
<app data>/lists/<file>, with what is known about it in <app data>/lists/manifest.json. The
bundled copies are never changed.

The newer copy is used, at engine start and right after an update:
- IP databases: by the build date inside each file (geo_offline picks among the folders);
- WhatsMyName: the updated copy when it was fetched after the bundled copy was made (the bundled
  file's modification time, which is when the release was built). A newer release therefore
  brings its own, newer list back into use.

install() adds GET /data and POST /data/update to the app.
"""
from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import datetime as dt
import hashlib
import json
import logging
import os
import sys
import tempfile
import time
import zlib
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import geo_offline
from .net import BadResponse, FetchError, Limiter, Net
from .settings import Settings

log = logging.getLogger("vantage.data_updates")

BUNDLED_DIR = geo_offline.BUNDLED_DIR
LISTS_FOLDER = "lists"
MANIFEST = "manifest.json"

DBIP_URL = "https://download.db-ip.com/free/dbip-{kind}-lite-{month}.mmdb.gz"
WMN_URL = "https://raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json"
WMN_FILE = "wmn-data.json"
TECH_FILE = "technologies.json"

MAX_GZIP = 48 * 1024 * 1024
MAX_MMDB = 160 * 1024 * 1024
MAX_WMN = 8 * 1024 * 1024
MIN_WMN_SITES = 100  # fewer entries than this is a broken or truncated list, not an update
# Downloads are several megabytes and may go through Tor: allow more than a lookup gets.
DOWNLOAD_TIMEOUT = 120.0


class UpdateError(Exception):
    """A list that could not be updated. The message is shown next to it."""

    def __init__(self, message: str, limited: bool = False):
        super().__init__(message)
        self.limited = limited


class UpdatesUnavailable(Exception):
    """Updates cannot run at all (no data folder, one already running). status is the HTTP code."""

    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class DataList:
    id: str
    name: str
    description: str
    file: str
    source: str
    licence: str
    credit: str  # one sentence the page shows, as each licence asks
    updatable: bool = True
    note: str | None = None


LISTS: tuple[DataList, ...] = (
    DataList(
        "ip_country",
        "IP country database",
        "Which country an IP address is in, answered on this machine.",
        geo_offline.COUNTRY_FILE,
        "db-ip.com",
        "CC BY 4.0",
        "IP Geolocation by DB-IP (db-ip.com), CC BY 4.0.",
    ),
    DataList(
        "ip_asn",
        "IP network database",
        "Which network an IP address belongs to (AS number and holder), answered on this machine.",
        geo_offline.ASN_FILE,
        "db-ip.com",
        "CC BY 4.0",
        "IP Geolocation by DB-IP (db-ip.com), CC BY 4.0.",
    ),
    DataList(
        "whatsmyname",
        "WhatsMyName site list",
        "The sites the WhatsMyName source checks for a profile.",
        WMN_FILE,
        "WhatsMyName",
        "CC BY-SA 4.0",
        "Site list by the WhatsMyName project and its contributors, CC BY-SA 4.0.",
    ),
    DataList(
        "technologies",
        "Technology fingerprints",
        "Patterns that recognise the software a website runs on.",
        TECH_FILE,
        "Wappalyzer 6.10.54",
        "MIT",
        "Technology fingerprints from Wappalyzer 6.10.54, MIT License.",
        updatable=False,
        note="Kept at Wappalyzer 6.10.54, the last release under the MIT License. Later releases are GPL-3.0, so this list is not updated.",
    ),
)
BY_ID = {d.id: d for d in LISTS}
GEO_KIND = {"ip_country": "country", "ip_asn": "asn"}


# ---------------------------------------------------------------- small helpers
def _utc(ts: Any) -> dt.datetime | None:
    if isinstance(ts, bool) or not isinstance(ts, (int, float)):
        return None
    try:
        return dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def edition(built: int) -> str:
    """How DB-IP names an edition: by its month, e.g. "December 2026"."""
    when = _utc(built)
    return when.strftime("%B %Y") if when else "unknown"


def iso(ts: float) -> str:
    when = _utc(ts)
    return when.replace(microsecond=0).isoformat().replace("+00:00", "Z") if when else ""


def day(ts: float | None) -> str | None:
    when = _utc(ts) if ts else None
    return when.date().isoformat() if when else None


def months_to_try(now: float) -> list[str]:
    """This month and the one before (DB-IP publishes early each month), newest first."""
    today = dt.datetime.fromtimestamp(now, tz=dt.timezone.utc).date()
    last = today.replace(day=1) - dt.timedelta(days=1)
    return [f"{today:%Y-%m}", f"{last:%Y-%m}"]


def gunzip(data: bytes, limit: int) -> bytes:
    """A gzip file's content, refusing anything that would grow past limit bytes."""
    inflater = zlib.decompressobj(zlib.MAX_WBITS | 16)
    try:
        out = inflater.decompress(data, limit + 1)
    except zlib.error:
        raise UpdateError("The download is not a valid gzip file.") from None
    if len(out) > limit or inflater.unconsumed_tail:
        raise UpdateError("The download unpacks to more than Vantage accepts.")
    if not inflater.eof:
        raise UpdateError("The download was cut off.")
    return out


def replace_file(src: Path | str, dst: Path | str, tries: int = 6) -> None:
    """os.replace, retried briefly on Windows, where a reader that has the target open for a
    moment (a GET /data reading a file's date, an antivirus scan) makes it fail with access denied."""
    for attempt in range(tries):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if sys.platform != "win32" or attempt == tries - 1:
                raise
            time.sleep(0.05 * (attempt + 1))


def write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}-", suffix=".part", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        replace_file(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _file_sha256(path: Path) -> str | None:
    try:
        return _sha256(path.read_bytes())
    except OSError:
        return None


def _mtime(path: Path) -> float | None:
    try:
        return path.stat().st_mtime
    except OSError:
        return None


# ---------------------------------------------------------------- WhatsMyName hooks
def _wmn_check(path: Path) -> int:
    """How many usable sites a WhatsMyName file holds (0 when none), without putting it in use."""
    from .transforms import footprint

    sites, _ = footprint.load_wmn(path)
    return len(sites)


def _wmn_use(path: Path) -> int:
    from .transforms import footprint

    return footprint.use_wmn(path)  # it also rewrites the source's site count


def _wmn_count() -> int | None:
    try:
        from .transforms import footprint
    except ImportError:
        return None
    return len(getattr(footprint, "WMN_SITES", ()) or ()) or None


@dataclass
class Hooks:
    """How updated lists reach the code that reads them (replaceable in tests)."""

    wmn_check: Callable[[Path], int] = _wmn_check
    wmn_use: Callable[[Path], int] = _wmn_use
    wmn_count: Callable[[], int | None] = _wmn_count


# ---------------------------------------------------------------- the service
class DataUpdates:
    def __init__(
        self,
        settings: Callable[[], Settings],
        data_dir: Path | None,
        *,
        bundled_dir: Path = BUNDLED_DIR,
        transport: httpx.AsyncBaseTransport | None = None,
        geo: geo_offline.GeoDatabases | None = None,
        hooks: Hooks | None = None,
        now: Callable[[], float] = time.time,
    ):
        self._settings = settings
        self.folder = data_dir / LISTS_FOLDER if data_dir else None
        self._bundled = bundled_dir
        self._transport = transport
        self._geo = geo if geo is not None else geo_offline.DATABASES
        self._hooks = hooks or Hooks()
        self._now = now
        self._lock = asyncio.Lock()
        self._wmn_in_use = "bundled"
        self.updating = False
        self._manifest = self._load_manifest()
        if self.folder is not None:
            self._geo.set_folders([self._bundled, self.folder])

    # -- manifest
    def _load_manifest(self) -> dict[str, dict[str, Any]]:
        if self.folder is None:
            return {}
        try:
            data = json.loads((self.folder / MANIFEST).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as exc:
            log.warning("data update manifest unreadable, starting afresh: %s", exc)
            return {}
        if not isinstance(data, dict):
            return {}
        return {k: v for k, v in data.items() if k in BY_ID and isinstance(v, dict)}

    def _save_manifest(self) -> None:
        if self.folder is None:
            return
        try:
            write_atomic(self.folder / MANIFEST, json.dumps(self._manifest, indent=2).encode("utf-8"))
        except OSError as exc:
            log.warning("could not write the data update manifest: %s", exc)

    def _entry(self, list_id: str) -> dict[str, Any]:
        return self._manifest.setdefault(list_id, {})

    # -- which copy is in use
    def _wmn_updated_is_newer(self) -> bool:
        if self.folder is None:
            return False
        path = self.folder / WMN_FILE
        stamp = self._manifest.get("whatsmyname", {}).get("stamp")
        if not path.is_file() or not isinstance(stamp, (int, float)):
            return False
        bundled = _mtime(self._bundled / WMN_FILE)
        return bundled is None or stamp > bundled

    def apply_saved(self) -> None:
        """Put the newer copies in use (at engine start). IP databases choose by themselves."""
        if self.folder is None or not self._wmn_updated_is_newer():
            return
        try:
            if self._hooks.wmn_use(self.folder / WMN_FILE) > 0:
                self._wmn_in_use = "updated"
            else:
                log.warning("the updated WhatsMyName list has no usable site; the bundled one stays in use")
        except Exception as exc:  # noqa: BLE001  a bad saved copy must never stop the engine starting
            log.warning("the updated WhatsMyName list could not be loaded: %s", exc)

    # -- overview
    def overview(self) -> dict[str, Any]:
        return {
            "available": self.folder is not None,
            "message": None if self.folder is not None else "Updates need the app's data folder, and this engine was started without one.",
            "updating": self.updating,
            "lists": [self._describe(d) for d in LISTS],
        }

    def _describe(self, spec: DataList) -> dict[str, Any]:
        entry = self._manifest.get(spec.id, {})
        info: dict[str, Any] = {
            "id": spec.id,
            "name": spec.name,
            "description": spec.description,
            "source": spec.source,
            "licence": spec.licence,
            "credit": spec.credit,
            "updatable": spec.updatable and self.folder is not None,
            "note": spec.note,
            "in_use": "missing",
            "version": None,
            "bundled": None,
            "updated": None,
            "detail": None,
            "checked": entry.get("checked"),
            "error": entry.get("error"),
        }
        if spec.id in GEO_KIND:
            kind = GEO_KIND[spec.id]
            info["bundled"] = day(geo_offline.peek_built(kind, self._bundled / spec.file))
            if self.folder is not None:
                info["updated"] = day(geo_offline.peek_built(kind, self.folder / spec.file))
            db = self._geo.database(kind)
            if db is not None:
                info["version"] = db.built_date
                info["in_use"] = "updated" if self.folder is not None and db.path == self.folder / spec.file else "bundled"
            elif not geo_offline.maxminddb_available():
                info["detail"] = "The maxminddb package is missing, so the database cannot be read."
        elif spec.id == "whatsmyname":
            bundled = self._bundled / spec.file
            info["bundled"] = day(_mtime(bundled)) if bundled.is_file() else None
            if self.folder is not None and (self.folder / spec.file).is_file():
                info["updated"] = day(entry.get("stamp")) if isinstance(entry.get("stamp"), (int, float)) else None
            info["in_use"] = self._wmn_in_use if (self._wmn_in_use == "updated" or bundled.is_file()) else "missing"
            info["version"] = info["updated"] if self._wmn_in_use == "updated" else info["bundled"]
            count = self._hooks.wmn_count()
            info["detail"] = f"{count} sites in use." if count else None
        elif (self._bundled / spec.file).is_file():
            info["in_use"] = "bundled"  # fixed lists: the note says which release
        return info

    # -- updating
    async def update(self, ids: list[str] | None = None) -> dict[str, Any]:
        if self.folder is None:
            raise UpdatesUnavailable(self.overview()["message"], 503)
        if ids is not None and not ids:
            raise UpdatesUnavailable("Choose at least one list to update.", 422)
        unknown = [i for i in ids or () if i not in BY_ID]
        if unknown:
            raise UpdatesUnavailable(f"Unknown list: {unknown[0]}", 422)
        if self._lock.locked():
            raise UpdatesUnavailable("An update is already running.", 409)
        wanted = [d for d in LISTS if d.updatable and (not ids or d.id in ids)]
        results: list[dict[str, Any]] = []
        async with self._lock:
            self.updating = True
            try:
                settings = dataclasses.replace(self._settings(), timeout=DOWNLOAD_TIMEOUT)
                async with Net(settings, Limiter(2), transport=self._transport) as net:
                    for spec in wanted:  # one at a time: these are big files from small projects
                        results.append(await self._update_one(spec, net))
            finally:
                self.updating = False
                await asyncio.to_thread(self._save_manifest)
        return {**(await asyncio.to_thread(self.overview)), "results": results}

    async def _update_one(self, spec: DataList, net: Net) -> dict[str, Any]:
        entry = self._entry(spec.id)
        entry["checked"] = iso(self._now())
        try:
            if spec.id in GEO_KIND:
                outcome, message = await self._update_geo(spec, GEO_KIND[spec.id], net)
            else:
                outcome, message = await self._update_wmn(spec, net)
        except UpdateError as exc:
            entry["error"] = str(exc)
            return {"id": spec.id, "outcome": "limited" if exc.limited else "failed", "message": str(exc)}
        except FetchError as exc:
            message = f"Could not download it: {exc}."
            entry["error"] = message
            return {"id": spec.id, "outcome": "failed", "message": message}
        except OSError as exc:
            message = f"The new copy could not be saved ({exc.strerror or exc})."
            entry["error"] = message
            return {"id": spec.id, "outcome": "failed", "message": message}
        entry["error"] = None
        return {"id": spec.id, "outcome": outcome, "message": message}

    def _answer_problem(self, status: int, who: str) -> UpdateError:
        if status in (403, 429):
            return UpdateError(f"{who} is limiting downloads from this address. Try again later.", limited=True)
        return UpdateError(f"{who} answered HTTP {status}.")

    async def _update_geo(self, spec: DataList, kind: str, net: Net) -> tuple[str, str]:
        assert self.folder is not None
        current = await asyncio.to_thread(self._geo.database, kind)
        have = current.built_month if current else None
        for month in months_to_try(self._now()):
            if have and have >= month:
                return "current", f"Already the newest edition ({edition(current.built)})."
            url = DBIP_URL.format(kind=kind, month=month)
            res = await net.get(url, headers={"Accept": "application/gzip, application/octet-stream"}, max_bytes=MAX_GZIP)
            if res.status == 404:
                continue  # not published yet this month
            if not res.ok:
                raise self._answer_problem(res.status, "DB-IP")
            if res.truncated:
                raise UpdateError("The download was larger than Vantage accepts.")
            raw = res.body
            if raw[:2] == b"\x1f\x8b":
                raw = await asyncio.to_thread(gunzip, raw, MAX_MMDB)
            try:
                fresh = await asyncio.to_thread(geo_offline.open_bytes, kind, raw, self._now())
            except geo_offline.DatabaseError as exc:
                raise UpdateError(str(exc)) from None
            fresh.reader.close()
            if current is not None and fresh.built <= current.built:
                return "current", f"Already the newest edition ({edition(current.built)})."
            await asyncio.to_thread(write_atomic, self.folder / spec.file, raw)
            await asyncio.to_thread(self._geo.reload)
            entry = self._entry(spec.id)
            entry.update({"fetched": iso(self._now()), "stamp": fresh.built, "sha256": _sha256(raw), "url": url})
            return "updated", f"Updated to the {edition(fresh.built)} edition."
        if current is not None:
            return "current", f"Already the newest edition ({edition(current.built)})."
        raise UpdateError("DB-IP has no edition to download right now. Try again in a few days.")

    async def _update_wmn(self, spec: DataList, net: Net) -> tuple[str, str]:
        assert self.folder is not None
        entry = self._entry(spec.id)
        target = self.folder / spec.file
        headers = {"Accept": "application/json"}
        if entry.get("etag") and target.is_file():
            headers["If-None-Match"] = str(entry["etag"])
        res = await net.get(WMN_URL, headers=headers, max_bytes=MAX_WMN)
        if res.status == 304:
            return "current", "Already the newest list."
        if not res.ok:
            raise self._answer_problem(res.status, "GitHub")
        try:
            data = res.json()
        except BadResponse as exc:
            raise UpdateError(f"The list could not be read ({exc}).") from None
        sites = data.get("sites") if isinstance(data, dict) else None
        if not isinstance(sites, list) or len(sites) < MIN_WMN_SITES:
            raise UpdateError("The downloaded list looks incomplete, so the current one stays in use.")
        digest = _sha256(res.body)
        etag = res.headers.get("etag")
        known = {_file_sha256(self._bundled / spec.file)}
        if target.is_file():
            known.add(entry.get("sha256"))
        if digest in known:
            if etag:
                entry["etag"] = etag
            return "current", "Already the newest list."
        part = self.folder / f".{spec.file}.new"
        await asyncio.to_thread(write_atomic, part, res.body)
        try:
            usable = await asyncio.to_thread(self._hooks.wmn_check, part)
            if usable <= 0:
                raise UpdateError("The downloaded list has no site Vantage can check, so the current one stays in use.")
            await asyncio.to_thread(replace_file, part, target)
        finally:
            with contextlib.suppress(OSError):
                part.unlink()
        entry.update({"fetched": iso(self._now()), "stamp": self._now(), "sha256": digest, "etag": etag, "url": WMN_URL})
        added = await asyncio.to_thread(self._hooks.wmn_use, target)
        self._wmn_in_use = "updated" if added > 0 else self._wmn_in_use
        return "updated", f"Updated: {usable} sites to check."


# ---------------------------------------------------------------- HTTP
class UpdateBody(BaseModel):
    ids: list[str] | None = Field(default=None, max_length=len(LISTS))


def install(
    app: FastAPI,
    settings: Callable[[], Settings],
    data_dir: Path | None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    service: DataUpdates | None = None,
) -> DataUpdates:
    """Add GET /data and POST /data/update to a FastAPI app; newer saved copies are put in use
    when the app starts."""
    updates = service or DataUpdates(settings, data_dir, transport=transport)

    @contextlib.asynccontextmanager
    async def lifespan(_: Any) -> AsyncIterator[None]:
        await asyncio.to_thread(updates.apply_saved)
        yield

    router = APIRouter(lifespan=lifespan)

    @router.get("/data")
    async def data_overview() -> dict[str, Any]:
        return await asyncio.to_thread(updates.overview)

    @router.post("/data/update")
    async def data_update(body: UpdateBody | None = None) -> dict[str, Any]:
        return await updates.update(body.ids if body else None)

    async def unavailable(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, UpdatesUnavailable)
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    app.add_exception_handler(UpdatesUnavailable, unavailable)
    app.include_router(router)
    app.state.data_updates = updates
    return updates
