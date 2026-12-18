"""Every lookup Vantage can run. Importing this package registers them all in engine.registry.REGISTRY.

Sources are found, not listed: a new file in this folder, or in a sub-package such as
keyed/ (which needs an __init__.py), is imported here without editing anything shared.
Files whose names start with an underscore are helpers and are skipped. A folder of
modules without an __init__.py would be skipped too (Python does not list it as a
package, and a frozen build would not carry it), and so would a folder inside a
sub-package (only one level is walked); discover() logs both and UNLOADED names them,
and a test fails on either.

Import order is registration order, which is the order sources appear in a run's plan
and in /sources, so it is fixed rather than left to the file system: the 2.0 modules
first in the order below (related sources together), then every other top-level module
by name, then each sub-package by name with its modules by name.
"""
from __future__ import annotations

import importlib
import logging
import os
import pkgutil

log = logging.getLogger("vantage.transforms")

# 2.0's order, kept so the sources people already know stay where they were
FIRST = ("footprint", "github", "email", "mail", "domain", "rdap", "ip", "phone", "crypto", "local")


def _children(path: list[str]) -> dict[str, bool]:
    """name -> is a package, for the importable children of a package, helpers left out."""
    return {m.name: m.ispkg for m in pkgutil.iter_modules(path) if not m.name.startswith("_")}


def _load(name: str, loaded: list[str]) -> None:
    importlib.import_module(name)
    loaded.append(name)


def _folders(base: str) -> list[tuple[str, str, bool]]:
    """(name, path, has __init__.py) for the folders in base that hold Python files."""
    out: list[tuple[str, str, bool]] = []
    try:
        entries = sorted(os.scandir(base), key=lambda d: d.name)
    except OSError:  # a frozen build: modules are not files on disk
        return out
    for d in entries:
        if not d.is_dir() or d.name.startswith(("_", ".")):
            continue
        try:
            names = os.listdir(d.path)
        except OSError:
            continue
        if any(n.endswith(".py") for n in names):
            out.append((d.name, d.path, "__init__.py" in names))
    return out


def unloaded(path: list[str]) -> list[str]:
    """Folders of Python files under path that discover() cannot load: a folder without an
    __init__.py, and any folder inside a sub-package. Empty in a frozen build."""
    out: list[str] = []
    for base in path:
        for name, folder, packaged in _folders(base):
            if not packaged:
                out.append(name)
                continue
            out.extend(f"{name}/{inner}" for inner, _, _ in _folders(folder))
    return out


def discover(package: str = __name__, path: list[str] | None = None, first: tuple[str, ...] = FIRST) -> tuple[str, ...]:
    """Import every source module of package in a stable order and return their dotted names."""
    loaded: list[str] = []
    path = list(__path__ if path is None else path)
    for folder in unloaded(path):
        log.warning("%s: the folder %s is not loaded (it needs an __init__.py, one level deep at most)", package, folder)
    found = _children(path)
    # first is imported by name even when the listing misses it (a frozen build whose
    # importer cannot list modules), so the 2.0 sources are there whatever happens
    for name in first:
        if not found.get(name, False):
            _load(f"{package}.{name}", loaded)
    for name in sorted(n for n, pkg in found.items() if not pkg and n not in first):
        _load(f"{package}.{name}", loaded)
    for pkg in sorted(n for n, is_pkg in found.items() if is_pkg):
        sub = importlib.import_module(f"{package}.{pkg}")
        inner = _children(list(getattr(sub, "__path__", [])))
        for name in sorted(n for n, is_pkg in inner.items() if not is_pkg):
            _load(f"{sub.__name__}.{name}", loaded)
    return tuple(loaded)


MODULES: tuple[str, ...] = discover()
# folders of source files that were not loaded (see unloaded); a test keeps this empty
UNLOADED: tuple[str, ...] = tuple(unloaded(list(__path__)))
