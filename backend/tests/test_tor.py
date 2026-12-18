"""Tor built in (engine/tor.py): finding the program, starting it, progress, the proxy, failures.

A small Python script stands in for tor. It prints the same lines a real tor 0.4.9 prints on
stdout (captured from one), opens the SOCKS port it is given and behaves as each test asks
(FAKE_TOR_SCENARIO). Nothing here touches the network.
"""
from __future__ import annotations

import asyncio
import json
import os
import socket
import stat
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from engine import tor
from engine.settings import SettingsSaveError, SettingsStore
from engine.tor import TorError, TorService

FAKE_TOR = r'''
import json, os, socket, sys, time

FLAGS = {"--ignore-missing-torrc"}
args, opts, i = sys.argv[1:], {}, 0
while i < len(args):
    if args[i] in FLAGS:
        opts[args[i]] = True
        i += 1
    else:
        opts[args[i]] = args[i + 1]
        i += 2

data = opts["--DataDirectory"]
log = os.environ.get("FAKE_TOR_LOG")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(sys.argv[1:]) + "\n")
runs_file = os.path.join(data, "fake-runs")
runs = int(open(runs_file).read()) if os.path.exists(runs_file) else 0
with open(runs_file, "w") as fh:
    fh.write(str(runs + 1))
scenario = os.environ.get("FAKE_TOR_SCENARIO", "ok")


def say(level, text):
    print(f"Dec 18 04:22:16.000 [{level}] {text}", flush=True)


say("notice", "Tor 0.4.9.11 running on Linux with Libevent 2.1.12-stable, OpenSSL 3.0.13, Zlib 1.3.")
say("notice", "Tor can't help you if you use it wrong! Learn how to be safe at https://support.torproject.org/faq/staying-anonymous/")
host, port = opts["--SocksPort"].rsplit(":", 1)
if scenario == "bind" and runs == 0:
    say("warn", f"Could not bind to {host}:{port}: Address already in use. Is Tor already running?")
    say("err", "Failed to bind one of the listener ports.")
    sys.exit(1)
listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.bind((host, int(port)))
listener.listen(4)
say("notice", f"Opened Socks listener connection (ready) on {host}:{port}")
say("warn", "You are running Tor as root. You don't need to, and you probably shouldn't.")
say("notice", "Bootstrapped 0% (starting): Starting")
say("notice", "Bootstrapped 5% (conn): Connecting to a relay")
if scenario == "crash":
    say("err", "Error initializing keys; exiting")
    sys.exit(1)
if scenario == "config":
    say("warn", "Failed to parse/validate config: Couldn't create private data directory \"x\"")
    say("err", "Reading config failed--see warnings above.")
    sys.exit(1)
if scenario == "stuck":
    say("notice", "Bootstrapped 14% (handshake): Handshaking with a relay")
    while True:
        say("warn", "Problem bootstrapping. Stuck at 14% (handshake): Handshaking with a relay. (Connection refused; CONNECTREFUSED; count 13; recommendation warn; host E5A4F065BA4E4CB193E50FFD310BA09788A27856 at 203.0.113.245:9020)")
        say("warn", "13 connections have failed:")
        time.sleep(0.05)
go = os.environ.get("FAKE_TOR_GO")
if go:
    while not os.path.exists(go):
        time.sleep(0.02)
for line in ("10% (conn_done): Connected to a relay", "50% (loading_descriptors): Loading relay descriptors", "75% (enough_dirinfo): Loaded enough directory info to build circuits", "100% (done): Done"):
    say("notice", "Bootstrapped " + line)
while True:
    time.sleep(0.1)
'''


def python_spawn(args: list[str], **kwargs) -> subprocess.Popen:
    """Run the fake tor script with this interpreter (args[0] is the script)."""
    return subprocess.Popen([sys.executable, *args], **kwargs)


def wait_for(check: Callable[[], bool], timeout: float = 10.0) -> None:
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if check():
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


@pytest.fixture
def fake_tor(tmp_path, monkeypatch) -> Path:
    folder = tmp_path / "engine" / "tor"
    folder.mkdir(parents=True)
    exe = folder / "tor"
    exe.write_text(FAKE_TOR, encoding="utf-8")
    monkeypatch.setenv("FAKE_TOR_LOG", str(tmp_path / "argv.jsonl"))
    monkeypatch.delenv("FAKE_TOR_SCENARIO", raising=False)
    monkeypatch.delenv("FAKE_TOR_GO", raising=False)
    return exe


@pytest.fixture
def make(tmp_path, fake_tor):
    made: list[TorService] = []

    def build(proxy: str | None = None, *, exe: Path | None = fake_tor, stall: float = 30.0, data: Path | None | str = "app", store=None):
        data = tmp_path / "appdata" if data == "app" else data
        store = store or SettingsStore(data, known_sources=[])
        if proxy is not None:
            store.update({"proxy": proxy})
        svc = TorService(store, data, exe, find=lambda: None, stall=stall, spawn=python_spawn)
        made.append(svc)
        return svc, store

    yield build
    for svc in made:
        svc.shutdown()


def argv_log(tmp_path) -> list[list[str]]:
    return [json.loads(line) for line in (tmp_path / "argv.jsonl").read_text().splitlines()]


def running(svc: TorService) -> bool:
    return svc.status()["state"] == "running"


# ---------------------------------------------------------------- finding tor
def make_exe(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


@pytest.mark.skipif(sys.platform == "win32", reason="checks the POSIX executable bit")
def test_find_tor_looks_in_the_shell_path_then_next_to_the_engine_then_on_path(tmp_path):
    base = tmp_path / "engine"
    base.mkdir()
    nowhere = lambda name: None  # noqa: E731
    assert tor.find_tor(env={}, base=base, which=nowhere) is None

    on_path = make_exe(tmp_path / "bin" / "tor")
    assert tor.find_tor(env={}, base=base, which=lambda name: str(on_path)) == on_path.resolve()

    beside = make_exe(tmp_path / "tor" / "tor")  # <engine>/../tor/tor, a resource of its own
    assert tor.find_tor(env={}, base=base, which=nowhere) == beside.resolve()

    inside = make_exe(base / "tor" / "tor")  # <engine>/tor/tor
    assert tor.find_tor(env={}, base=base, which=nowhere) == inside.resolve()

    given = make_exe(tmp_path / "given" / "tor")
    assert tor.find_tor(env={tor.TOR_ENV: str(given)}, base=base, which=nowhere) == given.resolve()
    # a wrong VANTAGE_TOR is skipped, not trusted
    assert tor.find_tor(env={tor.TOR_ENV: str(tmp_path / "missing")}, base=base, which=nowhere) == inside.resolve()

    plain = tmp_path / "plain" / "tor"
    plain.parent.mkdir()
    plain.write_text("not executable")
    assert tor.find_tor(env={tor.TOR_ENV: str(plain)}, base=base, which=nowhere) == inside.resolve()


def test_command_line_has_its_own_data_port_and_owner(tmp_path):
    exe = tmp_path / "tor" / tor.EXE_NAME
    data = tmp_path / "data dir with spaces"
    args = tor.command(exe, data, 43123, 4242)
    assert args[0] == str(exe) and "--ignore-missing-torrc" in args
    assert args[args.index("--DataDirectory") + 1] == str(data)
    assert args[args.index("--SocksPort") + 1] == "127.0.0.1:43123"
    assert args[args.index("--__OwningControllerProcess") + 1] == "4242"
    assert args[args.index("-f") + 1] == str(data / "torrc")
    assert args[args.index("--defaults-torrc") + 1] == str(data / "torrc-defaults")
    assert args[args.index("--Log") + 1] == "notice stdout"
    assert args[args.index("--ControlPort") + 1] == "0"
    assert "--GeoIPFile" not in args

    # the Expert Bundle keeps geoip files in data/ beside tor/
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "geoip").write_text("")
    (tmp_path / "data" / "geoip6").write_text("")
    args = tor.command(exe, data, 43123, 4242)
    assert args[args.index("--GeoIPFile") + 1] == str(tmp_path / "data" / "geoip")
    assert args[args.index("--GeoIPv6File") + 1] == str(tmp_path / "data" / "geoip6")


def test_child_env_undoes_the_frozen_library_path_and_puts_bundled_libraries_first(tmp_path):
    exe = tmp_path / "tor" / "tor"
    exe.parent.mkdir()
    env = {"LD_LIBRARY_PATH": "/frozen/_internal", "LD_LIBRARY_PATH_ORIG": "/usr/local/lib", "KEEP": "1"}
    out = tor.child_env(exe, env, frozen=True)
    assert out["LD_LIBRARY_PATH"] == "/usr/local/lib" and out["KEEP"] == "1" and "LD_LIBRARY_PATH_ORIG" not in out
    assert "LD_LIBRARY_PATH" not in tor.child_env(exe, {"LD_LIBRARY_PATH": "/frozen/_internal"}, frozen=True)
    assert tor.child_env(exe, {"LD_LIBRARY_PATH": "/dev/libs"}, frozen=False)["LD_LIBRARY_PATH"] == "/dev/libs"
    (exe.parent / "libevent-2.1.so.7").write_text("")
    if sys.platform.startswith("linux"):
        assert tor.child_env(exe, {}, frozen=False)["LD_LIBRARY_PATH"] == str(exe.parent)
        assert tor.child_env(exe, {"LD_LIBRARY_PATH": "/x"}, frozen=False)["LD_LIBRARY_PATH"] == str(exe.parent) + os.pathsep + "/x"


def test_child_env_leaves_out_the_token_and_the_appimage_libraries(tmp_path):
    exe = tmp_path / "tor" / "tor"
    exe.parent.mkdir()
    appdir = "/tmp/.mount_VantagX1"
    env = {
        "VANTAGE_TOKEN": "s3cret-token-value",
        "VANTAGE_TOR": "/opt/tor/tor",
        "HOME": "/home/daniel",
        "APPDIR": appdir,
        "APPIMAGE": "/home/daniel/Vantage.AppImage",
        # what the AppImage's AppRun and its GTK hook set, as PyInstaller then hands it on
        "LD_LIBRARY_PATH": "/frozen/_internal",
        "LD_LIBRARY_PATH_ORIG": f"{appdir}/usr/lib/:{appdir}/usr/lib/x86_64-linux-gnu/:{appdir}/lib/:/opt/extra/lib",
        "PATH": f"{appdir}/usr/bin/:{appdir}/usr/sbin/:/usr/local/bin:/usr/bin",
        "XDG_DATA_DIRS": f"{appdir}/usr/share:/usr/share:/usr/local/share",
        "GIO_MODULE_DIR": f"{appdir}//usr/lib/gio/modules",
        "PYTHONPATH": f"{appdir}/usr/share/pyshared/:",
        "DISPLAY": ":0",
    }
    out = tor.child_env(exe, env, frozen=True)
    assert not any(k.startswith("VANTAGE_") for k in out)
    if sys.platform == "win32":
        return
    assert out["LD_LIBRARY_PATH"] == "/opt/extra/lib"
    assert out["PATH"] == "/usr/local/bin:/usr/bin"
    assert out["XDG_DATA_DIRS"] == "/usr/share:/usr/local/share"
    # variables that only pointed into the image go altogether
    assert "GIO_MODULE_DIR" not in out and "PYTHONPATH" not in out and "LD_LIBRARY_PATH_ORIG" not in out
    assert out["APPDIR"] == appdir and out["DISPLAY"] == ":0" and out["HOME"] == "/home/daniel"

    # nothing but the image's own libraries: tor gets the system's
    only = {**env, "LD_LIBRARY_PATH_ORIG": f"{appdir}/usr/lib/:{appdir}/lib/"}
    assert "LD_LIBRARY_PATH" not in tor.child_env(exe, only, frozen=True)
    # a tor bundled inside the image keeps its own libraries first
    (exe.parent / "libevent-2.1.so.7").write_text("")
    if sys.platform.startswith("linux"):
        assert tor.child_env(exe, env, frozen=True)["LD_LIBRARY_PATH"] == str(exe.parent) + os.pathsep + "/opt/extra/lib"


def test_upstream_proxy_options():
    assert tor.upstream_for(None) is None
    assert tor.upstream_for("socks5h://127.0.0.1:9050") is None  # a Tor of the person's own
    assert tor.upstream_for("socks5://localhost:9150") is None
    assert tor.upstream_for("http://127.0.0.1:9050") == "http://127.0.0.1:9050"
    assert tor.upstream_for("socks5h://198.51.100.7:1080") == "socks5h://198.51.100.7:1080"
    with pytest.raises(TorError, match="https:// proxy"):
        tor.upstream_for("https://198.51.100.7:3128")

    assert tor.upstream_options(None) == []
    assert tor.upstream_options("http://198.51.100.7") == ["HTTPSProxy 198.51.100.7:80"]
    assert tor.upstream_options("socks5://[2001:db8::7]") == ["Socks5Proxy [2001:db8::7]:1080"]
    assert tor.upstream_options("http://daniel:p%22w%5C@proxy.example:3128") == [
        "HTTPSProxy proxy.example:3128",
        'HTTPSProxyAuthenticator "daniel:p\\"w\\\\"',
    ]
    assert tor.upstream_options("socks5h://daniel:pw%23x@198.51.100.7:1080") == [
        "Socks5Proxy 198.51.100.7:1080",
        'Socks5ProxyUsername "daniel"',
        'Socks5ProxyPassword "pw#x"',
    ]
    with pytest.raises(TorError, match="both a user name and a password"):
        tor.upstream_options("socks5://daniel@198.51.100.7:1080")
    with pytest.raises(TorError, match="characters"):
        tor.upstream_options("socks5://daniel:a%0Ab@198.51.100.7:1080")
    assert tor.shown_proxy("socks5h://daniel:pw@198.51.100.7:1080") == "socks5h://198.51.100.7:1080"
    assert tor.shown_proxy("http://[2001:db8::7]") == "http://[2001:db8::7]"


def test_messages_from_real_tor_lines():
    line = (
        "Dec 18 04:22:31.000 [warn] Problem bootstrapping. Stuck at 14% (handshake): Handshaking with a relay. "
        "(Connection refused; CONNECTREFUSED; count 13; recommendation warn; host BD6A at 203.0.113.9:80)"
    )
    m = tor._STUCK.search(line)
    assert m and tor.readable_problem(m.group(1)) == "connection refused"
    assert tor.readable_problem("DONE") is None
    m = tor._BOOTSTRAP.search("Dec 18 04:22:17.000 [notice] Bootstrapped 5% (conn): Connecting to a relay")
    assert m.groups() == ("5", "conn", "Connecting to a relay")
    assert tor._BOOTSTRAP.search("[notice] Bootstrapped 80%: Connecting to the Tor network").groups() == (
        "80",
        None,
        "Connecting to the Tor network",
    )
    stalled = tor.failure_message(14, "Handshaking with a relay", "connection refused", None, None)
    assert "no further than 14% (Handshaking with a relay)" in stalled and "connection refused" in stalled
    assert tor.failure_message(5, "x", None, "Failed to bind one of the listener ports.", 1) == "Tor could not open its local port. Try again."
    assert tor.failure_message(5, "x", None, "Error initializing keys; exiting", 1) == "Tor stopped: Error initializing keys; exiting."
    assert tor.failure_message(5, "Connecting to a relay", None, None, 3) == "Tor stopped at 5% (Connecting to a relay) with exit code 3."
    via = tor.failure_message(5, "Connecting to a relay", "connection refused", None, None, "http://198.51.100.20:3128")
    assert "through the proxy http://198.51.100.20:3128" in via and "no further than 5%" in via


# ---------------------------------------------------------------- starting and stopping
def test_turning_tor_on_routes_lookups_through_it_and_off_puts_the_proxy_back(make, tmp_path):
    svc, store = make(proxy="http://198.51.100.20:3128")
    assert svc.status() == {
        "available": True,
        "enabled": False,
        "state": "off",
        "progress": 0,
        "phase": None,
        "problem": None,
        "error": None,
        "proxy": None,
        "routing": False,
        "holding": False,
        "upstream": None,
        "version": None,
    }
    first = svc.enable()
    # the proxy changes at once, before tor is ready: nothing goes out directly meanwhile
    assert first["enabled"] is True and first["state"] in ("starting", "running")
    proxy = first["proxy"]
    assert proxy.startswith("socks5h://127.0.0.1:") and store.current.proxy == proxy and first["routing"] is True
    wait_for(lambda: running(svc))
    status = svc.status()
    assert status["progress"] == 100 and status["phase"] == "Connected" and status["version"] == "0.4.9.11"
    port = int(proxy.rsplit(":", 1)[1])
    with socket.create_connection(("127.0.0.1", port), timeout=2):
        pass  # the SOCKS port answers

    (argv,) = argv_log(tmp_path)
    assert argv[argv.index("--__OwningControllerProcess") + 1] == str(os.getpid())
    data = tmp_path / "appdata" / "tor"
    assert argv[argv.index("--DataDirectory") + 1] == str(data)
    assert (data / "torrc").read_text() == "HTTPSProxy 198.51.100.20:3128\n"  # tor goes out through the proxy set before
    if sys.platform != "win32":
        assert stat.S_IMODE(data.stat().st_mode) == 0o700
    saved = json.loads((tmp_path / "appdata" / "tor.json").read_text())
    assert saved == {"enabled": True, "proxy_before": "http://198.51.100.20:3128", "proxy": proxy}

    proc = svc._proc
    off = svc.disable()
    assert off["state"] == "off" and off["enabled"] is False and off["proxy"] is None and off["routing"] is False
    assert proc.poll() is not None
    assert store.current.proxy == "http://198.51.100.20:3128"
    assert json.loads((tmp_path / "appdata" / "tor.json").read_text())["enabled"] is False
    assert json.loads((tmp_path / "appdata" / "settings.json").read_text())["proxy"] == "http://198.51.100.20:3128"


def test_progress_is_reported_while_tor_connects(make, tmp_path, monkeypatch):
    go = tmp_path / "go"
    monkeypatch.setenv("FAKE_TOR_GO", str(go))
    svc, store = make()
    svc.enable()
    wait_for(lambda: svc.status()["progress"] == 5)
    status = svc.status()
    assert status["state"] == "starting" and status["phase"] == "Connecting to a relay" and status["routing"] is True
    go.write_text("go")
    wait_for(lambda: running(svc))
    svc.disable()
    assert store.current.proxy is None  # there was none before


def test_a_proxy_changed_by_hand_is_noticed_put_right_and_left_alone_when_tor_goes_off(make):
    svc, store = make()
    svc.enable()
    wait_for(lambda: running(svc))
    tor_proxy = svc.status()["proxy"]
    store.update({"proxy": "socks5h://127.0.0.1:9050"})
    assert svc.status()["routing"] is False and svc.status()["state"] == "running"
    again = svc.enable()  # turning it on again routes through it again, without a restart
    assert again["routing"] is True and again["proxy"] == tor_proxy and store.current.proxy == tor_proxy
    store.update({"proxy": "http://198.51.100.20:3128"})
    svc.disable()
    assert store.current.proxy == "http://198.51.100.20:3128"


@pytest.mark.parametrize("before", [None, "socks5h://198.51.100.1:1080"])
def test_a_proxy_set_by_hand_while_tor_is_on_comes_back_when_tor_goes_off(make, tmp_path, before):
    svc, store = make(proxy=before)
    svc.enable()
    wait_for(lambda: running(svc))
    store.update({"proxy": "socks5h://198.51.100.2:1080"})  # set by hand while Tor is on
    assert svc.status()["routing"] is False
    again = svc.enable()  # "Route through Tor" takes lookups back
    assert again["routing"] is True
    assert json.loads((tmp_path / "appdata" / "tor.json").read_text())["proxy_before"] == "socks5h://198.51.100.2:1080"
    wait_for(lambda: running(svc))
    svc.disable()
    assert store.current.proxy == "socks5h://198.51.100.2:1080"  # the person's last choice, not the older one


def test_a_proxy_cleared_by_hand_while_tor_is_on_stays_cleared(make):
    svc, store = make(proxy="socks5h://198.51.100.1:1080")
    svc.enable()
    wait_for(lambda: running(svc))
    store.update({"proxy": None})
    svc.enable()
    wait_for(lambda: running(svc))
    svc.disable()
    assert store.current.proxy is None


def torrc(tmp_path) -> str:
    return (tmp_path / "appdata" / "tor" / "torrc").read_text()


def test_tor_connects_through_the_proxy_that_was_set_before(make, tmp_path):
    svc, store = make(proxy="socks5h://daniel:pw@198.51.100.20:1080")
    first = svc.enable()
    assert first["upstream"] == "socks5h://198.51.100.20:1080"  # never the password
    wait_for(lambda: running(svc))
    assert torrc(tmp_path).splitlines() == [
        "Socks5Proxy 198.51.100.20:1080",
        'Socks5ProxyUsername "daniel"',
        'Socks5ProxyPassword "pw"',
    ]
    if sys.platform != "win32":
        assert stat.S_IMODE((tmp_path / "appdata" / "tor" / "torrc").stat().st_mode) == 0o600
    (argv,) = argv_log(tmp_path)
    assert not any("pw" in a for a in argv)  # the command line is readable by every local user
    assert (tmp_path / "appdata" / "tor" / "torrc-defaults").read_text() == ""
    svc.disable()
    assert store.current.proxy == "socks5h://daniel:pw@198.51.100.20:1080"
    assert svc.status()["upstream"] is None

    # turned on again without a proxy: the old upstream is gone from the torrc
    svc.enable()
    wait_for(lambda: running(svc))
    store.update({"proxy": "http://198.51.100.21:3128"})  # set by hand, then taken back: tor starts again through it
    old = svc._proc
    again = svc.enable()
    assert again["upstream"] == "http://198.51.100.21:3128" and old.poll() is not None
    wait_for(lambda: running(svc))
    assert torrc(tmp_path) == "HTTPSProxy 198.51.100.21:3128\n"
    svc.disable()
    assert store.current.proxy == "http://198.51.100.21:3128"


def test_a_tor_of_your_own_is_not_chained(make, tmp_path):
    svc, store = make(proxy="socks5h://127.0.0.1:9050")
    assert svc.enable()["upstream"] is None
    wait_for(lambda: running(svc))
    assert torrc(tmp_path) == ""
    svc.disable()
    assert store.current.proxy == "socks5h://127.0.0.1:9050"


def test_an_https_proxy_is_refused_before_anything_changes(make, tmp_path):
    svc, store = make(proxy="https://198.51.100.20:3128")
    with pytest.raises(TorError, match="https:// proxy") as caught:
        svc.enable()
    assert caught.value.status == 409
    assert store.current.proxy == "https://198.51.100.20:3128" and svc.status()["state"] == "off"
    assert svc.status()["enabled"] is False and not (tmp_path / "argv.jsonl").exists()


def test_tor_that_cannot_connect_is_stopped_and_lookups_stay_paused(make, monkeypatch):
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "stuck")
    svc, store = make(stall=0.4)
    svc.enable()
    wait_for(lambda: svc.status()["problem"] == "connection refused")
    proc = svc._proc
    wait_for(lambda: svc.status()["state"] == "failed")
    status = svc.status()
    assert "no further than 14% (Handshaking with a relay)" in status["error"] and "connection refused" in status["error"]
    assert status["enabled"] is True and status["proxy"] is None and status["routing"] is False
    assert proc.poll() is not None
    # the engine still points at tor's port: lookups fail instead of going out directly
    assert store.current.proxy.startswith("socks5h://127.0.0.1:")
    svc.disable()
    assert store.current.proxy is None


def test_tor_that_exits_reports_its_own_error(make, monkeypatch):
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "crash")
    svc, _ = make()
    svc.enable()
    wait_for(lambda: svc.status()["state"] == "failed")
    assert svc.status()["error"] == "Tor stopped: Error initializing keys; exiting."
    # trying again starts a fresh process
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "ok")
    svc.enable()
    wait_for(lambda: running(svc))


def test_status_says_whether_a_stopped_tor_still_holds_the_proxy(make, monkeypatch):
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "crash")
    svc, store = make("socks5h://198.51.100.2:1080")
    assert svc.status()["holding"] is False
    svc.enable()
    wait_for(lambda: svc.status()["state"] == "failed")
    assert svc.status()["holding"] is True  # lookups fail rather than go out
    store.update({"proxy": "https://198.51.100.3:8443"})  # set by hand while Tor is stopped
    assert svc.status()["holding"] is False
    with pytest.raises(TorError, match=r"https:// proxy.*then try again\.$"):
        svc.enable()
    svc.disable()
    assert svc.status()["holding"] is False


def test_a_failure_explained_in_a_warning_shows_the_warning(make, monkeypatch):
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "config")
    svc, _ = make()
    svc.enable()
    wait_for(lambda: svc.status()["state"] == "failed")
    assert svc.status()["error"] == 'Tor stopped: Failed to parse/validate config: Couldn\'t create private data directory "x".'


def test_a_relative_data_folder_is_made_absolute_for_tor(make, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    svc, _ = make(data=Path("relative-app"))
    svc.enable()
    wait_for(lambda: running(svc))
    (argv,) = argv_log(tmp_path)
    assert argv[argv.index("--DataDirectory") + 1] == str(tmp_path / "relative-app" / "tor")


def test_a_port_taken_in_the_meantime_is_retried_once(make, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_TOR_SCENARIO", "bind")
    svc, store = make()
    svc.enable()
    wait_for(lambda: running(svc))
    first, second = argv_log(tmp_path)
    port = second[second.index("--SocksPort") + 1].rsplit(":", 1)[1]
    assert store.current.proxy == f"socks5h://127.0.0.1:{port}"
    assert svc.status()["error"] is None


def test_without_a_data_folder_tor_uses_a_temporary_one(make, tmp_path):
    svc, store = make(data=None)
    svc.enable()
    wait_for(lambda: running(svc))
    folder = Path(svc._tmp)
    assert folder.is_dir() and folder != tmp_path / "appdata" / "tor"
    svc.shutdown()
    assert not folder.exists()


# ---------------------------------------------------------------- remembering the choice
def test_the_next_engine_start_brings_tor_back_on_a_new_port(make, tmp_path):
    svc, store = make(proxy="http://198.51.100.20:3128")
    svc.enable()
    wait_for(lambda: running(svc))
    old_proxy = store.current.proxy
    svc.shutdown()  # the engine stops; the choice and the proxy stay as they are
    assert store.current.proxy == old_proxy

    again, store2 = make()  # a new engine reading the same data folder
    assert store2.current.proxy == old_proxy and again.status()["enabled"] is True and again.status()["state"] == "off"
    again.resume()
    wait_for(lambda: running(again))
    assert store2.current.proxy == again.status()["proxy"]
    again.disable()
    assert store2.current.proxy == "http://198.51.100.20:3128"


def test_a_missing_program_keeps_the_switch_visible_and_lookups_paused(make, tmp_path):
    svc, store = make()
    svc.enable()
    wait_for(lambda: running(svc))
    stale = store.current.proxy
    svc.shutdown()

    gone, store2 = make(exe=None)
    assert gone.status()["available"] is False
    gone.resume()
    status = gone.status()
    assert status["enabled"] is True and status["state"] == "failed" and "missing" in status["error"]
    assert store2.current.proxy == stale  # nothing goes out directly
    off = gone.disable()  # the switch still works, and puts things back
    assert off["enabled"] is False and store2.current.proxy is None


def test_stop_all_stops_every_tor_this_process_started(make):
    first, _ = make()
    first.enable()
    wait_for(lambda: running(first))
    proc = first._proc
    tor.stop_all()
    assert proc.poll() is not None and first._proc is None
    status = first.status()
    assert status["state"] == "off" and status["enabled"] is True and status["proxy"] is None


def test_resume_does_nothing_when_tor_was_off(make, tmp_path):
    svc, store = make()
    svc.resume()
    assert svc.status()["state"] == "off" and not (tmp_path / "argv.jsonl").exists()


def test_unreadable_state_file_means_off(make, tmp_path):
    (tmp_path / "appdata").mkdir()
    (tmp_path / "appdata" / "tor.json").write_text("{not json")
    svc, _ = make()
    assert svc.status()["enabled"] is False
    (tmp_path / "appdata" / "tor.json").write_text('["a list"]')
    svc2, _ = make()
    assert svc2.status()["enabled"] is False


# ---------------------------------------------------------------- refusals
def test_without_tor_there_is_nothing_to_turn_on(make):
    svc, store = make(exe=None)
    assert svc.status()["available"] is False
    with pytest.raises(TorError) as caught:
        svc.enable()
    assert caught.value.status == 404 and store.current.proxy is None


class BrokenStore(SettingsStore):
    def update(self, patch):
        raise SettingsSaveError("Settings could not be saved (disk full).")


def test_a_proxy_that_cannot_be_saved_stops_tor_again(make, tmp_path):
    store = BrokenStore(tmp_path / "appdata", known_sources=[])
    svc, _ = make(store=store)
    with pytest.raises(TorError) as caught:
        svc.enable()
    assert caught.value.status == 500 and "disk full" in str(caught.value)
    status = svc.status()
    assert status["state"] == "failed" and status["enabled"] is False and svc._proc is None


def test_a_program_that_will_not_start(make, tmp_path):
    def refuse(args, **kwargs):
        raise PermissionError(13, "Permission denied")

    svc, _ = make()
    svc._spawn = refuse
    with pytest.raises(TorError, match="could not be started: Permission denied"):
        svc.enable()
    assert svc.status()["state"] == "failed"


# ---------------------------------------------------------------- HTTP
def asgi(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765")


async def poll(client: httpx.AsyncClient, state: str, timeout: float = 10.0) -> dict:
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        body = (await client.get("/tor")).json()
        if body["state"] == state:
            return body
        await asyncio.sleep(0.02)
    raise AssertionError(f"tor never reached {state}")


async def test_http_switch_and_status(make, tmp_path):
    svc, store = make()
    app = FastAPI()
    tor.install(app, store, tmp_path / "appdata", service=svc)
    async with app.router.lifespan_context(app), asgi(app) as client:
        r = await client.get("/tor")
        assert r.status_code == 200 and r.json()["available"] is True and r.json()["state"] == "off"
        assert (await client.put("/tor", json={"enabled": "yes"})).status_code == 422
        assert (await client.put("/tor", json={})).status_code == 422
        r = await client.put("/tor", json={"enabled": True})
        assert r.status_code == 200 and r.json()["enabled"] is True and r.json()["routing"] is True
        await poll(client, "running")
        proc = svc._proc
    # the app stopping stops tor, and keeps the choice for next time
    assert proc.poll() is not None and svc.status()["enabled"] is True


async def test_http_starts_tor_with_the_app_when_it_was_left_on(make, tmp_path):
    first, _ = make()
    first.enable()
    wait_for(lambda: running(first))
    first.shutdown()
    svc, store = make()
    app = FastAPI()
    tor.install(app, store, tmp_path / "appdata", service=svc)
    async with app.router.lifespan_context(app), asgi(app) as client:
        await poll(client, "running")
        r = await client.put("/tor", json={"enabled": False})
        assert r.json()["state"] == "off" and store.current.proxy is None


@pytest.mark.skipif(sys.platform == "win32", reason="terminate() is a hard kill on Windows")
async def test_status_answers_at_once_while_a_stubborn_tor_is_stopped(make, fake_tor, tmp_path, monkeypatch):
    # a tor that ignores SIGTERM keeps a stop waiting for STOP_GRACE, then it is killed
    fake_tor.write_text("import signal; signal.signal(signal.SIGTERM, signal.SIG_IGN)\n" + FAKE_TOR, encoding="utf-8")
    monkeypatch.setattr(tor, "STOP_GRACE", 1.5)
    svc, store = make()
    app = FastAPI()
    tor.install(app, store, tmp_path / "appdata", service=svc)
    async with asgi(app) as client:
        await client.put("/tor", json={"enabled": True})
        await poll(client, "running")
        stalls: list[float] = []

        async def ticker() -> None:
            last = time.monotonic()
            for _ in range(25):
                await asyncio.sleep(0.05)
                now = time.monotonic()
                stalls.append(now - last)
                last = now

        ticking = asyncio.create_task(ticker())
        stopping = asyncio.create_task(client.put("/tor", json={"enabled": False}))
        await asyncio.sleep(0.2)
        started = time.monotonic()
        body = (await client.get("/tor")).json()
        took = time.monotonic() - started
        await ticking
        off = await stopping
    assert took < 0.5 and max(stalls) < 0.5
    assert body["state"] in ("running", "off")
    assert off.json()["state"] == "off" and store.current.proxy is None


def slow_spawn(delay: float, made: list | None = None):
    """Process creation held up, as when an antivirus scans tor.exe on its first run."""

    def spawn(args: list[str], **kwargs) -> subprocess.Popen:
        time.sleep(delay)
        proc = python_spawn(args, **kwargs)
        if made is not None:
            made.append(proc)
        return proc

    return spawn


async def test_status_answers_at_once_while_tor_is_slow_to_start(make, tmp_path):
    svc, store = make()
    svc._spawn = slow_spawn(1.5)
    app = FastAPI()
    tor.install(app, store, tmp_path / "appdata", service=svc)
    async with asgi(app) as client:
        stalls: list[float] = []

        async def ticker() -> None:
            last = time.monotonic()
            for _ in range(25):
                await asyncio.sleep(0.05)
                now = time.monotonic()
                stalls.append(now - last)
                last = now

        ticking = asyncio.create_task(ticker())
        starting = asyncio.create_task(client.put("/tor", json={"enabled": True}))
        await asyncio.sleep(0.3)
        began = time.monotonic()
        body = (await client.get("/tor")).json()
        took = time.monotonic() - began
        await ticking
        assert (await starting).status_code == 200
        await poll(client, "running")
    assert took < 0.5 and max(stalls) < 0.5
    assert body["state"] == "starting" and body["proxy"] is None and body["routing"] is False


def test_a_tor_created_after_the_engine_stopped_is_stopped_too(make):
    svc, store = make()
    made: list[subprocess.Popen] = []
    svc._spawn = slow_spawn(1.0, made)
    outcome: list[BaseException | None] = []

    def turn_on() -> None:
        try:
            svc.enable()
            outcome.append(None)
        except tor.TorError as exc:
            outcome.append(exc)

    worker = threading.Thread(target=turn_on)
    worker.start()
    time.sleep(0.3)
    svc.shutdown()  # the engine closes while the process is still being created
    worker.join(10)
    assert isinstance(outcome[0], tor.TorError)
    assert len(made) == 1 and made[0].poll() is not None
    assert svc.status()["state"] == "off" and store.current.proxy is None


async def test_http_refusals_are_readable(make, tmp_path):
    svc, store = make(exe=None)
    app = FastAPI()
    tor.install(app, store, tmp_path / "appdata", service=svc)
    async with asgi(app) as client:
        r = await client.put("/tor", json={"enabled": True})
        assert r.status_code == 404 and r.json() == {"detail": "Tor is not part of this installation."}
        assert (await client.get("/tor")).json()["available"] is False
