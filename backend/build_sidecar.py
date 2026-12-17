"""Freeze the backend into a folder the desktop app ships as its lookup engine.

    python backend/build_sidecar.py   -> backend/dist/vantage-backend/vantage-backend[.exe]

The result is an unpacked folder (the executable plus an _internal/ directory),
not a single self-extracting file. A one-file build unpacks itself into the temp
folder on every launch, which costs seconds at startup, makes antivirus scan the
whole interpreter each time, and can leave the copy behind if it is killed.
tauri.conf.json bundles this folder as the `engine` resource.

Needs PyInstaller (pip install pyinstaller) on top of requirements.txt. Works the
same on Windows, macOS and Linux; run it on the platform you are building for.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent
NAME = "vantage-backend"

# Imported by name at runtime (uvicorn picks its loop/protocol classes from
# strings, anyio and httpcore load their backends lazily), so PyInstaller's
# import scan cannot see them.
HIDDEN_IMPORTS = [
    "app",
    "uvicorn.logging",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.lifespan.on",
    "h11",
    "anyio._backends._asyncio",
    "httpcore._backends.anyio",
    "socksio",
]
# Packages that ship data files or import their own modules lazily.
COLLECT_ALL = ["phonenumbers", "dns", "certifi"]
COLLECT_SUBMODULES = ["engine", "uvicorn"]
EXCLUDE = ["tkinter", "pytest", "_pytest"]


def exe_name(name: str) -> str:
    return name + (".exe" if sys.platform == "win32" else "")


def pyinstaller_args() -> list[str]:
    data_dir = BACKEND / "engine" / "data"
    # PyInstaller separates source and destination with ';' on Windows and ':' elsewhere
    args = [
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        NAME,
        "--distpath",
        str(BACKEND / "dist"),
        "--workpath",
        str(BACKEND / "build"),
        "--specpath",
        str(BACKEND / "build"),
        "--paths",
        str(BACKEND),
        "--add-data",
        f"{data_dir}{os.pathsep}engine/data",
    ]
    for module in HIDDEN_IMPORTS:
        args += ["--hidden-import", module]
    for package in COLLECT_ALL:
        args += ["--collect-all", package]
    for package in COLLECT_SUBMODULES:
        args += ["--collect-submodules", package]
    for module in EXCLUDE:
        args += ["--exclude-module", module]
    args.append(str(BACKEND / "server.py"))
    return args


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.parse_args()

    try:
        import PyInstaller.__main__ as pyinstaller
    except ImportError:
        sys.exit("PyInstaller is not installed: python -m pip install pyinstaller")

    pyinstaller.run(pyinstaller_args())
    folder = BACKEND / "dist" / NAME
    built = folder / exe_name(NAME)
    if not built.is_file():
        sys.exit(f"PyInstaller finished but {built} is missing")
    size = sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())
    print(f"built {folder} ({size / 1_048_576:.1f} MB unpacked)")


if __name__ == "__main__":
    main()
