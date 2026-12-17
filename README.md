<div align="center">

<img src=".github/assets/logo.png" width="128" height="128" alt="Vantage" />

# Vantage

**An OSINT link-analysis workbench for the desktop.**

Type an email, username, name, IP, domain, phone number or crypto address. Vantage runs every
enabled source in parallel and links what comes back into one live investigation.
No accounts, no telemetry, no API keys required.

<br/>

<a href="https://github.com/FlinnZee/vantage/releases/latest"><b>Download now</b></a>
&nbsp;&nbsp;&nbsp;&nbsp;
<a href="https://flinnzee.github.io/vantage/">Website</a>
&nbsp;&nbsp;&nbsp;&nbsp;
<a href="INSTALL.md">Install guide</a>
&nbsp;&nbsp;&nbsp;&nbsp;
<a href="#a-closer-look">Screenshots</a>

<br/>
<br/>

![Tauri](https://img.shields.io/badge/Tauri_2-24C8DB?style=flat&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React_19-20232A?style=flat&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
![three.js](https://img.shields.io/badge/three.js-000000?style=flat&logo=threedotjs&logoColor=white)
![Python](https://img.shields.io/badge/FastAPI-009688?style=flat&logo=fastapi&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-35d07f?style=flat)

</div>

<br/>

<div align="center">
<img src=".github/assets/screenshots/burst.gif" width="900" alt="A search for the sample username ada-quill: results burst out of the seed while sources answer, then the board zooms out to its tile view" />
<br/>
<sub>A search in the sample case. Everything shown is fictional.</sub>
</div>

<br/>

## What it does

Every piece of data is a typed **entity** (email, account, domain, IP, wallet, location ...) and every
source is a **transform** that takes one entity and returns the entities and findings linked to it.
Run a seed and the investigation fans out; pick any entity and run more transforms against it.

- **Streaming results.** Each source reports as soon as it answers; nothing waits on the slowest one.
- **Several ways to look at one case.** Board, profile, globe, timeline and table views all read the
  same data, so a pin on the globe and a row in the table are the same entity.
- **Confidence and severity.** Entities are marked confirmed, likely or unverified; findings such as
  open ports, CVEs, breaches and proxy flags carry a severity and sit on the entity that owns them.
- **Local first.** Photos dropped into the app are read in place for EXIF and GPS; nothing is
  uploaded. The only traffic that leaves your machine is the lookups themselves.
- **Keyboard driven.** A command palette and shortcuts cover the common actions.

## A closer look

All screenshots use the sample case that ships with the app. The people, addresses and places in it are made up.

<table>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/board-far.png" alt="Board, zoomed out" /><br/><b>Board, zoomed out.</b> Zoomed out, a case reads as a map of tiles: the searched username in mint, results with findings in orange and yellow.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/board-cards.png" alt="Board, up close" /><br/><b>Board, up close.</b> Up close, each result is a card with its type, confidence and sources. The Details panel shows where the selected person was found.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/search.png" alt="Search" /><br/><b>Search.</b> Type one thing you know and Vantage works out what it is before you press Enter. Here an email address lights up the Email tile.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/profile.png" alt="Profile" /><br/><b>Profile.</b> The results become a dossier: name, organisation, places, how sure each result is, and what to check next.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/globe.png" alt="Globe" /><br/><b>Globe.</b> Places sit on a dot-matrix globe. A photo's GPS position is selected next to the list of places.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/timeline.png" alt="Timeline" /><br/><b>Timeline.</b> Every dated trace on one line, from a domain registration in 2015 to a photo taken in 2024.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/table.png" alt="Table" /><br/><b>Table.</b> Every result with its confidence, findings and source, ready to filter or export as CSV.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/findings.png" alt="Findings" /><br/><b>Findings.</b> What needs a look, sorted by severity and linked to the result it belongs to.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/palette.png" alt="Command palette" /><br/><b>Command palette.</b> Ctrl K searches the case and the commands at once.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/settings.png" alt="Engine settings" /><br/><b>Engine settings.</b> The lookup engine runs on your machine, and every lookup can go through a proxy, Tor included.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src=".github/assets/screenshots/intro.png" alt="First launch" /><br/><b>First launch.</b> A short intro and an optional tour on first launch, plus a sample case to try everything.</td>
<td width="50%" valign="top"><img src=".github/assets/screenshots/report.png" alt="HTML report" /><br/><b>HTML report.</b> Export writes the whole case to one self-contained HTML report, with a plain summary and every finding.</td>
</tr>
</table>

## Sources

Vantage 2.0 ships with 22 sources. None of them needs an account or an API key, and the ones marked
offline never touch the network. **Settings > Sources** in the app shows the current list and lets
you switch any of them off.

| Source | Takes | What it returns |
|---|---|---|
| Username footprint | Username | Looks for a profile with exactly this username on 75 sites |
| GitHub profile | Username | Public GitHub profile: name, company, location, website, linked X account and join date |
| GitHub commits | Username | Email addresses in the author field of the user's recent public commits |
| Email recon | Email | Gravatar avatar, the domain's mail servers and a username guessed from the address |
| Gravatar profile | Email | Public Gravatar profile: display name, location, avatar and linked accounts |
| XposedOrNot breaches | Email | Known data breaches that included this address (breach names and what kind of data leaked, never the data) |
| Disposable email check (offline) | Email | Flags addresses on 168 known throwaway inbox services |
| Mail security | Email, Domain | SPF and DMARC records: how easily mail from this domain can be spoofed |
| DNS records | Domain | Addresses (A and AAAA), mail servers (MX) and name servers (NS) |
| Certificate transparency | Domain | Host names under the domain found in public TLS certificate logs (crt.sh) |
| HackerTarget host search | Domain | Subdomains and their addresses from HackerTarget's free DNS data |
| Website | Domain | Visits the site over HTTPS: title, server, redirects, security headers and TLS certificate |
| Wayback Machine | Domain | When the site was first and last archived by the Internet Archive, and on how many days |
| RDAP registry | Domain, IP address | Registry record: registrar, registrant (when public) and key dates; or who an IP range is allocated to |
| IP geolocation | IP address | Approximate location and network owner (ASN) of the address |
| Shodan InternetDB | IP address | Open ports, software, hostnames and version-based CVEs from Shodan's free scan data |
| Reverse DNS | IP address | Host names the address points back to (PTR records) |
| Tor exit list | IP address | Whether the address is a current Tor exit node (Tor Project list) |
| libphonenumber (offline) | Phone | Country, area, line type, original carrier and time zone from the number itself |
| Blockchain lookup | Crypto address | Balance, transaction count and first/latest activity of a Bitcoin or Ethereum address |
| Discord ID decoder (offline) | Discord ID | When the Discord account (or server, channel or message) with this ID was created, from the ID itself |
| Name permutations (offline) | Name | Usernames people commonly build from a full name (guesses to check, not results) |

## Install

Download the latest installer from [**Releases**](https://github.com/FlinnZee/vantage/releases/latest)
and run it. The lookup engine ships inside the app, so there is nothing else to install. It runs on
Windows 10 and 11 (64-bit).

The installer is not code-signed yet, so Windows SmartScreen may say it does not recognise the
publisher. Choose **More info**, then **Run anyway**.

On **Linux** and **macOS**, build it from source. [INSTALL.md](INSTALL.md) walks through every step
for Ubuntu, Debian, Kali, Parrot, Fedora, Arch and macOS, plus updating, uninstalling and fixes
for common problems.

Vantage checks GitHub Releases for newer versions and links you to the download. Installing a new
version over an old one upgrades it in place and keeps your settings and saved data.

## Architecture

```
┌──────────────────────────────────┐            ┌────────────────────────────────┐
│  Tauri shell (Rust)              │   spawns   │  Backend sidecar (Python)      │
│  free port + random token  ──────┼───────────▶│  FastAPI + uvicorn             │
│  ┌────────────────────────────┐  │            │  127.0.0.1:<random port>       │
│  │ React UI                   │  │  HTTP/SSE  │  checks X-Vantage-Token        │
│  │ board, profile, globe ...  │◀─┼────────────│  source registry, httpx        │
│  └────────────────────────────┘  │  + token   │  exits when the shell exits    │
└──────────────────────────────────┘            └────────────────────────────────┘
```

- **Shell** (`src-tauri/`). On every launch the shell asks the OS for a free localhost port,
  generates a random 256-bit token and starts the backend with both, its own process id and the
  app data folder. The UI gets the port and token through the `backend_info` command, and
  `restart_backend` replaces the process with a fresh port and token. On Windows the backend is
  placed in a kill-on-close job object, so it cannot outlive the app even after a crash.
- **Backend** (`backend/`). Binds to 127.0.0.1 only and rejects any request without the launch
  token. CORS is limited to the app's own origins; there is no wildcard. The backend also watches
  the shell's process id and exits when it disappears.
- **Frontend** (`src/`). Vite, React 19 and TypeScript, three.js through react-three-fiber,
  React Flow, Motion and Zustand. The webview runs under a strict content security policy that
  only allows the local backend. Profile pictures and the update check are fetched by the backend
  too, through the proxy set in Settings, so the window itself never talks to third-party sites.

## Build from source

Requires Node 22, Rust (stable) and Python 3.12. The examples use a POSIX shell; on Windows use
`backend\.venv\Scripts\` instead of `backend/.venv/bin/`.

```bash
npm install

python -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt -r backend/requirements-dev.txt
```

### Development

Run the backend on the fixed development port (8765) with the token `dev`, then
the UI in a browser:

```bash
npm run backend:dev              # Windows: npm run backend:dev:win
VITE_TOKEN=dev npm run dev       # http://localhost:5123
```

To develop inside the desktop shell against that same backend instead of a bundled one:

```bash
VANTAGE_BACKEND_PORT=8765 npm run tauri dev
```

`tauri dev` bundles the folder `backend/dist/vantage-backend/`, so it has to exist. Freeze the
engine once as below, or create the empty folder when you only use the backend you started by hand.

Backend tests: `backend/.venv/bin/python -m pytest backend/tests -q`.
Frontend type checks: `npm run check`.

### Installer

Freeze the backend into a folder, then build. The folder ships inside the app as its lookup
engine, unpacked, so it starts without extracting anything to the temp folder:

```bash
backend/.venv/bin/pip install pyinstaller==6.22.3
backend/.venv/bin/python backend/build_sidecar.py      # -> backend/dist/vantage-backend/
npm run tauri build                                     # -> src-tauri/target/release/bundle/
```

The Windows installers also carry Microsoft's WebView2 runtime installer, so Vantage installs on
machines without WebView2 and without an internet connection.

Every push builds the Windows installers in GitHub Actions, after the tests, a smoke test of the
frozen engine, and a real install, launch, close and uninstall of the installer on Windows. A build
of `main` that passes all of that publishes the release for the current version, with SHA-256
checksums, and installed copies are offered the update. A version is published only once, so the
next release needs a new version number in all four places the checks compare.

## License

MIT © **dr.v0id**

Vantage is built on open-source software; their licences are collected in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), which the installer also places next to the app.
After changing dependencies, regenerate it with `backend/.venv/bin/python scripts/notices.py`.

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) explains.

<div align="center">
<sub>Built by dr.v0id.</sub>
</div>
