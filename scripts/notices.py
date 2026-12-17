"""Write THIRD_PARTY_NOTICES.txt: the licences of everything that ships inside Vantage.

    backend/.venv/bin/python scripts/notices.py

Run it with the backend's virtual environment (it reads the engine's installed
packages) whenever a dependency is added, removed or upgraded, and commit the
result. It covers three parts of the app:

- the interface: npm packages bundled into the window (production dependencies only);
- the shell: Rust crates compiled into the Windows executable (normal dependencies
  of the `vantage` crate for x86_64-pc-windows-msvc; build-time-only crates do not ship);
- the lookup engine: the Python packages frozen into it, the Python runtime and
  PyInstaller's bootloader.

Identical licence texts are printed once, with every component that uses them.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import sysconfig
from collections import defaultdict
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "THIRD_PARTY_NOTICES.txt"
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
# The engine is frozen with this Python in CI (.github/workflows/build.yml), whatever
# version runs this script.
ENGINE_PYTHON = "3.12"
LICENSE_NAME = re.compile(r"^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$", re.I)
OWN = {"vantage"}


class Component:
    def __init__(self, part: str, name: str, version: str, license: str):
        self.part = part
        self.name = name
        self.version = version
        self.license = license or "see licence text"
        self.texts: list[str] = []

    @property
    def label(self) -> str:
        return f"{self.name} {self.version}"


def licence_files(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return sorted(p for p in folder.iterdir() if p.is_file() and LICENSE_NAME.match(p.name))


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace").strip()


# ------------------------------------------------------------------ npm
def npm_components() -> list[Component]:
    out = subprocess.run(
        ["npm", "ls", "--omit=dev", "--all", "--parseable"],
        cwd=ROOT, capture_output=True, text=True, check=False,
    ).stdout
    seen: dict[tuple[str, str], Component] = {}
    for line in out.splitlines():
        folder = Path(line.strip())
        if folder == ROOT or not (folder / "package.json").is_file():
            continue
        pkg = json.loads((folder / "package.json").read_text(encoding="utf-8"))
        name, version = pkg.get("name", folder.name), pkg.get("version", "")
        if (name, version) in seen:
            continue
        lic = pkg.get("license") or ""
        if isinstance(lic, dict):
            lic = lic.get("type", "")
        c = Component("Interface (npm)", name, version, lic)
        c.texts = [read(p) for p in licence_files(folder)]
        seen[(name, version)] = c
    return sorted(seen.values(), key=lambda c: c.name.lower())


# ------------------------------------------------------------------ cargo
def cargo_components() -> list[Component]:
    raw = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--filter-platform", WINDOWS_TARGET,
         "--manifest-path", str(ROOT / "src-tauri" / "Cargo.toml")],
        capture_output=True, text=True, check=True,
    ).stdout
    meta = json.loads(raw)
    packages = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    root = meta["resolve"]["root"]

    # follow normal dependencies only: build scripts and dev tools are not shipped
    keep: set[str] = set()
    stack = [root]
    while stack:
        pid = stack.pop()
        if pid in keep:
            continue
        keep.add(pid)
        for dep in nodes[pid]["deps"]:
            if any(k["kind"] is None for k in dep["dep_kinds"]):
                stack.append(dep["pkg"])

    found = []
    for pid in keep:
        p = packages[pid]
        if p["name"] in OWN:
            continue
        c = Component("Desktop shell (Rust)", p["name"], p["version"], p.get("license") or "")
        folder = Path(p["manifest_path"]).parent
        c.texts = [read(f) for f in licence_files(folder)]
        if not c.texts and p.get("license_file"):
            c.texts = [read(folder / p["license_file"])]
        found.append(c)
    return sorted(found, key=lambda c: c.name.lower())


# ------------------------------------------------------------------ python
def _requirement_names() -> list[str]:
    names = []
    for line in (ROOT / "backend" / "requirements.txt").read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            names.append(re.split(r"[\[=<>!~; ]", line, maxsplit=1)[0])
    return names


def python_components() -> list[Component]:
    from packaging.markers import default_environment
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name

    # the engine ships for Windows, so evaluate environment markers as Windows would
    env = default_environment()
    env.update({"sys_platform": "win32", "platform_system": "Windows", "os_name": "nt"})

    wanted: dict[str, set[str]] = {}
    for line in (ROOT / "backend" / "requirements.txt").read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            req = Requirement(line)
            wanted.setdefault(canonicalize_name(req.name), set()).update(req.extras)

    done: dict[str, Component] = {}
    queue = list(wanted.items())
    while queue:
        name, extras = queue.pop()
        if name in done:
            continue
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            sys.exit(f"{name} is not installed; run this with backend/.venv/bin/python")
        lic = dist.metadata.get("License-Expression") or dist.metadata.get("License") or ""
        if len(lic) > 80 or "\n" in lic or lic.strip().upper() == "UNKNOWN":  # pasted texts and placeholders
            lic = ""
        if not lic:
            classifiers = [c.split("::")[-1].strip() for c in dist.metadata.get_all("Classifier") or [] if c.startswith("License ::")]
            lic = ", ".join(classifiers)
        c = Component("Lookup engine (Python)", dist.metadata["Name"], dist.version, lic)
        texts = []
        for f in dist.files or []:
            if LICENSE_NAME.match(Path(str(f)).name) and ".dist-info" in str(f):
                path = Path(dist.locate_file(f))
                if path.is_file():
                    texts.append(read(path))
        c.texts = texts
        done[name] = c
        for spec in dist.requires or []:
            req = Requirement(spec)
            ok = any(req.marker is None or req.marker.evaluate({**env, "extra": e}) for e in (extras or {""}))
            if ok:
                queue.append((canonicalize_name(req.name), set(req.extras)))

    found = sorted(done.values(), key=lambda c: c.name.lower())

    runtime = Component("Lookup engine (Python)", "CPython", ENGINE_PYTHON, "PSF-2.0")
    for candidate in (Path(sys.base_prefix) / "LICENSE.txt", Path(sysconfig.get_paths()["stdlib"]) / "LICENSE.txt"):
        if candidate.is_file():
            runtime.texts = [read(candidate)]
            break
    found.append(runtime)

    try:
        pyi = metadata.distribution("pyinstaller")
        boot = Component("Lookup engine (Python)", "PyInstaller bootloader", pyi.version,
                         "GPL-2.0-or-later WITH Bootloader-exception")
        boot.texts = [read(Path(pyi.locate_file(f))) for f in pyi.files or []
                      if Path(str(f)).name.upper().startswith("COPYING") and Path(pyi.locate_file(f)).is_file()]
        found.append(boot)
    except metadata.PackageNotFoundError:
        sys.exit("PyInstaller is not installed in this environment; install the version CI uses first")
    return found


# ------------------------------------------------------------------ output
BSD_3_BODY = """Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of
   conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of
   conditions and the following disclaimer in the documentation and/or other materials
   provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to
   endorse or promote products derived from this software without specific prior written
   permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS
OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE
GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
OF THE POSSIBILITY OF SUCH DAMAGE."""


def standard_text(spdx: str, parts: list[Component]) -> str | None:
    """The plain text of a common licence, for components that ship none."""
    if spdx == "MIT":
        own = read(ROOT / "LICENSE")
        return own[own.index("Permission is hereby granted"):]
    if spdx == "BSD-3-Clause":
        return BSD_3_BODY
    starts = {"Apache-2.0": "Apache License", "MPL-2.0": "Mozilla Public License Version 2.0"}.get(spdx)
    if starts:
        # borrow the full text from a component that ships it verbatim
        for c in parts:
            for t in c.texts:
                at = t.find(starts)
                if 0 <= at < 400:
                    return t[at:]
    return None


def render(parts: list[Component]) -> str:
    by_text: dict[str, list[Component]] = defaultdict(list)
    missing: list[Component] = []
    for c in parts:
        if not c.texts:
            missing.append(c)
        for t in c.texts:
            by_text[re.sub(r"[ \t]+\n", "\n", t)].append(c)

    lines = [
        "THIRD-PARTY NOTICES",
        "",
        "Vantage is released under the MIT licence (see LICENSE). It is built on the open-source",
        "software listed below, which comes with its own licences. Each licence text is printed",
        "once, followed by the components it applies to.",
        "",
        "The Windows installer also carries Microsoft's Edge WebView2 Runtime installer, which",
        "Microsoft permits applications to redistribute:",
        "https://developer.microsoft.com/microsoft-edge/webview2/",
        "",
        "This file is generated by scripts/notices.py.",
        "",
    ]
    for part in ("Interface (npm)", "Desktop shell (Rust)", "Lookup engine (Python)"):
        items = [c for c in parts if c.part == part]
        lines += ["=" * 78, f"{part}: {len(items)} components", "=" * 78, ""]
        for c in items:
            lines.append(f"  {c.label:<52} {c.license}")
        lines.append("")

    lines += ["=" * 78, "Licence texts", "=" * 78, ""]
    for text, users in sorted(by_text.items(), key=lambda kv: (kv[1][0].name.lower(), kv[0])):
        names = sorted({c.label for c in users}, key=str.lower)
        lines += ["-" * 78, "Applies to: " + ", ".join(names), "-" * 78, "", text, ""]

    if missing:
        lines += ["=" * 78, "Components without a licence file in their package", "=" * 78, "",
                  "These declare the licence below in their metadata but ship no text of it. The",
                  "standard text of each of those licences follows; the copyright belongs to each",
                  "component's authors.", ""]
        for c in missing:
            lines.append(f"  {c.label:<52} {c.license}")
        lines.append("")
        for spdx in sorted({c.license for c in missing}):
            text = standard_text(spdx, parts)
            if text:
                lines += ["-" * 78, f"Standard text: {spdx}", "-" * 78, "", text, ""]
    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    parts = npm_components() + cargo_components() + python_components()
    OUT.write_text(render(parts), encoding="utf-8")
    counts = defaultdict(int)
    for c in parts:
        counts[c.part] += 1
    missing = sum(1 for c in parts if not c.texts)
    print(f"wrote {OUT.relative_to(ROOT)}: " + ", ".join(f"{k} {v}" for k, v in counts.items()) + f"; {missing} without a licence file")


if __name__ == "__main__":
    main()
