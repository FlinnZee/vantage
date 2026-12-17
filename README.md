<div align="center">

<img src=".github/assets/logo.png" width="128" height="128" alt="Vantage" />

# Vantage

**An OSINT link-analysis workbench for the desktop.**

Drop an email, username, IP, domain, phone number or crypto address — Vantage queries every
configured source in parallel and draws the results as one live investigation graph.
Entities link to entities. Findings surface in red. No API keys, no accounts, no telemetry.

<br/>

![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat&logo=vite&logoColor=white)
![React](https://img.shields.io/badge/React_18-20232A?style=flat&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Tauri_2-24C8DB?style=flat&logo=tauri&logoColor=white)
![Python](https://img.shields.io/badge/FastAPI-009688?style=flat&logo=fastapi&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-35d07f?style=flat)

</div>

<br/>

<div align="center">
<img src=".github/assets/screenshot.png" width="860" alt="Vantage investigation graph" />
</div>

<br/>

## What it does

Vantage models an investigation the way Maltego does: every piece of data is a typed **entity**, and
every source is a **transform** — a function that takes one entity and returns the entities and
findings linked to it. Run a seed, and the graph fans out. Right-click any node to run transforms
against it and expand the map further.

- **One graph, every source.** Results stream in over SSE as each source answers — no spinner waits.
- **Real EXIF geoint.** Drop a photo onto the canvas; GPS is parsed in-browser (nothing uploaded) and
  pinned as a location entity.
- **Findings, ranked.** Open ports, CVEs, breaches and proxy flags surface as severity-tagged findings
  on the node that owns them.
- **Glass + neumorphic UI** on a near-black theme — fast, legible, built to be lived in.
- **Keyless.** Every source below is free and needs no key. Nothing about your queries leaves the box
  except the lookups themselves.

## Sources

| Source | Input | Returns |
|---|---|---|
| Username footprint | username | presence across ~69 sites (dev, social, gaming, creative) |
| GitHub profile | username | name, company, location, email, website |
| Email intelligence | email | Gravatar, MX provider, derived username |
| XposedOrNot | email | known data-breach appearances |
| IP intelligence | ip | geolocation, ISP/ASN, proxy / hosting / mobile flags |
| Shodan InternetDB | ip | open ports, CVEs, reverse hostnames |
| Reverse DNS | ip | PTR records |
| RDAP registry | ip / domain | registrar, registrant, registration dates |
| Domain / DNS | domain | A records, MX, subdomains (crt.sh) |
| Phone intelligence | phone | region, carrier, line type |
| Blockchain | crypto | BTC / ETH balance and transaction history |

## Install

Grab the latest installer from [**Releases**](../../releases) and run it. The backend ships inside the
app as a bundled sidecar — there is nothing else to install.

## Build from source

Requires Node 18+, Rust 1.77+, and Python 3.12.

```bash
# frontend deps
npm install

# backend deps
python -m venv backend/.venv
backend/.venv/Scripts/pip install -r backend/requirements.txt

# run in dev (frontend + backend, hot reload)
npm run dev                 # terminal 1 — Vite on :5123
backend/.venv/Scripts/python -m uvicorn app:app --app-dir backend --port 8000   # terminal 2
```

To produce the desktop installer, first freeze the backend into a sidecar, then build:

```bash
# freeze the backend (bundled into the app)
backend/.venv/Scripts/pip install pyinstaller
backend/.venv/Scripts/python -m PyInstaller --onefile --noconsole --name vantage-backend \
  --distpath backend/dist --workpath backend/build --specpath backend/build \
  --add-data "$(pwd)/backend/engine/data/sites.json;engine/data" \
  --collect-all phonenumbers --collect-all dns --collect-submodules uvicorn \
  backend/server.py

# copy it where Tauri expects it (filename must carry your Rust target triple)
mkdir -p src-tauri/binaries
cp backend/dist/vantage-backend.exe \
   "src-tauri/binaries/vantage-backend-$(rustc -Vv | sed -n 's/host: //p').exe"

# build the installer → src-tauri/target/release/bundle/
npm run tauri build
```

Tauri bundles the sidecar and launches it with the window, then terminates it on exit.

## Architecture

```
┌─────────────────────────────┐        ┌──────────────────────────────┐
│  Tauri shell (Rust)         │ spawns │  Backend sidecar (Python)    │
│  ┌───────────────────────┐  │───────▶│  FastAPI + uvicorn           │
│  │ React + Cytoscape UI  │  │  SSE   │  transform registry          │
│  │ Zustand graph store   │◀─┼────────│  httpx async fan-out         │
│  └───────────────────────┘  │ :8000  │  ip-api · crt.sh · Shodan …  │
└─────────────────────────────┘        └──────────────────────────────┘
```

- **Frontend** — Vite, React 18, TypeScript, Cytoscape.js for the graph, Zustand for state, Tailwind
  plus hand-rolled glass/neumorphic tokens.
- **Backend** — FastAPI streaming Server-Sent Events, `httpx` concurrency, `dnspython`, `phonenumbers`.
  Each source is a small registered transform; adding one is a single function.
- **Shell** — Tauri 2 wraps the web UI and manages the backend process lifecycle.

## Roadmap

- Saved cases and export to report
- Reverse-image and Wayback sources
- Timeline view alongside the graph

## License

MIT © **dr.v0id**

<div align="center">
<sub>Built by dr.v0id.</sub>
</div>
