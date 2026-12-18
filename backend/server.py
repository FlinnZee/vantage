"""Start the Vantage backend.

The desktop app runs the frozen build as a sidecar, with the token in its environment
(a command line can be read by every local user, the environment only by the same user):
    VANTAGE_TOKEN=<random> vantage-backend --port 49152 --parent-pid <app pid> --data-dir <dir>
For development:
    python backend/server.py --dev        (port 8765, token "dev", Vite origins allowed)
    python backend/server.py --token <t>  (any other token, for a quick run by hand)

The token is taken out of the environment once read, so the programs the engine starts
(tor) do not inherit it.

It binds to 127.0.0.1 only. When started by the app it also exits as soon as the
app is gone, either because the parent process died or because stdin (a pipe
the app holds open) reached EOF, so a crashed app never leaves it running. An
"exit" line on that pipe is the app's normal way to stop it.
"""
from __future__ import annotations

import os
import sys

# Built with --noconsole, the frozen app has no stdout/stderr; logging and
# uvicorn both write to them, so give them somewhere harmless to go.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")

import argparse
import logging
import stat
import threading
import time
from collections.abc import MutableMapping
from pathlib import Path

if not getattr(sys, "frozen", False):
    # lets `python backend/server.py` and `python -m backend.server` both find app.py and engine/
    sys.path.insert(0, str(Path(__file__).resolve().parent))

DEFAULT_PORT = 8765
DEV_TOKEN = "dev"
TOKEN_ENV = "VANTAGE_TOKEN"
# written to stdin by the desktop app (src-tauri/src/backend.rs) when it stops the backend
STOP_LINE = b"exit"

log = logging.getLogger("vantage.server")


def _port(text: str) -> int:
    try:
        port = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a port number: {text!r}") from None
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("port must be between 1 and 65535")
    return port


def _pid(text: str) -> int:
    try:
        pid = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a process id: {text!r}") from None
    if pid <= 0:
        raise argparse.ArgumentTypeError("process id must be positive")
    return pid


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="vantage-backend", description="Vantage OSINT backend by dr.v0id")
    p.add_argument("--port", type=_port, help=f"port on 127.0.0.1 (env VANTAGE_PORT, default {DEFAULT_PORT})")
    p.add_argument("--token", help="token every request must send in X-Vantage-Token (env VANTAGE_TOKEN)")
    p.add_argument("--dev", action="store_true", help=f'development mode: port {DEFAULT_PORT}, token "dev", Vite origins allowed')
    p.add_argument("--dev-origins", action="store_true", help="allow the Vite dev server origins without the other --dev defaults")
    p.add_argument("--parent-pid", type=_pid, help="exit when this process exits")
    p.add_argument("--data-dir", type=Path, help="where settings.json is kept (env VANTAGE_DATA_DIR)")
    return p


def resolve_options(argv: list[str] | None = None, env: dict[str, str] | None = None):
    """Parse arguments with environment fallbacks. Returns (AppConfig, namespace)."""
    from app import AppConfig

    env = dict(os.environ) if env is None else env
    parser = build_parser()
    args = parser.parse_args(argv)

    port = args.port
    if port is None and env.get("VANTAGE_PORT"):
        try:
            port = _port(env["VANTAGE_PORT"])
        except argparse.ArgumentTypeError as exc:
            parser.error(f"VANTAGE_PORT: {exc}")
    if port is None:
        port = DEFAULT_PORT

    token = args.token or env.get(TOKEN_ENV) or (DEV_TOKEN if args.dev else None)
    if not token:
        parser.error("a token is required: pass --token, set VANTAGE_TOKEN, or use --dev")

    data_dir = args.data_dir or (Path(env["VANTAGE_DATA_DIR"]) if env.get("VANTAGE_DATA_DIR") else None)
    config = AppConfig(token=token, port=port, dev_origins=args.dev or args.dev_origins, data_dir=data_dir)
    return config, args


def forget_token(env: MutableMapping[str, str] | None = None) -> None:
    """Drop the token from the environment once it has been read."""
    (os.environ if env is None else env).pop(TOKEN_ENV, None)


# ---------------------------------------------------------------- lifetime watchers
def stop_children() -> None:
    """Stop the tor this engine started, if any. os._exit skips the app's shutdown and the
    interpreter's exit handlers, which would otherwise do it."""
    tor = sys.modules.get("engine.tor")
    if tor is None:
        return
    try:
        tor.stop_all()
    except Exception:
        log.exception("could not stop tor")


def _exit_now(reason: str) -> None:
    log.warning("shutting down: %s", reason)
    stop_children()
    os._exit(0)


def _wait_windows(pid: int) -> None:
    import ctypes
    from ctypes import wintypes

    synchronize = 0x00100000
    infinite = 0xFFFFFFFF
    error_invalid_parameter = 87  # what OpenProcess reports for a pid that does not exist

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD

    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        if ctypes.get_last_error() == error_invalid_parameter:
            _exit_now(f"parent process {pid} is not running")
        log.warning("cannot watch parent process %s; relying on stdin", pid)
        return
    kernel32.WaitForSingleObject(handle, infinite)
    _exit_now(f"parent process {pid} exited")


def _wait_posix(pid: int, interval: float = 1.0) -> None:
    # if the watched pid is our real parent, being re-parented also means it died
    # (and covers the pid being reused by an unrelated process later)
    watching_parent = os.getppid() == pid
    while True:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            _exit_now(f"parent process {pid} exited")
        except PermissionError:
            pass  # exists, owned by someone else
        if watching_parent and os.getppid() != pid:
            _exit_now(f"parent process {pid} exited")
        time.sleep(interval)


def watch_parent(pid: int) -> threading.Thread:
    target = _wait_windows if sys.platform == "win32" else _wait_posix
    thread = threading.Thread(target=target, args=(pid,), name="parent-watch", daemon=True)
    thread.start()
    return thread


def stdin_is_pipe() -> bool:
    stream = sys.stdin
    if stream is None:
        return False
    try:
        return stat.S_ISFIFO(os.fstat(stream.fileno()).st_mode)
    except (OSError, ValueError, AttributeError):
        return False


def _drain_stdin(fd: int) -> None:
    """Exit when stdin reaches EOF, or as soon as the app writes an "exit" line.

    The line is how the app stops the backend normally. Exiting on our own lets
    the PyInstaller onefile bootloader delete the folder it unpacked us into;
    when the app has to kill the process instead, that folder is left behind.
    """
    pending = b""
    try:
        while chunk := os.read(fd, 4096):
            *lines, pending = (pending + chunk).split(b"\n")
            pending = pending[-64:]
            if any(line.strip() == STOP_LINE for line in lines):
                _exit_now("asked to stop")
                return
    except OSError:
        pass
    _exit_now("stdin closed")


def watch_stdin() -> threading.Thread | None:
    if not stdin_is_pipe():
        return None
    thread = threading.Thread(target=_drain_stdin, args=(sys.stdin.fileno(),), name="stdin-watch", daemon=True)
    thread.start()
    return thread


# ---------------------------------------------------------------- main
# Loggers that would print every request URL at INFO. A keyed source may have to send its API
# key in a query string, so they stay at WARNING even in --dev.
QUIET_LOGGERS = ("httpx", "httpcore")


def setup_logging(dev: bool) -> None:
    logging.basicConfig(
        level=logging.INFO if dev else logging.WARNING,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)


def main(argv: list[str] | None = None) -> None:
    config, args = resolve_options(argv)
    forget_token()
    setup_logging(args.dev)
    if args.parent_pid:
        watch_parent(args.parent_pid)
    if not args.dev:
        # a dev server is often started from a script whose stdin is a pipe that closes at once
        watch_stdin()

    import uvicorn

    from app import create_app

    uvicorn.run(
        create_app(config),
        host="127.0.0.1",
        port=config.port,
        log_level="info" if args.dev else "warning",
        access_log=args.dev,
        loop="asyncio",
        http="h11",
        ws="none",
        lifespan="on",
        proxy_headers=False,
        server_header=False,
        timeout_graceful_shutdown=3,
    )


if __name__ == "__main__":
    main()
