import os
import socket
import subprocess
import sys
import threading
from pathlib import Path

import pytest

import server


def test_dev_defaults():
    config, args = server.resolve_options(["--dev"], env={})
    assert config.port == 8765 and config.token == "dev" and config.dev_origins is True
    assert config.data_dir is None and args.parent_pid is None


def test_sidecar_arguments():
    config, args = server.resolve_options(
        ["--port", "49152", "--token", "abc", "--parent-pid", "1234", "--data-dir", "/tmp/vantage"], env={}
    )
    assert config.port == 49152 and config.token == "abc" and config.dev_origins is False
    assert config.data_dir == Path("/tmp/vantage") and args.parent_pid == 1234
    assert "http://localhost:5123" not in config.origins


def test_environment_fallbacks():
    env = {"VANTAGE_PORT": "9000", "VANTAGE_TOKEN": "from-env", "VANTAGE_DATA_DIR": "/data"}
    config, _ = server.resolve_options([], env=env)
    assert (config.port, config.token, config.data_dir) == (9000, "from-env", Path("/data"))
    config, _ = server.resolve_options(["--token", "cli"], env=env)
    assert config.token == "cli"


def test_dev_origins_switch_alone():
    config, _ = server.resolve_options(["--token", "x", "--dev-origins"], env={})
    assert config.dev_origins and config.port == 8765 and config.token == "x"


@pytest.mark.parametrize(
    "argv, env",
    [([], {}), (["--port", "0", "--token", "x"], {}), (["--port", "abc", "--token", "x"], {}), (["--parent-pid", "-1", "--token", "x"], {}), ([], {"VANTAGE_PORT": "99999", "VANTAGE_TOKEN": "x"})],
)
def test_bad_arguments_exit(argv, env, capsys):
    with pytest.raises(SystemExit):
        server.resolve_options(argv, env=env)


def test_stdin_pipe_detection(monkeypatch):
    read_fd, write_fd = os.pipe()
    try:
        with os.fdopen(read_fd, "r") as pipe:
            monkeypatch.setattr(sys, "stdin", pipe)
            assert server.stdin_is_pipe()
            monkeypatch.setattr(sys, "stdin", None)
            assert not server.stdin_is_pipe()
    finally:
        os.close(write_fd)


def test_stdin_eof_exits(monkeypatch):
    exits = []
    monkeypatch.setattr(server, "_exit_now", lambda reason: exits.append(reason))
    read_fd, write_fd = os.pipe()
    os.write(write_fd, b"keepalive")
    os.close(write_fd)
    server._drain_stdin(read_fd)
    os.close(read_fd)
    assert exits == ["stdin closed"]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX watcher")
def test_parent_watch_exits_when_the_pid_is_gone(monkeypatch):
    class Exited(Exception):
        pass

    def fake_exit(reason):
        raise Exited(reason)

    monkeypatch.setattr(server, "_exit_now", fake_exit)
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    with pytest.raises(Exited, match="exited"):
        server._wait_posix(child.pid, interval=0.01)


@pytest.mark.parametrize("chunks", [[b"exit\n"], [b"ex", b"it\r\n"], [b"noise\nexit\n"]])
def test_exit_line_stops_before_eof(monkeypatch, chunks):
    exits = []
    monkeypatch.setattr(server, "_exit_now", lambda reason: exits.append(reason))
    read_fd, write_fd = os.pipe()
    for chunk in chunks:
        os.write(write_fd, chunk)
    try:
        # the write end is still open, so only the line can end the watch
        thread = threading.Thread(target=server._drain_stdin, args=(read_fd,), daemon=True)
        thread.start()
        thread.join(timeout=5)
        assert not thread.is_alive()
    finally:
        os.close(write_fd)
        os.close(read_fd)
    assert exits == ["asked to stop"]


def test_other_input_does_not_stop_the_backend(monkeypatch):
    exits = []
    monkeypatch.setattr(server, "_exit_now", lambda reason: exits.append(reason))
    read_fd, write_fd = os.pipe()
    os.write(write_fd, b"exits\nnot exit\nexit later")
    os.close(write_fd)
    server._drain_stdin(read_fd)
    os.close(read_fd)
    assert exits == ["stdin closed"]


def test_real_process_exits_on_the_stop_line():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen(
        [sys.executable, str(Path(server.__file__)), "--port", str(port), "--token", "t"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        proc.stdin.write(b"exit\n")
        proc.stdin.flush()
        assert proc.wait(timeout=20) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdin.close()
