"""Tor built in: the engine starts the tor program that ships with Vantage and routes lookups through it.

- find_tor() looks for the executable: the path in VANTAGE_TOR (set by the shell, or by hand),
  then next to the engine (<engine>/tor/tor[.exe], then <engine>/../tor/tor[.exe]), then, outside
  Windows, a tor on PATH. Without one, GET /tor says available: false and Settings shows no switch.
- TorService.enable() starts tor with its own data directory (<app data>/tor, or a temporary
  folder when the engine has no data folder), a free SOCKS port on 127.0.0.1, and
  __OwningControllerProcess set to the engine's process id, so tor exits by itself when the
  engine goes away, however it goes. The engine's proxy is set to socks5h://127.0.0.1:<port> at
  once: while tor is still connecting, lookups fail instead of going out directly.
- A proxy the person had set before turning Tor on is not dropped: tor reaches the Tor network
  through it (Socks5Proxy or HTTPSProxy), so a network that only lets a proxy out still works,
  and the local network sees the proxy rather than a direct Tor connection.
- Progress is read from tor's own "Bootstrapped NN% (tag): summary" lines on its stdout. No
  progress for STALL_SECONDS stops it and reports why ("Problem bootstrapping" lines say).
- disable() stops tor and puts back the proxy that was set before it was turned on (or the one
  set by hand while it was on, before lookups were routed through Tor again).
- The choice is kept in <app data>/tor.json, so the next engine start brings tor back. If the
  executable has gone missing by then, the proxy is left pointing at tor (lookups fail, nothing
  leaks) and the switch stays visible with the reason, so it can be turned off.

install() adds GET /tor and PUT /tor to the app and ties tor's lifetime to the app's.
"""
from __future__ import annotations

import asyncio
import atexit
import collections
import contextlib
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import weakref
from collections.abc import AsyncIterator, Callable, Mapping
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, StrictBool

from .settings import SettingsError, SettingsSaveError, SettingsStore

log = logging.getLogger("vantage.tor")

TOR_ENV = "VANTAGE_TOR"
EXE_NAME = "tor.exe" if sys.platform == "win32" else "tor"
STATE_FILE = "tor.json"
DATA_FOLDER = "tor"
# Tor moves through its bootstrap phases in seconds on a working network; a long stretch without
# any progress means it is blocked. Generous, because descriptors load slowly on a poor link.
STALL_SECONDS = 180.0
STOP_GRACE = 5.0
PROXY_PREFIX = "socks5h://127.0.0.1:"
# A SOCKS proxy on this machine at one of these ports is a Tor of the person's own (tor, Tor
# Browser). Chaining the bundled tor through it hides nothing more and makes bootstrapping fragile.
OWN_TOR_PORTS = (9050, 9150)
_LOOPBACK = ("127.0.0.1", "localhost", "::1")

_BOOTSTRAP = re.compile(r"Bootstrapped (\d{1,3})%(?: \(([\w-]+)\))?: (.+?)\s*$")
_STUCK = re.compile(r"Problem bootstrapping\. Stuck at \d{1,3}%(?: \([\w-]+\))?: .+?\. \(([^;)]*)")
_LEVEL = re.compile(r"\[(err|warn|notice)\] (.*)$")
_VERSION = re.compile(r"\bTor (\d+\.\d+\.\d+(?:\.\d+)?)")
# tor says these on every start or for its own reasons; they never explain a failure
_NOISE = ("running Tor as root", "can't help you if you use it wrong", "connections have failed", "connections died in state")


class TorError(Exception):
    """A request about Tor that cannot be done. status is the HTTP code; the message can be shown."""

    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- finding the executable
def engine_dir() -> Path:
    """The folder the engine runs from: next to the frozen executable, or backend/ from source."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def _runnable(path: Path) -> bool:
    return path.is_file() and (sys.platform == "win32" or os.access(path, os.X_OK))


def candidates(env: Mapping[str, str] | None = None, base: Path | None = None) -> list[Path]:
    env = os.environ if env is None else env
    base = engine_dir() if base is None else base
    out: list[Path] = []
    explicit = (env.get(TOR_ENV) or "").strip()
    if explicit:
        out.append(Path(explicit))
    out += [base / "tor" / EXE_NAME, base.parent / "tor" / EXE_NAME]
    return out


def find_tor(
    env: Mapping[str, str] | None = None,
    base: Path | None = None,
    which: Callable[[str], str | None] | None = shutil.which,
) -> Path | None:
    """The tor executable to use, or None when this installation has none."""
    env = os.environ if env is None else env
    for path in candidates(env, base):
        if _runnable(path):
            return path.resolve()
    if (env.get(TOR_ENV) or "").strip():
        log.warning("%s points at %s, which is not a runnable file", TOR_ENV, env.get(TOR_ENV))
    if sys.platform != "win32" and which is not None:
        found = which("tor")
        if found and _runnable(Path(found)):
            return Path(found).resolve()
    return None


def geoip_files(exe: Path) -> tuple[Path | None, Path | None]:
    """The GeoIP files shipped with a bundled tor (the Expert Bundle keeps them in data/).
    A system tor finds its own, so (None, None) leaves tor's default in place."""
    for folder in (exe.parent, exe.parent / "data", exe.parent.parent / "data"):
        v4, v6 = folder / "geoip", folder / "geoip6"
        if v4.is_file():
            return v4, (v6 if v6.is_file() else None)
    return None, None


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


# ---------------------------------------------------------------- the proxy tor itself goes through
def upstream_for(proxy: str | None) -> str | None:
    """The proxy tor should reach the Tor network through, given the person's own proxy setting.

    None for no proxy, and for a SOCKS port of a Tor on this machine (chaining Tor through Tor).
    Raises TorError for a proxy tor cannot use, so Tor is never started going around it.
    """
    if not proxy:
        return None
    parts = urlsplit(proxy)
    scheme = parts.scheme.lower()
    if scheme == "https":
        raise TorError(
            "Tor cannot connect through an https:// proxy. Change the proxy to http://, socks5:// or socks5h://, "
            "or clear it to let Tor connect directly, then try again."
        )
    if scheme not in ("http", "socks5", "socks5h") or not parts.hostname:
        raise TorError("Tor cannot use the proxy that is set. Check it, or clear it to let Tor connect directly.")
    if scheme.startswith("socks") and (parts.hostname or "").lower() in _LOOPBACK and parts.port in OWN_TOR_PORTS:
        return None
    return proxy


def _quoted(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def upstream_options(proxy: str | None) -> list[str]:
    """torrc lines that send tor's own connections through proxy (from upstream_for).

    They go in the torrc in tor's private data folder rather than on the command line, where any
    local user could read a proxy password in the process list.
    """
    if not proxy:
        return []
    parts = urlsplit(proxy)
    scheme = parts.scheme.lower()
    host = parts.hostname or ""
    port = parts.port or (1080 if scheme.startswith("socks") else 80)
    where = f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
    user = unquote(parts.username or "")
    password = unquote(parts.password or "")
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in user + password):
        raise TorError("The proxy's user name or password has characters Tor cannot use.")
    if scheme == "http":
        lines = [f"HTTPSProxy {where}"]
        if user or password:
            lines.append(f"HTTPSProxyAuthenticator {_quoted(f'{user}:{password}')}")
        return lines
    lines = [f"Socks5Proxy {where}"]
    if user or password:
        if not (1 <= len(user.encode()) <= 255 and 1 <= len(password.encode()) <= 255):
            raise TorError("Tor needs both a user name and a password (each up to 255 bytes) for a SOCKS proxy that asks for one.")
        lines += [f"Socks5ProxyUsername {_quoted(user)}", f"Socks5ProxyPassword {_quoted(password)}"]
    return lines


def shown_proxy(proxy: str | None) -> str | None:
    """A proxy as the page may show it: without its user name and password."""
    if not proxy:
        return None
    parts = urlsplit(proxy)
    host = parts.hostname or ""
    where = f"[{host}]" if ":" in host else host
    return f"{parts.scheme.lower()}://{where}" + (f":{parts.port}" if parts.port else "")


def command(exe: Path, data_dir: Path, port: int, owner_pid: int) -> list[str]:
    """tor's command line. Every option but the upstream proxy is passed here rather than in a
    torrc, so paths with spaces need no quoting; the torrc files tor is pointed at are our own,
    so a system-wide /etc/tor/torrc is never read."""
    args = [
        str(exe),
        "-f", str(data_dir / "torrc"),
        "--defaults-torrc", str(data_dir / "torrc-defaults"),
        "--ignore-missing-torrc",
        "--DataDirectory", str(data_dir),
        "--SocksPort", f"127.0.0.1:{port}",
        "--ControlPort", "0",
        "--Log", "notice stdout",
        "--__OwningControllerProcess", str(owner_pid),
        "--ClientOnly", "1",
        "--AvoidDiskWrites", "1",
        "--RunAsDaemon", "0",
    ]
    v4, v6 = geoip_files(exe)
    if v4:
        args += ["--GeoIPFile", str(v4)]
    if v6:
        args += ["--GeoIPv6File", str(v6)]
    return args


def _under(entry: str, root: str) -> bool:
    if not entry:
        return False
    path = os.path.normpath(entry)
    return path == root or path.startswith(root + os.sep)


def child_env(exe: Path, env: Mapping[str, str] | None = None, frozen: bool | None = None) -> dict[str, str]:
    """The environment tor runs with.

    - The engine's own variables (VANTAGE_TOKEN among them) are left out.
    - A frozen engine on Linux runs with LD_LIBRARY_PATH pointing into its own folder; tor gets
      the original back (PyInstaller keeps it in LD_LIBRARY_PATH_ORIG).
    - Inside an AppImage that original points into the image ($APPDIR/usr/lib carries the build
      machine's libcrypto and friends), which a system tor built against newer ones cannot load.
      Every $APPDIR entry is taken out of every path list, and variables that only point there go.
    - The Linux Expert Bundle ships libevent, OpenSSL and friends next to tor, so that folder goes first.
    """
    out = {k: v for k, v in (os.environ if env is None else env).items() if not k.startswith("VANTAGE_")}
    frozen = getattr(sys, "frozen", False) if frozen is None else frozen
    if frozen:
        original = out.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is not None:
            out["LD_LIBRARY_PATH"] = original
        else:
            out.pop("LD_LIBRARY_PATH", None)
    appdir = out.get("APPDIR") or ""
    if sys.platform != "win32" and os.path.isabs(appdir) and os.path.normpath(appdir) != os.sep:
        root = os.path.normpath(appdir)
        for name, value in list(out.items()):
            if name in ("APPDIR", "APPIMAGE", "ARGV0", "OWD"):
                continue
            entries = value.split(os.pathsep)
            kept = [e for e in entries if not _under(e, root)]
            if len(kept) == len(entries):
                continue
            if any(kept):
                out[name] = os.pathsep.join(kept)
            else:
                out.pop(name)
    if sys.platform.startswith("linux") and any(exe.parent.glob("lib*.so*")):
        rest = out.get("LD_LIBRARY_PATH")
        out["LD_LIBRARY_PATH"] = str(exe.parent) + (os.pathsep + rest if rest else "")
    return out


def _popen_flags() -> dict[str, Any]:
    if sys.platform == "win32":
        # no console window for tor, and Ctrl+C in a console the engine shares does not reach it
        return {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
    return {}


# ---------------------------------------------------------------- reading tor's output
def readable_problem(reason: str) -> str | None:
    """tor's reason for being stuck, in words a person can use ("connection refused")."""
    text = reason.strip()
    if not text or text.upper() == "DONE":
        return None
    return text[0].lower() + text[1:]


def failure_message(
    progress: int, phase: str | None, problem: str | None, err: str | None, code: int | None, via: str | None = None
) -> str:
    if err:
        if "Address already in use" in err or "Failed to bind" in err:
            return "Tor could not open its local port. Try again."
        return f"Tor stopped: {err.rstrip('.')}."
    if code is not None:
        where = f" at {progress}% ({phase})" if progress and phase else ""
        why = f" Tor reported: {problem}." if problem else ""
        return f"Tor stopped{where} with exit code {code}.{why}"
    where = f"{progress}% ({phase})" if phase else f"{progress}%"
    why = f", and reports {problem}" if problem else ""
    if via:
        return (
            f"Tor could not reach the Tor network through the proxy {via}. It got no further than {where}{why}. "
            "Check that the proxy is running and lets Tor through."
        )
    return (
        f"Tor could not reach the Tor network. It got no further than {where}{why}. "
        "If the network here blocks Tor, set a proxy that can reach it and turn Tor on again: Tor then connects through that proxy."
    )


# ---------------------------------------------------------------- the service
_SERVICES: "weakref.WeakSet[TorService]" = weakref.WeakSet()


def stop_all() -> None:
    """Stop every tor this process started. For exits that skip the app's shutdown, such as
    server.py's os._exit on the shell's "exit" line; also run at interpreter exit."""
    for service in list(_SERVICES):
        with contextlib.suppress(Exception):
            service.shutdown()


atexit.register(stop_all)


class TorService:
    """One tor process for the engine, and the proxy setting that goes with it.

    Two locks: _switch lets one enable/disable/resume run at a time and is held while tor starts
    or stops; _lock guards the state and is never held while a process is created or waited for,
    so status() answers at once.
    """

    def __init__(
        self,
        store: SettingsStore,
        data_dir: Path | None,
        exe: Path | None = None,
        *,
        find: Callable[[], Path | None] = find_tor,
        stall: float = STALL_SECONDS,
        owner_pid: int | None = None,
        spawn: Callable[..., subprocess.Popen] = subprocess.Popen,
    ):
        self._store = store
        self._data_dir = data_dir
        self._exe = exe if exe is not None else find()
        self._stall = stall
        self._owner = owner_pid or os.getpid()
        self._spawn = spawn
        self._switch = threading.RLock()
        self._lock = threading.RLock()
        self._proc: subprocess.Popen | None = None
        self._dying: set[subprocess.Popen] = set()
        self._generation = 0
        self._state = "off"  # off, starting, running, failed
        self._progress = 0
        self._phase: str | None = None
        self._problem: str | None = None
        self._error: str | None = None
        self._port: int | None = None
        self._via: str | None = None  # the proxy the current tor connects through
        self._version: str | None = None
        self._moved = 0.0
        self._last_err: str | None = None
        self._last_warn: str | None = None
        self._retried = False
        self._tail: collections.deque[str] = collections.deque(maxlen=40)
        self._tmp: str | None = None
        self._saved = self._load()
        _SERVICES.add(self)

    # -- persisted choice
    @property
    def _state_path(self) -> Path | None:
        return self._data_dir / STATE_FILE if self._data_dir else None

    def _load(self) -> dict[str, Any]:
        path = self._state_path
        empty = {"enabled": False, "proxy_before": None, "proxy": None}
        if path is None or not path.is_file():
            return empty
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("%s unreadable, Tor starts off: %s", path, exc)
            return empty
        if not isinstance(data, dict):
            return empty
        text = lambda v: v if isinstance(v, str) and v else None  # noqa: E731
        return {"enabled": data.get("enabled") is True, "proxy_before": text(data.get("proxy_before")), "proxy": text(data.get("proxy"))}

    def _persist(self) -> None:
        path = self._state_path
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=".tor-", suffix=".json", dir=path.parent)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(self._saved, fh, indent=2)
            os.replace(tmp, path)
        except OSError as exc:
            log.warning("could not write %s: %s", path, exc)

    # -- what the settings page shows
    @property
    def available(self) -> bool:
        return self._exe is not None

    @property
    def proxy(self) -> str | None:
        return f"{PROXY_PREFIX}{self._port}" if self._port else None

    def status(self) -> dict[str, Any]:
        with self._lock:
            live = self._state in ("starting", "running")
            proxy = self.proxy if live else None
            return {
                "available": self.available,
                "enabled": bool(self._saved["enabled"]),
                "state": self._state,
                "progress": self._progress,
                "phase": self._phase,
                "problem": self._problem,
                "error": self._error,
                "proxy": proxy,
                "routing": proxy is not None and self._store.current.proxy == proxy,
                # the engine's proxy is still Tor's address, so with tor stopped lookups fail
                "holding": self._ours(self._store.current.proxy),
                "upstream": shown_proxy(self._via) if live else None,
                "version": self._version,
            }

    # -- switching
    def enable(self) -> dict[str, Any]:
        with self._switch:
            if self._exe is None:
                raise TorError("Tor is not part of this installation.", status=404)
            current = self._store.current.proxy
            with self._lock:
                if not self._ours(current):
                    before = current  # the person's own choice: from before Tor, or set by hand since
                elif self._saved["enabled"]:
                    before = self._saved.get("proxy_before")
                else:
                    before = None
                via = upstream_for(before)
                alive = self._state in ("starting", "running") and self._proc is not None and self._proc.poll() is None
                if alive and via == self._via:
                    self._saved["proxy_before"] = before
                    self._route()
                    self._persist()
                    return self.status()
                old = self._detach() if alive else None
            self._reap(old)  # tor started through another proxy: stop it before starting afresh
            self._settle()
            with self._lock:
                self._saved["proxy_before"] = before
                self._retried = False
                plan = self._prepare(via)
            self._start(plan)
            with self._lock:
                self._saved["enabled"] = True
                self._persist()
            return self.status()

    def disable(self) -> dict[str, Any]:
        with self._switch:
            with self._lock:
                proc = self._detach()
                current = self._store.current.proxy
                problem: TorError | None = None
                if current is not None and self._ours(current):
                    try:
                        self._store.update({"proxy": self._saved.get("proxy_before")})
                    except (SettingsError, SettingsSaveError) as exc:
                        # tor is stopped either way; lookups fail rather than go out directly
                        log.warning("could not put the proxy back after stopping Tor: %s", exc)
                        problem = TorError(f"Tor is stopped, but the proxy could not be put back: {exc}", status=500)
                if problem is None:
                    self._saved = {"enabled": False, "proxy_before": None, "proxy": None}
                    self._persist()
                    self._state, self._progress, self._phase, self._problem, self._error = "off", 0, None, None, None
                    self._port = self._via = None
                else:
                    self._state, self._error = "failed", str(problem)
            self._reap(proc)
            if problem is not None:
                raise problem
            return self.status()

    def resume(self) -> None:
        """At engine start: bring tor back if it was on when the engine last ran."""
        with self._switch:
            with self._lock:
                if not self._saved["enabled"]:
                    return
                if self._exe is None:
                    self._state = "failed"
                    self._error = "Route through Tor is on, but the Tor program is missing from this installation."
                    return
            try:
                self.enable()
            except TorError as exc:
                with self._lock:
                    self._state, self._error = "failed", str(exc)

    def shutdown(self) -> None:
        """Stop tor with the engine. The choice is kept, so the next start brings it back."""
        with self._lock:
            proc = self._detach()
            if self._state in ("starting", "running"):
                self._state, self._progress, self._phase, self._problem = "off", 0, None, None
            tmp, self._tmp = self._tmp, None
        self._reap(proc)
        self._settle()
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)

    # -- internals; the ones marked "lock held" expect self._lock
    def _ours(self, proxy: str | None) -> bool:
        return bool(proxy) and (proxy == self.proxy or proxy == self._saved.get("proxy"))

    def _route(self) -> None:  # lock held
        proxy = self.proxy
        if proxy is None or self._store.current.proxy == proxy:
            return
        try:
            self._store.update({"proxy": proxy})
        except (SettingsError, SettingsSaveError) as exc:
            raise TorError(f"Tor was not turned on because the proxy setting could not be changed: {exc}", status=500) from exc
        self._saved["proxy"] = proxy
        self._persist()

    def _tor_data(self, via: str | None) -> Path:  # lock held
        if self._data_dir is not None:
            folder = self._data_dir / DATA_FOLDER
        else:
            if self._tmp is None:
                self._tmp = tempfile.mkdtemp(prefix="vantage-tor-")
            folder = Path(self._tmp)
        folder.mkdir(parents=True, exist_ok=True)
        if sys.platform != "win32":
            os.chmod(folder, 0o700)  # tor refuses a data directory others can read
        lines = upstream_options(via)
        for name, text in (("torrc", "".join(f"{line}\n" for line in lines)), ("torrc-defaults", "")):
            path = folder / name
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
        return folder.resolve()  # tor runs in its own folder, so a relative path would point elsewhere

    def _prepare(self, via: str | None) -> tuple[list[str], int, str | None, int]:  # lock held
        """Get tor's folder and port ready and show it as starting. The generation it returns lets
        _start() see a stop that came in while the process was being created."""
        assert self._exe is not None
        data = self._tor_data(via)
        port = free_port()
        self._generation += 1
        self._port, self._via = None, via
        self._state, self._progress, self._phase, self._problem, self._error = "starting", 0, "Starting", None, None
        self._last_err = self._last_warn = None
        self._moved = time.monotonic()
        return command(self._exe, data, port, self._owner), port, via, self._generation

    def _start(self, plan: tuple[list[str], int, str | None, int]) -> None:
        """Create the tor process from _prepare()'s plan and route lookups to it. Never called with
        self._lock held: creating a process can take seconds (an antivirus scanning tor.exe on its
        first run). Raises TorError, with the failure recorded, if tor does not start."""
        assert self._exe is not None
        args, port, via, generation = plan
        try:
            proc = self._spawn(
                args,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                cwd=str(self._exe.parent),
                env=child_env(self._exe),
                **_popen_flags(),
            )
        except OSError as exc:
            error = TorError(f"Tor could not be started: {exc.strerror or exc}.", status=500)
            with self._lock:
                if generation == self._generation:
                    self._state, self._error = "failed", str(error)
            raise error from exc
        with self._lock:
            if generation != self._generation:
                stale: subprocess.Popen | None = proc  # stopped or shut down meanwhile
                self._dying.add(proc)
                problem = TorError("Tor was turned off while it was starting.")
            else:
                self._proc, self._port = proc, port
                self._moved = time.monotonic()
                threading.Thread(target=self._read, args=(proc, generation), name="tor-output", daemon=True).start()
                threading.Thread(target=self._watch, args=(proc, generation), name="tor-watch", daemon=True).start()
                log.info("tor started (pid %s, SOCKS port %s%s)", proc.pid, port, ", through a proxy" if via else "")
                try:
                    self._route()
                    return
                except TorError as exc:
                    problem = exc
                    stale = self._detach()
                    self._state, self._error = "failed", str(exc)
        self._reap(stale)
        raise problem

    def _detach(self) -> subprocess.Popen | None:  # lock held
        """Let go of the running tor: its output and exit are ignored from here on. _reap() stops it."""
        proc, self._proc = self._proc, None
        self._generation += 1
        if proc is not None:
            self._dying.add(proc)
        return proc

    def _reap(self, proc: subprocess.Popen | None) -> None:
        """Stop a detached tor and wait for it to exit. Never called with self._lock held."""
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(STOP_GRACE)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        proc.wait(STOP_GRACE)
            if proc.stdout is not None:
                with contextlib.suppress(OSError):
                    proc.stdout.close()
            log.info("tor stopped")
        finally:
            with self._lock:
                self._dying.discard(proc)

    def _settle(self) -> None:
        """Wait for every tor still stopping: two at once on one data folder would refuse to run."""
        with self._lock:
            dying = list(self._dying)
        for proc in dying:
            self._reap(proc)

    # -- threads
    def _read(self, proc: subprocess.Popen, generation: int) -> None:
        stream = proc.stdout
        if stream is not None:
            with contextlib.suppress(OSError, ValueError):
                for raw in iter(stream.readline, b""):
                    self._line(raw.decode("utf-8", errors="replace").rstrip(), generation)
        code = proc.wait()
        self._exited(generation, code)

    def _line(self, line: str, generation: int) -> None:
        if generation != self._generation or not line:
            return
        with self._lock:
            if generation != self._generation:
                return
            self._tail.append(line)
            if self._version is None:
                m = _VERSION.search(line)
                if m:
                    self._version = m.group(1)
            m = _BOOTSTRAP.search(line)
            if m:
                progress = min(100, int(m.group(1)))
                if progress > self._progress:
                    self._moved = time.monotonic()
                    self._problem = None
                self._progress = max(self._progress, progress)
                self._phase = m.group(3)
                if progress >= 100 and self._state == "starting":
                    self._state, self._phase = "running", "Connected"
                    log.info("tor is connected")
                return
            m = _STUCK.search(line)
            if m:
                self._problem = readable_problem(m.group(1)) or self._problem
                return
            m = _LEVEL.search(line)
            if m and not any(n in m.group(2) for n in _NOISE):
                level, text = m.groups()
                if level == "err":
                    self._last_err = text.strip()
                elif level == "warn":
                    self._last_warn = text.strip()

    def _exited(self, generation: int, code: int | None) -> None:
        with self._lock:
            if generation != self._generation:
                return  # stopped on purpose
            self._proc = None
            bind = any("Address already in use" in (t or "") for t in (self._last_err, self._last_warn))
            if not (bind and not self._retried and self._state == "starting"):
                err = self._last_err
                if err and "see warnings above" in err and self._last_warn:
                    err = self._last_warn  # the warning says what went wrong
                self._state = "failed"
                self._error = failure_message(self._progress, self._phase, self._problem, err, code, shown_proxy(self._via))
                log.warning("tor exited (code %s): %s", code, " | ".join(list(self._tail)[-5:]))
                return
            # another program took the port between choosing it and tor opening it: once more
            self._retried = True
            plan = self._prepare(self._via)
        with contextlib.suppress(TorError):  # _start() records the failure
            self._start(plan)

    def _watch(self, proc: subprocess.Popen, generation: int) -> None:
        step = max(0.05, min(1.0, self._stall / 4))
        while True:
            time.sleep(step)
            with self._lock:
                if generation != self._generation or self._state != "starting":
                    return
                if time.monotonic() - self._moved < self._stall:
                    continue
                error = failure_message(self._progress, self._phase, self._problem, None, None, shown_proxy(self._via))
                log.warning("tor made no progress for %.0f seconds; stopping it", self._stall)
                stuck = self._detach()
                self._state, self._error = "failed", error
            self._reap(stuck)
            return


# ---------------------------------------------------------------- HTTP
class TorSwitch(BaseModel):
    enabled: StrictBool


def install(
    app: FastAPI,
    store: SettingsStore,
    data_dir: Path | None,
    *,
    service: TorService | None = None,
) -> TorService:
    """Add GET /tor and PUT /tor to a FastAPI app, start tor with the app if it was left on,
    and stop it with the app (and at interpreter exit, see stop_all)."""
    tor = service or TorService(store, data_dir)

    @contextlib.asynccontextmanager
    async def lifespan(_: Any) -> AsyncIterator[None]:
        await asyncio.to_thread(tor.resume)
        try:
            yield
        finally:
            await asyncio.to_thread(tor.shutdown)

    router = APIRouter(lifespan=lifespan)

    @router.get("/tor")
    async def tor_status() -> dict[str, Any]:
        return await asyncio.to_thread(tor.status)  # the store or a tor thread may hold the lock briefly

    @router.put("/tor")
    async def tor_switch(body: TorSwitch) -> dict[str, Any]:
        return await asyncio.to_thread(tor.enable if body.enabled else tor.disable)

    async def tor_error(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, TorError)
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    app.add_exception_handler(TorError, tor_error)
    app.include_router(router)
    app.state.tor = tor
    return tor
