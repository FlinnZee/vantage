"""The offline IP database: the country and network (AS) of an address, without asking anyone.

Vantage bundles DB-IP's free "IP to Country Lite" and "IP to ASN Lite" databases (MMDB format,
https://db-ip.com, Creative Commons Attribution 4.0; attribution: "IP Geolocation by DB-IP").
They are read with the maxminddb package. The IP geolocation source asks this module first, so
the address being looked up only goes to an online service when the database does not know it.

Each database can exist twice:
- the bundled copy, engine/data/<file>, put there by the release build;
- an updated copy, <app data>/lists/<file>, written by a data update (engine/data_updates.py).
The copy with the newer build date is used. A missing, unreadable or wrong file is skipped,
and with neither copy usable the lookup answers None, so the caller goes online as in 2.0.

Lookups are microseconds; the files are read whole into memory (about 8 MB each) on first use,
so an update can replace them on disk at any time, Windows included.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import io
import ipaddress
import json
import logging
import re
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from .registry import Result
from .types import Edge, Entity, Finding, GeoPoint, asn_value

log = logging.getLogger("vantage.geo_offline")

BUNDLED_DIR = Path(__file__).resolve().parent / "data"
COUNTRY_FILE = "dbip-country-lite.mmdb"
ASN_FILE = "dbip-asn-lite.mmdb"
CENTROIDS = BUNDLED_DIR / "country_centroids.json"

PROVIDER = "DB-IP Lite"
ATTRIBUTION = "IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0"
NOTE = "Answered from the offline IP database (DB-IP Lite); the address was not sent to any service."
KINDS = {"country": ("country", COUNTRY_FILE), "asn": ("asn", ASN_FILE)}
# What each kind of database may say it is (its metadata's database_type, without a trailing
# "(compat=...)"): DB-IP's own names, and MaxMind's for the same record layout.
TYPES = {
    "country": frozenset({"dbip-country-lite", "dbip-country", "geolite2-country", "geoip2-country"}),
    "asn": frozenset({"dbip-asn-lite", "dbip-asn", "geolite2-asn"}),
}
_COMPAT = re.compile(r"\s*\(compat=[\w.-]+\)\s*$", re.I)
# A database is rebuilt monthly and published days later; one dated further ahead than this is
# broken or from a computer whose clock is wrong, and would win "newest" until that date.
MAX_AHEAD = 3 * 86400


class DatabaseError(Exception):
    """A file that is not a usable database of the expected kind. The message can be shown."""


class MmdbReader(Protocol):
    """What this module needs from a maxminddb Reader (tests can stand in a fake)."""

    def get(self, ip_address: str) -> Any: ...

    def metadata(self) -> Any: ...

    def close(self) -> None: ...


@dataclass(frozen=True)
class Database:
    kind: str  # "country" or "asn"
    reader: MmdbReader
    built: int  # build time, seconds since the epoch (the file's metadata)
    database_type: str
    path: Path | None = None

    @property
    def built_date(self) -> str:
        return utc_date(self.built) or "unknown"

    @property
    def built_month(self) -> str:
        return self.built_date[:7]


def utc_date(ts: float | None) -> str | None:
    """YYYY-MM-DD for a time in seconds since the epoch; None when it is not a date at all."""
    if ts is None or isinstance(ts, bool):
        return None
    try:
        return dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def maxminddb_available() -> bool:
    try:
        import maxminddb  # noqa: F401
    except ImportError:
        return False
    return True


def _shipped(path: Path | None) -> bool:
    return path is not None and path.parent.resolve() == BUNDLED_DIR


def _check(kind: str, reader: MmdbReader, path: Path | None, now: float | None = None) -> Database:
    meta = reader.metadata()
    database_type = str(getattr(meta, "database_type", "") or "")
    built = getattr(meta, "build_epoch", None)
    if _COMPAT.sub("", database_type).strip().lower() not in TYPES[kind]:
        reader.close()
        raise DatabaseError(f"This is a {database_type or 'unknown'} database, not an IP {kind} database.")
    if isinstance(built, bool) or not isinstance(built, int) or built <= 0 or utc_date(built) is None:
        reader.close()
        raise DatabaseError("The database does not say when it was built.")
    today = time.time() if now is None else now
    # The copy that ships with the app is trusted: on a computer whose clock is behind, refusing it
    # would send every address to the online services instead.
    if built > today + MAX_AHEAD and not _shipped(path):
        reader.close()
        raise DatabaseError(
            f"The database says it was built on {utc_date(built)}, which is later than today's date on this computer. "
            "Check the computer's date and try again."
        )
    if int(getattr(meta, "ip_version", 6)) != 6:
        reader.close()
        raise DatabaseError("The database only covers IPv4 addresses.")
    return Database(kind=kind, reader=reader, built=built, database_type=database_type, path=path)


def open_file(kind: str, path: Path) -> Database:
    """Open a database file of the given kind, read whole into memory."""
    try:
        import maxminddb
    except ImportError:
        raise DatabaseError("The maxminddb package is not installed.") from None
    try:
        reader = maxminddb.open_database(str(path), maxminddb.MODE_MEMORY)
    except (OSError, ValueError) as exc:  # maxminddb.InvalidDatabaseError is a RuntimeError subclass in some versions
        raise DatabaseError(f"{path.name} could not be read ({exc}).") from None
    except RuntimeError as exc:
        raise DatabaseError(f"{path.name} is not a valid database ({exc}).") from None
    return _check(kind, reader, path)


def open_bytes(kind: str, data: bytes, now: float | None = None) -> Database:
    """Check a downloaded database before it is saved. Raises DatabaseError when it is unusable."""
    try:
        import maxminddb
    except ImportError:
        raise DatabaseError("The maxminddb package is not installed.") from None
    try:
        reader = maxminddb.open_database(io.BytesIO(data), maxminddb.MODE_FD)
    except (OSError, ValueError, RuntimeError) as exc:
        raise DatabaseError(f"The download is not a valid database ({exc}).") from None
    return _check(kind, reader, None, now)


_PEEKED: dict[tuple[str, str, int, int], int | None] = {}


def peek_built(kind: str, path: Path) -> int | None:
    """The build time of a database file without loading it (None when it is not a usable one).
    Remembered per file size and modification time, so asking again costs a stat."""
    try:
        st = path.stat()
    except OSError:
        return None
    key = (kind, str(path), st.st_size, st.st_mtime_ns)
    if key not in _PEEKED:
        try:
            import maxminddb
        except ImportError:
            return None
        try:
            reader = maxminddb.open_database(str(path), maxminddb.MODE_FILE)
        except (OSError, ValueError, RuntimeError):
            _PEEKED[key] = None
        else:
            try:
                _PEEKED[key] = _check(kind, reader, path).built
            except DatabaseError:
                _PEEKED[key] = None
            finally:
                reader.close()
    return _PEEKED[key]


# ---------------------------------------------------------------- answers
@dataclass(frozen=True)
class OfflineGeo:
    country_code: str | None
    country: str | None
    continent: str | None
    lat: float | None
    lon: float | None
    asn: str | None  # "AS64500"
    holder: str | None
    built: str  # the newest build date of the databases that answered, YYYY-MM-DD


_CENTROIDS: dict[str, dict[str, Any]] | None = None


def centroid(code: str) -> dict[str, Any] | None:
    global _CENTROIDS
    if _CENTROIDS is None:
        try:
            _CENTROIDS = json.loads(CENTROIDS.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("country centroids not loaded: %s", exc)
            _CENTROIDS = {}
    entry = _CENTROIDS.get(code.upper())
    return entry if isinstance(entry, dict) else None


def _text(value: Any, limit: int = 120) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text[:limit] or None


def _english(block: Any) -> str | None:
    names = block.get("names") if isinstance(block, dict) else None
    return _text(names.get("en")) if isinstance(names, dict) else None


def parse_country(record: Any) -> tuple[str | None, str | None, str | None]:
    """(ISO code, English name, continent name) from a GeoLite2-style country record."""
    if not isinstance(record, dict):
        return None, None, None
    country = record.get("country")
    if not isinstance(country, dict):
        # an address only placed on a continent (some anycast and satellite ranges)
        return None, None, _english(record.get("continent"))
    code = _text(country.get("iso_code"), 4)
    code = code.upper() if code and code.isalpha() and len(code) == 2 else None
    return code, _english(country), _english(record.get("continent"))


def parse_asn(record: Any) -> tuple[str | None, str | None]:
    """(AS number, holder) from a GeoLite2-style ASN record."""
    if not isinstance(record, dict):
        return None, None
    number = record.get("autonomous_system_number")
    asn = asn_value(number) if isinstance(number, int) and not isinstance(number, bool) else None
    return asn, _text(record.get("autonomous_system_organization"))


class GeoDatabases:
    """The country and ASN databases in use, chosen from the folders given (newest build wins)."""

    def __init__(self, folders: Iterable[Path] = (BUNDLED_DIR,)):
        self._folders = list(folders)
        self._lock = threading.Lock()
        self._loaded = False
        self._dbs: dict[str, Database | None] = {"country": None, "asn": None}
        self._problems: dict[str, str] = {}

    # -- configuration
    def set_folders(self, folders: Iterable[Path]) -> None:
        """Look in these folders from now on (read again on next use)."""
        with self._lock:
            self._folders = list(folders)
            self._close_all()
            self._loaded = False

    @property
    def folders(self) -> list[Path]:
        return list(self._folders)

    def reload(self) -> None:
        """Read the folders again (after an update). The new files are opened before the old ones
        are let go, so lookups meanwhile keep answering from the old ones."""
        problems: dict[str, str] = {}
        fresh = {kind: self._newest(kind, name, problems) for kind, (_, name) in KINDS.items()}
        with self._lock:
            self._dbs, self._problems, self._loaded = fresh, problems, True
        # The old readers are not closed: a lookup may still be using one, and in memory mode
        # they hold no file, so dropping the last reference frees them.

    def use(self, db: Database) -> None:
        """Put a database in place directly, in place of what the folders hold (tests mostly)."""
        self.ensure_loaded()
        with self._lock:
            old = self._dbs.get(db.kind)
            self._dbs[db.kind] = db
            if old is not None and old is not db:
                _quiet_close(old)

    @property
    def loaded(self) -> bool:
        return self._loaded

    def _close_all(self) -> None:
        for db in self._dbs.values():
            if db is not None:
                _quiet_close(db)
        self._dbs = {"country": None, "asn": None}
        self._problems = {}

    def ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            for kind, (_, name) in KINDS.items():
                self._dbs[kind] = self._newest(kind, name, self._problems)
            self._loaded = True

    def _newest(self, kind: str, name: str, problems: dict[str, str]) -> Database | None:
        """The copy with the latest build date that opens; the others are not read."""
        paths = [folder / name for folder in self._folders if (folder / name).is_file()]
        dated = sorted(((peek_built(kind, p) or 0, i, p) for i, p in enumerate(paths)), key=lambda t: (-t[0], t[1]))
        for _, _, path in dated:
            try:
                return open_file(kind, path)
            except DatabaseError as exc:
                log.warning("offline IP database skipped: %s", exc)
                problems[kind] = str(exc)
        return None

    # -- answers
    def database(self, kind: str) -> Database | None:
        self.ensure_loaded()
        return self._dbs.get(kind)

    def copies(self, kind: str) -> list[tuple[Path, int | None]]:
        """Every copy of a database on disk with its build time (None when unreadable), for status."""
        _, name = KINDS[kind]
        return [(folder / name, peek_built(kind, folder / name)) for folder in self._folders if (folder / name).is_file()]

    def lookup(self, ip: str) -> OfflineGeo | None:
        """What the databases know about a public address, or None when they know nothing."""
        try:
            parsed = ipaddress.ip_address(ip.strip())
        except ValueError:
            return None
        if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
            parsed = parsed.ipv4_mapped
        address = str(parsed)
        self.ensure_loaded()
        with self._lock:
            country_db, asn_db = self._dbs["country"], self._dbs["asn"]
        code = name = continent = asn = holder = None
        built: list[str] = []
        if country_db is not None:
            record = _get(country_db, address)
            if record is not None:
                code, name, continent = parse_country(record)
                if code or continent:
                    built.append(country_db.built_date)
        if asn_db is not None:
            record = _get(asn_db, address)
            if record is not None:
                asn, holder = parse_asn(record)
                if asn:
                    built.append(asn_db.built_date)
        if not (code or asn):
            return None
        point = centroid(code) if code else None
        if code and not name and point:
            name = _text(point.get("name"))
        lat = point.get("lat") if point else None
        lon = point.get("lon") if point else None
        return OfflineGeo(
            country_code=code,
            country=name or code,
            continent=continent,
            lat=float(lat) if isinstance(lat, (int, float)) and not isinstance(lat, bool) else None,
            lon=float(lon) if isinstance(lon, (int, float)) and not isinstance(lon, bool) else None,
            asn=asn,
            holder=holder,
            built=max(built),
        )

    def status(self) -> dict[str, Any]:
        self.ensure_loaded()
        out: dict[str, Any] = {"package": maxminddb_available()}
        for kind in KINDS:
            db = self._dbs.get(kind)
            out[kind] = {
                "in_use": str(db.path) if db and db.path else None,
                "built": db.built_date if db else None,
                "problem": self._problems.get(kind),
            }
        return out


def _get(db: Database, address: str) -> Any:
    try:
        return db.reader.get(address)
    except (ValueError, TypeError, RuntimeError) as exc:  # an IPv6 address in an IPv4-only file, a corrupt node
        log.debug("offline lookup of %s in the %s database failed: %s", address, db.kind, exc)
        return None


def _quiet_close(db: Database) -> None:
    try:
        db.reader.close()
    except Exception:  # noqa: BLE001  closing a reader never matters enough to fail over
        pass


DATABASES = GeoDatabases()


def use_folders(*extra: Path) -> None:
    """Look for updated copies in these folders as well as the bundled one."""
    DATABASES.set_folders([BUNDLED_DIR, *extra])


def lookup(ip: str) -> OfflineGeo | None:
    return DATABASES.lookup(ip)


async def find(ip: str) -> OfflineGeo | None:
    """lookup() for async callers: the first call reads the files in a worker thread."""
    if not DATABASES.loaded:
        await asyncio.to_thread(DATABASES.ensure_loaded)
    return DATABASES.lookup(ip)


# ---------------------------------------------------------------- results
HostingHint = Callable[..., "str | None"]


def offline_result(entity: Entity, geo: OfflineGeo, hosting: HostingHint | None = None) -> Result:
    """The IP geolocation source's answer from the offline database: a country-level place,
    the network's holder and AS number, and the hosting hint the online answer gives too.

    Confidence is "likely" throughout: a database snapshot (rebuilt monthly) is a strong signal,
    not direct evidence about the address today.
    """
    out = Result(note=NOTE)
    method = f"offline IP database ({PROVIDER}, built {geo.built})"
    point = None
    if geo.country:
        if geo.lat is not None and geo.lon is not None:
            point = GeoPoint(lat=geo.lat, lon=geo.lon, label=geo.country, precision="country")
        out.link(
            entity,
            Entity(
                type="location",
                value=geo.country,
                label=geo.country,
                props={"country_code": geo.country_code, "continent": geo.continent},
                confidence="likely",
                method=method,
                geo=point,
            ),
            "geolocated",
        )
    holder = None
    if geo.holder:
        holder = out.link(
            entity,
            Entity(
                type="org",
                value=geo.holder,
                label=geo.holder,
                props={"asn": geo.asn},
                confidence="likely",
                method=f"network owner ({PROVIDER}, offline)",
            ),
            "network",
        )
    if geo.asn:
        network = out.link(
            entity,
            Entity(
                type="asn",
                value=geo.asn,
                label=f"{geo.asn} ({geo.holder})" if geo.holder else geo.asn,
                props={"holder": geo.holder},
                confidence="likely",
                method=f"network owner ({PROVIDER}, offline)",
                url=f"https://stat.ripe.net/{geo.asn}",
            ),
            "announced by",
        )
        if holder is not None:
            out.edges.append(Edge(network.id, holder.id, "held by"))
    findings = []
    hint = hosting(geo.holder) if hosting and geo.holder else None
    if hint:
        findings.append(
            Finding(
                "Hosting or datacenter network",
                f"{hint} is a hosting or cloud provider, so this is likely a server or VPN rather than a home connection",
                "medium",
                "IP geolocation",
            )
        )
    out.annotate(
        entity,
        geo=point,
        findings=findings,
        props={"asn": geo.asn, "country": geo.country},
    )
    return out
