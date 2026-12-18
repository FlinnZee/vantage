"""Write THIRD_PARTY_NOTICES.txt: the licences of everything that ships inside Vantage.

    backend/.venv/bin/python scripts/notices.py

Run it with the backend's virtual environment (it reads the engine's installed
packages) whenever a dependency or a bundled data file is added, removed or upgraded,
and commit the result. It covers four parts of the app, for the Windows installer and
the Linux packages alike (a component that ships on one of them only says so):

- the interface: npm packages bundled into the window (production dependencies only);
- the shell: Rust crates compiled into the executable (normal dependencies of the
  `vantage` crate for x86_64-pc-windows-msvc and x86_64-unknown-linux-gnu; build-time-only
  crates do not ship);
- the lookup engine: the Python packages frozen into it (with environment markers read
  as Windows and as Linux), the Python runtime and PyInstaller's bootloader. A package
  that only one platform needs and that is not installed here is read from its wheel,
  which pip downloads for that platform;
- bundled data and programs: the lists in backend/engine/data, the offline IP databases
  and the Tor program that the release build adds (.github/workflows/build.yml).

The Linux build job appends one more part to the copy the Linux packages ship: the
copyright files of the system libraries that PyInstaller freezes into the engine there.

Identical licence texts are printed once, with every component that uses them.
"""
from __future__ import annotations

import email
import hashlib
import json
import re
import subprocess
import sys
import sysconfig
import tempfile
import urllib.request
import zipfile
from collections import defaultdict
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "THIRD_PARTY_NOTICES.txt"
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
LINUX_TARGET = "x86_64-unknown-linux-gnu"
DATA = ROOT / "backend" / "engine" / "data"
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
        self.only: str | None = None  # "Windows" or "Linux" when it ships on one platform only

    @property
    def label(self) -> str:
        return f"{self.name} {self.version}".strip()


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
def _shipped_crates(target: str) -> dict[str, dict]:
    raw = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--filter-platform", target,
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
    return {pid: packages[pid] for pid in keep}


def cargo_components() -> list[Component]:
    per_target = {"Windows": _shipped_crates(WINDOWS_TARGET), "Linux": _shipped_crates(LINUX_TARGET)}
    found: dict[str, Component] = {}
    for crates in per_target.values():
        for pid, p in crates.items():
            if p["name"] in OWN or pid in found:
                continue
            c = Component("Desktop shell (Rust)", p["name"], p["version"], p.get("license") or "")
            folder = Path(p["manifest_path"]).parent
            c.texts = [read(f) for f in licence_files(folder)]
            if not c.texts and p.get("license_file"):
                c.texts = [read(folder / p["license_file"])]
            found[pid] = c
    for pid, c in found.items():
        on = [platform for platform, crates in per_target.items() if pid in crates]
        c.only = on[0] if len(on) == 1 else None
    return sorted(found.values(), key=lambda c: (c.name.lower(), c.version))


# ------------------------------------------------------------------ python
# How environment markers read on each platform the engine is frozen for.
PLATFORM_MARKERS = {
    "Windows": {"sys_platform": "win32", "platform_system": "Windows", "os_name": "nt", "platform_machine": "AMD64"},
    "Linux": {"sys_platform": "linux", "platform_system": "Linux", "os_name": "posix", "platform_machine": "x86_64"},
}
# pip's platform tags, to fetch a package that is only needed elsewhere (CI builds Linux on Ubuntu 22.04)
PIP_PLATFORMS = {
    "Windows": ["win_amd64"],
    "Linux": ["manylinux_2_35_x86_64", "manylinux_2_28_x86_64", "manylinux_2_17_x86_64", "manylinux2014_x86_64", "linux_x86_64"],
}


class Package:
    """A Python package's metadata and licence texts, from an installed copy or a downloaded wheel."""

    def __init__(self, meta, texts: list[str]):
        self.metadata = meta
        self.name: str = meta["Name"]
        self.version: str = meta["Version"]
        self.requires: list[str] = list(meta.get_all("Requires-Dist") or [])
        self.texts = texts

    def component(self) -> Component:
        lic = self.metadata.get("License-Expression") or self.metadata.get("License") or ""
        if len(lic) > 80 or "\n" in lic or lic.strip().upper() == "UNKNOWN":  # pasted texts and placeholders
            lic = ""
        if not lic:
            classifiers = [c.split("::")[-1].strip() for c in self.metadata.get_all("Classifier") or [] if c.startswith("License ::")]
            lic = ", ".join(classifiers)
        c = Component("Lookup engine (Python)", self.name, self.version, lic)
        c.texts = list(self.texts)
        return c


def _installed(name: str) -> Package | None:
    try:
        dist = metadata.distribution(name)
    except metadata.PackageNotFoundError:
        return None
    texts = []
    for f in dist.files or []:
        if LICENSE_NAME.match(Path(str(f)).name) and ".dist-info" in str(f):
            path = Path(dist.locate_file(f))
            if path.is_file():
                texts.append(read(path))
    return Package(dist.metadata, texts)


_WHEELS: dict[tuple[str, str], Package] = {}


def _from_wheel(spec: str, platform: str) -> Package:
    """Download the wheel pip would install for the engine on `platform` and read it."""
    if (spec, platform) in _WHEELS:
        return _WHEELS[(spec, platform)]
    with tempfile.TemporaryDirectory() as tmp:
        cmd = [sys.executable, "-m", "pip", "download", "--quiet", "--no-deps", "--only-binary=:all:",
               "--python-version", ENGINE_PYTHON, "--implementation", "cp", "--dest", tmp]
        cmd += [f"--platform={tag}" for tag in PIP_PLATFORMS[platform]]
        done = subprocess.run([*cmd, spec], capture_output=True, text=True, check=False)
        wheels = sorted(Path(tmp).glob("*.whl"))
        if done.returncode or not wheels:
            sys.exit(f"{spec} is needed on {platform} and is not installed here; pip could not fetch it either:\n{done.stderr}")
        with zipfile.ZipFile(wheels[0]) as whl:
            names = [n for n in whl.namelist() if ".dist-info/" in n]
            meta = email.message_from_bytes(whl.read(next(n for n in names if n.endswith(".dist-info/METADATA"))))
            texts = [whl.read(n).decode("utf-8", "replace").strip() for n in names
                     if LICENSE_NAME.match(n.rsplit("/", 1)[-1]) or "/licenses/" in n]
    package = Package(meta, [t for t in texts if t])
    _WHEELS[(spec, platform)] = package
    return package


def _engine_packages(platform: str) -> dict[str, Package]:
    """Every package the engine is frozen with on `platform`, by canonical name."""
    from packaging.markers import default_environment
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name

    env = default_environment()
    env.update(PLATFORM_MARKERS[platform])
    env.update({"python_version": ENGINE_PYTHON, "implementation_name": "cpython", "platform_python_implementation": "CPython"})
    if not env["python_full_version"].startswith(ENGINE_PYTHON + "."):
        env["python_full_version"] = ENGINE_PYTHON + ".0"

    def applies(req, extras) -> bool:
        return any(req.marker is None or req.marker.evaluate({**env, "extra": e}) for e in (extras or {""}))

    queue: list[tuple[object, set[str]]] = []
    for line in (ROOT / "backend" / "requirements.txt").read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            req = Requirement(line)
            if applies(req, set()):
                queue.append((req, set(req.extras)))

    done: dict[str, Package] = {}
    while queue:
        req, extras = queue.pop()
        name = canonicalize_name(req.name)
        if name in done:
            continue
        package = _installed(name)
        if package is None:
            package = _from_wheel(f"{req.name}{req.specifier}", platform)
        done[name] = package
        for spec in package.requires:
            dep = Requirement(spec)
            if applies(dep, extras):
                queue.append((dep, set(dep.extras)))
    return done


def python_components() -> list[Component]:
    per_platform = {platform: _engine_packages(platform) for platform in PLATFORM_MARKERS}
    found: dict[tuple[str, str], Component] = {}
    where: dict[tuple[str, str], set[str]] = defaultdict(set)
    for platform, packages in per_platform.items():
        for package in packages.values():
            key = (package.name.lower(), package.version)
            found.setdefault(key, package.component())
            where[key].add(platform)
    for key, c in found.items():
        c.only = next(iter(where[key])) if len(where[key]) == 1 else None
    found_list = sorted(found.values(), key=lambda c: c.name.lower())

    runtime = Component("Lookup engine (Python)", "CPython", ENGINE_PYTHON, "PSF-2.0")
    for candidate in (Path(sys.base_prefix) / "LICENSE.txt", Path(sysconfig.get_paths()["stdlib"]) / "LICENSE.txt"):
        if candidate.is_file():
            runtime.texts = [read(candidate)]
            break
    found_list.append(runtime)

    try:
        pyi = metadata.distribution("pyinstaller")
        boot = Component("Lookup engine (Python)", "PyInstaller bootloader", pyi.version,
                         "GPL-2.0-or-later WITH Bootloader-exception")
        boot.texts = [read(Path(pyi.locate_file(f))) for f in pyi.files or []
                      if Path(str(f)).name.upper().startswith("COPYING") and Path(pyi.locate_file(f)).is_file()]
        found_list.append(boot)
    except metadata.PackageNotFoundError:
        sys.exit("PyInstaller is not installed in this environment; install the version CI uses first")
    return found_list


# ------------------------------------------------------------------ bundled data and programs
DATA_PART = "Bundled data and programs"
# Files in backend/engine/data that Vantage made itself and that carry no third-party licence.
OWN_DATA = {"ATTRIBUTION.md", "country_centroids.json", "disposable_domains.txt", "sites.json"}
# Added to backend/engine/data by the release build only (never committed).
RELEASE_DATA = {"dbip-country-lite.mmdb", "dbip-asn-lite.mmdb"}

GPL3_URL = "https://www.gnu.org/licenses/gpl-3.0.txt"
GPL3_SHA256 = "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"
GPL3_LOCAL = Path("/usr/share/common-licenses/GPL-3")

# The LICENSE file of Tor's source code (tor 0.4.9.18), verbatim. It covers Tor and the code
# from other projects inside it, and the geoip files.
TOR_LICENSE = """                    This file contains the license for Tor,
        a free software project to provide anonymity on the Internet.

        It also lists the licenses for other components used by Tor.

       For more information about Tor, see https://www.torproject.org/.

             If you got this file as a part of a larger bundle,
        there may be other license terms that you should be aware of.

===============================================================================
Tor is distributed under the "3-clause BSD" license, a commonly used
software license that means Tor is both free software and open source:

Copyright (c) 2001-2004, Roger Dingledine
Copyright (c) 2004-2006, Roger Dingledine, Nick Mathewson
Copyright (c) 2007-2019, The Tor Project, Inc.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.

    * Neither the names of the copyright owners nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
===============================================================================
src/ext/strlcat.c and src/ext/strlcpy.c by Todd C. Miller are licensed
under the following license:

 * Copyright (c) 1998 Todd C. Miller <Todd.Miller@courtesan.com>
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products
 *    derived from this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL
 * THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
 * OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
 * OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
 * ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
===============================================================================
src/ext/tor_queue.h is licensed under the following license:

 * Copyright (c) 1991, 1993
 *      The Regents of the University of California.  All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.

===============================================================================
src/ext/csiphash.c is licensed under the following license:

 Copyright (c) 2013  Marek Majkowski <marek@popcount.org>

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights
 to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 copies of the Software, and to permit persons to whom the Software is
 furnished to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
===============================================================================
Trunnel is distributed under this license:

Copyright 2014  The Tor Project, Inc.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.

    * Neither the names of the copyright owners nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

===============================================================================
getdelim.c is distributed under this license:

 Copyright (c) 2011 The NetBSD Foundation, Inc.
 All rights reserved.

 This code is derived from software contributed to The NetBSD Foundation
 by Christos Zoulas.

 Redistribution and use in source and binary forms, with or without
 modification, are permitted provided that the following conditions
 are met:
 1. Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.
 2. Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

 THIS SOFTWARE IS PROVIDED BY THE NETBSD FOUNDATION, INC. AND CONTRIBUTORS
 ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED
 TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
 PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR CONTRIBUTORS
 BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
 CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
 SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
 CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 POSSIBILITY OF SUCH DAMAGE.

===============================================================================
src/config/geoip and src/config/geoip6:

These files are based on the IPFire Location Database. For more
information, see https://location.ipfire.org/.

The data is distributed under a creative commons "BY-SA 4.0" license.

Find the full license terms at:
     https://creativecommons.org/licenses/by-sa/4.0/

===============================================================================
m4/pc_from_ucontext.m4 is available under the following license.  Note that
it is *not* built into the Tor software.

Copyright (c) 2005, Google Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
    * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

===============================================================================
m4/pkg.m4 is available under the following license.  Note that
it is *not* built into the Tor software.

pkg.m4 - Macros to locate and utilise pkg-config.            -*- Autoconf -*-
serial 1 (pkg-config-0.24)

Copyright © 2004 Scott James Remnant <scott@netsplit.com>.

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, write to the Free Software
Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA.

As a special exception to the GNU General Public License, if you
distribute this file as part of a program that contains a
configuration script generated by Autoconf, you may include it under
the same distribution terms that you use for the rest of that program.
===============================================================================
src/ext/readpassphrase.[ch] are distributed under this license:

  Copyright (c) 2000-2002, 2007 Todd C. Miller <Todd.Miller@courtesan.com>

  Permission to use, copy, modify, and distribute this software for any
  purpose with or without fee is hereby granted, provided that the above
  copyright notice and this permission notice appear in all copies.

  THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
  WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
  MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
  ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
  WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
  ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
  OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

  Sponsored in part by the Defense Advanced Research Projects
  Agency (DARPA) and Air Force Research Laboratory, Air Force
  Materiel Command, USAF, under agreement number F39502-99-1-0512.

===============================================================================
src/ext/mulodi4.c is distributed under this license:

     =========================================================================
     compiler_rt License
     =========================================================================

     The compiler_rt library is dual licensed under both the
     University of Illinois "BSD-Like" license and the MIT license.
     As a user of this code you may choose to use it under either
     license.  As a contributor, you agree to allow your code to be
     used under both.

     Full text of the relevant licenses is included below.

     =========================================================================

     University of Illinois/NCSA
     Open Source License

     Copyright (c) 2009-2016 by the contributors listed in CREDITS.TXT

     All rights reserved.

     Developed by:

         LLVM Team

         University of Illinois at Urbana-Champaign

         http://llvm.org

     Permission is hereby granted, free of charge, to any person
     obtaining a copy of this software and associated documentation
     files (the "Software"), to deal with the Software without
     restriction, including without limitation the rights to use,
     copy, modify, merge, publish, distribute, sublicense, and/or sell
     copies of the Software, and to permit persons to whom the
     Software is furnished to do so, subject to the following
     conditions:

         * Redistributions of source code must retain the above
           copyright notice, this list of conditions and the following
           disclaimers.

         * Redistributions in binary form must reproduce the above
           copyright notice, this list of conditions and the following
           disclaimers in the documentation and/or other materials
           provided with the distribution.

         * Neither the names of the LLVM Team, University of Illinois
           at Urbana-Champaign, nor the names of its contributors may
           be used to endorse or promote products derived from this
           Software without specific prior written permission.

     THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
     EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
     OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
     NONINFRINGEMENT.  IN NO EVENT SHALL THE CONTRIBUTORS OR COPYRIGHT
     HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
     WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
     FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
     OTHER DEALINGS WITH THE SOFTWARE.

     =========================================================================

     Copyright (c) 2009-2015 by the contributors listed in CREDITS.TXT

     Permission is hereby granted, free of charge, to any person
     obtaining a copy of this software and associated documentation
     files (the "Software"), to deal in the Software without
     restriction, including without limitation the rights to use,
     copy, modify, merge, publish, distribute, sublicense, and/or sell
     copies of the Software, and to permit persons to whom the
     Software is furnished to do so, subject to the following
     conditions:

     The above copyright notice and this permission notice shall be
     included in all copies or substantial portions of the Software.

     THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
     EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
     OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
     NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
     HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
     WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
     FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
     OTHER DEALINGS IN THE SOFTWARE.

     =========================================================================
     Copyrights and Licenses for Third Party Software Distributed with LLVM:
     =========================================================================

     The LLVM software contains code written by third parties.  Such
     software will have its own individual LICENSE.TXT file in the
     directory in which it appears.  This file will describe the
     copyrights, license, and restrictions which apply to that code.

     The disclaimer of warranty in the University of Illinois Open
     Source License applies to all code in the LLVM Distribution, and
     nothing in any of the other licenses gives permission to use the
     names of the LLVM Team or the University of Illinois to endorse
     or promote products derived from this Software.

===============================================================================
Parts of src/ext/polyval are based on Thomas Pornin's GHASH implementation in
BearSSL, and distributed under the following license:

        Copyright (c) 2016 Thomas Pornin <pornin@bolet.org>

        Permission is hereby granted, free of charge, to any person obtaining
        a copy of this software and associated documentation files (the
        "Software"), to deal in the Software without restriction, including
        without limitation the rights to use, copy, modify, merge, publish,
        distribute, sublicense, and/or sell copies of the Software, and to
        permit persons to whom the Software is furnished to do so, subject to
        the following conditions:

        The above copyright notice and this permission notice shall be
        included in all copies or substantial portions of the Software.

        THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
        EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
        MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
        NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
        BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
        ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
        CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
        SOFTWARE.


===============================================================================
If you got Tor as a static binary with OpenSSL included, then you should know:
 "This product includes software developed by the OpenSSL Project
 for use in the OpenSSL Toolkit (http://www.openssl.org/)"
==============================================================================="""

TOR_NOTE = """The Windows installer carries tor.exe from the Tor Project's Tor Expert Bundle
(the tor that Tor Browser ships), with its geoip and geoip6 files, in engine\\tor.

That tor is built with --enable-gpl, which includes GPL-licensed code, so tor.exe as a
whole is distributed under the GNU General Public License, version 3. The full text of
the GPL is in this file, together with Tor's own licence (3-clause BSD) and those of the
code from other projects inside it.

Vantage ships tor.exe unchanged. Its complete source code is published by the Tor
Project for every release:

  https://dist.torproject.org/tor-<version>.tar.gz (current releases)
  https://archive.torproject.org/tor-package-archive/tor-<version>.tar.gz (every release)
  https://gitlab.torproject.org/tpo/core/tor/-/tree/tor-<version> (the source tree)

and the recipes Tor Browser builds it with are at
https://gitlab.torproject.org/tpo/applications/tor-browser-build. The installer's copy of
this file ends with the exact version of the tor it carries and the links to its source;
"engine\\tor\\tor.exe --version" also names it."""

LIBEVENT_LICENSE = """Libevent is available for use under the following license, commonly known
as the 3-clause (or "modified") BSD license:

Copyright (c) 2000-2007 Niels Provos <provos@citi.umich.edu>
Copyright (c) 2007-2012 Niels Provos and Nick Mathewson

""" + "{BSD_3_BODY}"

ZLIB_LICENSE = """(C) 1995-2024 Jean-loup Gailly and Mark Adler

This software is provided 'as-is', without any express or implied
warranty.  In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.

Jean-loup Gailly        Mark Adler
jloup@gzip.org          madler@alumni.caltech.edu"""

XZ_NOTICE = """liblzma, from XZ Utils (https://tukaani.org/xz/), is in the public domain up to
XZ Utils 5.4 and under the BSD Zero Clause License from 5.6 on:

Permission to use, copy, modify, and/or distribute this
software for any purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL
DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA
OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE."""

ZSTD_LICENSE = """BSD License

For Zstandard software

Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

 * Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

 * Neither the name Facebook, nor Meta, nor the names of its contributors may
   be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE."""

DBIP_NOTICE = """IP Geolocation by DB-IP (https://db-ip.com).

The offline IP databases (engine/_internal/engine/data/dbip-country-lite.mmdb and
dbip-asn-lite.mmdb) are DB-IP's "IP to Country Lite" and "IP to ASN Lite" databases,
downloaded from https://db-ip.com/db/lite.php when each release is built, in the
edition of that month, and bundled unchanged. Updated copies that Vantage downloads
later on request are the same databases in a later edition.

They are licensed under the Creative Commons Attribution 4.0 International License
(CC BY 4.0): https://creativecommons.org/licenses/by/4.0/"""


def gpl3_text() -> str:
    """The GNU GPL v3 text, from the system's copy or gnu.org, checked against its known hash."""
    raw: bytes | None = None
    if GPL3_LOCAL.is_file():
        raw = GPL3_LOCAL.read_bytes()
    if raw is None or hashlib.sha256(raw).hexdigest() != GPL3_SHA256:
        with urllib.request.urlopen(GPL3_URL, timeout=60) as answer:
            raw = answer.read()
    if hashlib.sha256(raw).hexdigest() != GPL3_SHA256:
        sys.exit(f"The GPL v3 text from {GPL3_URL} is not the one expected (SHA-256 {GPL3_SHA256}).")
    return raw.decode("utf-8").strip()


def _data(name: str, version: str, license: str, texts: list[str], only: str | None = None) -> Component:
    c = Component(DATA_PART, name, version, license)
    c.texts = [t.strip() for t in texts if t.strip()]
    c.only = only
    return c


def data_components() -> list[Component]:
    found: list[Component] = []
    covered = set(OWN_DATA) | RELEASE_DATA

    wmn = DATA / "wmn-data.json"
    if wmn.is_file():
        covered.add(wmn.name)
        meta = json.loads(wmn.read_text(encoding="utf-8"))
        notice = "\n".join(meta.get("license") or [])
        authors = ", ".join(meta.get("authors") or [])
        text = (
            "WhatsMyName, https://github.com/WebBreacher/WhatsMyName\n"
            "Bundled unchanged as backend/engine/data/wmn-data.json; see ATTRIBUTION.md next to it.\n"
            f"Authors: {authors}\n\n{notice}"
        )
        found.append(_data("WhatsMyName site list", f"{len(meta.get('sites') or [])} sites", "CC-BY-SA-4.0", [text]))

    # Each <stem>.LICENSE.txt in the data folder documents the files named <stem>*: where they
    # come from, what Vantage changed, and the licence text.
    licences = {
        "technologies": ("Technology fingerprints (Wappalyzer)", "6.10.54", "MIT"),
        "crypto_tags": ("Crypto address lists", "", "MIT, public domain"),
        "subdomains": ("Subdomain wordlists (SecLists)", "", "MIT"),
    }
    for path in sorted(DATA.glob("*.LICENSE.txt")):
        stem = path.name[: -len(".LICENSE.txt")]
        covered.add(path.name)
        covered.update(f.name for f in DATA.iterdir() if f.name.startswith(stem))
        name, version, lic = licences.get(stem, (f"{stem} data", "", "see licence text"))
        found.append(_data(name, version, lic, [read(path)]))

    found.append(_data("DB-IP Lite, country and ASN", "", "CC-BY-4.0", [DBIP_NOTICE]))

    tor = [
        _data("Tor (Tor Expert Bundle)", "", "GPL-3.0 (Tor's own code: BSD-3-Clause)",
              [TOR_NOTE, TOR_LICENSE, gpl3_text()], only="Windows"),
        _data("Libevent (in tor)", "", "BSD-3-Clause", [LIBEVENT_LICENSE.replace("{BSD_3_BODY}", BSD_3_BODY)], only="Windows"),
        _data("OpenSSL (in tor)", "", "Apache-2.0", [], only="Windows"),
        _data("zlib (in tor)", "", "Zlib", [ZLIB_LICENSE], only="Windows"),
        _data("XZ Utils liblzma (in tor, if built with it)", "", "0BSD, public domain", [XZ_NOTICE], only="Windows"),
        _data("Zstandard (in tor, if built with it)", "", "BSD-3-Clause", [ZSTD_LICENSE], only="Windows"),
        _data("IPFire Location Database (in tor's geoip)", "", "CC-BY-SA-4.0", [TOR_LICENSE], only="Windows"),
    ]
    found += tor

    unknown = sorted(f.name for f in DATA.iterdir() if f.is_file() and f.name not in covered)
    if unknown:
        print("warning: no licence information for these files in backend/engine/data: " + ", ".join(unknown)
              + " (add a <name>.LICENSE.txt next to them, or list them in OWN_DATA if Vantage made them)")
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
        "The same list covers the Windows installer and the Linux packages; a component that",
        "ships with only one of them says which.",
        "",
        "The Windows installer also carries Microsoft's Edge WebView2 Runtime installer, which",
        "Microsoft permits applications to redistribute:",
        "https://developer.microsoft.com/microsoft-edge/webview2/",
        "",
        "The Linux packages use the system's WebKitGTK and GTK, which the package manager",
        "installs. The AppImage carries copies of them and of the libraries they need, each",
        "under its own licence, with each one's copyright file in usr/share/doc inside it.",
        "On Linux the lookup engine also carries the shared libraries its Python runtime is",
        "linked against, such as OpenSSL and libffi; in the Linux packages, their copyright",
        "files follow at the end of this file.",
        "",
        "This file is generated by scripts/notices.py.",
        "",
    ]
    for part in ("Interface (npm)", "Desktop shell (Rust)", "Lookup engine (Python)", DATA_PART):
        items = [c for c in parts if c.part == part]
        lines += ["=" * 78, f"{part}: {len(items)} components", "=" * 78, ""]
        for c in items:
            where = f" ({c.only} only)" if c.only else ""
            lines.append(f"  {c.label:<52} {c.license}{where}")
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
            where = f" ({c.only} only)" if c.only else ""
            lines.append(f"  {c.label:<52} {c.license}{where}")
        lines.append("")
        for spdx in sorted({c.license for c in missing}):
            text = standard_text(spdx, parts)
            if text:
                lines += ["-" * 78, f"Standard text: {spdx}", "-" * 78, "", text, ""]
    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    parts = npm_components() + cargo_components() + python_components() + data_components()
    OUT.write_text(render(parts), encoding="utf-8")
    counts = defaultdict(int)
    for c in parts:
        counts[c.part] += 1
    missing = sum(1 for c in parts if not c.texts)
    print(f"wrote {OUT.relative_to(ROOT)}: " + ", ".join(f"{k} {v}" for k, v in counts.items()) + f"; {missing} without a licence file")


if __name__ == "__main__":
    main()
