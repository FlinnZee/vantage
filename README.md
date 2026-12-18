<div align="center">

<img src=".github/assets/logo.png" width="128" height="128" alt="Vantage" />

# Vantage

**An OSINT link-analysis workbench for the desktop.**

Type an email, username, name, domain, IP address, AS number, phone number, crypto address or
file hash. Vantage runs every enabled source in parallel and links what comes back into one live
investigation. No accounts and no telemetry. It works without any API keys; nine optional keys
add more sources.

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
- **Local first.** Photos and documents dropped into the app are read in place for EXIF, GPS and
  author details; nothing is uploaded. The only traffic that leaves your machine is the lookups
  themselves.
- **Tor built in.** **Route through Tor** sends every lookup through Tor. The Windows installer
  carries Tor; on Linux and macOS Vantage starts the system's `tor`. While Tor connects, lookups
  fail rather than go out directly.
- **An offline IP database.** IP geolocation answers from DB-IP's free database inside the app
  first (country and network owner), so the address is not sent to a geolocation service.
- **Optional API keys.** Nine services (Have I Been Pwned, Shodan, Censys, AbuseIPDB,
  SecurityTrails, VirusTotal, Hunter, numverify and WhoisXML API) add twelve more sources. Keys
  are kept in the system's credential store, never in Vantage's own files.
- **Work the board.** Draw and label links by hand, tag cards and mark targets, find and hide
  cards, and export the board as PNG, SVG or JSON.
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

Vantage 2.1 ships with 65 sources. 53 of them need no account and no API key; the 6 marked
offline never touch the network. The other 12 use an API key from one of nine services, which you
add in **Settings > API keys**; without it they are skipped. Sources marked "starts off" stay
switched off until you turn them on: the subdomain brute force and Hunter's email check reach the
target's own servers, and the WHOIS history spends paid credits. **Settings > Sources** in the app
shows the current list and lets you switch any of them on or off.

| Source | Takes | What it returns |
|---|---|---|
| Username footprint | Username | Looks for a profile with exactly this username on 75 sites |
| WhatsMyName | Username | Looks for a profile with exactly this username on 492 more sites from the WhatsMyName list |
| GitHub profile | Username | Public GitHub profile: name, company, location, website, linked X account and join date |
| GitHub commits | Username | Email addresses in the author field of the user's recent public commits |
| GitHub repositories | Username | Public repositories the user owns and the organisations they show on their GitHub profile |
| Paste site search (offline) | Username, Email | Links that search paste sites for this username or address; Vantage does not open them or read any paste |
| GitHub keys | Username | SSH and PGP public keys the user has added to GitHub, with the email addresses in the PGP keys |
| GitLab keys | Username | SSH and PGP public keys the user has added to GitLab, with the email addresses in the PGP keys |
| Keybase | Username | Keybase profile: name, PGP key, and the accounts and domains the user has proven they own |
| Codeberg and Gitea | Username | Public profiles on Codeberg and gitea.com: name, location, website, repositories, organisations and keys |
| Twitch channel | Username | Public Twitch channel: display name, bio and picture |
| TikTok profile | Username | Public TikTok profile: display name, bio, follower and video counts, and join date when TikTok shows them |
| Telegram profile | Username | Public Telegram username: name, bio and picture, whether it is a person, bot, group or channel, and a channel's newest posts |
| Email recon | Email | Gravatar avatar, the domain's mail servers and a username guessed from the address |
| Gravatar profile | Email | Public Gravatar profile: display name, location, avatar and linked accounts |
| XposedOrNot breaches | Email | Known data breaches that included this address: when each happened and what kind of data leaked, never the data |
| Disposable email check (offline) | Email | Flags addresses on 168 known throwaway inbox services |
| Mail security | Email, Domain | SPF, DMARC and DKIM records: how easily mail from this domain can be spoofed |
| Libravatar | Email | Whether the address has a picture on Libravatar, the open alternative to Gravatar |
| Email patterns | Full name, Person | Addresses a company most often gives a person, built from a name and a domain that receives mail (guesses to check) |
| Name permutations (offline) | Full name, Person | Usernames people commonly build from a full name (guesses to check, not results) |
| DNS records | Domain | Addresses (A and AAAA), mail servers (MX) and name servers (NS) |
| Certificate transparency | Domain | Host names under the domain found in public TLS certificate logs (crt.sh) |
| HackerTarget host search | Domain | Subdomains and their addresses from HackerTarget's free DNS data |
| Website | Domain | Visits the site over HTTPS: title, server, redirects, security headers and TLS certificate |
| Wayback Machine | Domain | When the site was first and last archived by the Internet Archive, and on how many days |
| RDAP registry | Domain, IP address | Registry record: registrar, registrant (when public) and key dates; or who an IP range is allocated to |
| ENS names | Domain, Crypto address | The Ethereum address a .eth name points to, or an address's own ENS name, with the profile its owner published |
| Cert Spotter | Domain | Current certificates for the domain and its subdomains from Cert Spotter's certificate transparency search |
| robots.txt and sitemaps | Domain | Paths the site asks search engines to skip (robots.txt) and the hosts its sitemaps link to |
| DNS details | Domain | Text records and the services the domain verified itself with, zone contact (SOA), allowed certificate authorities (CAA) and DNSSEC |
| Favicon hash | Domain | Hash of the site's icon, with a Shodan search for other servers that show the same one |
| Subdomain brute force (starts off) | Domain | Tries the 250 most common subdomain names in DNS, at most 20 lookups a second |
| Subdomain brute force, long list (starts off) | Domain | Tries about 5,000 common subdomain names in DNS, at most 20 lookups a second; stops at the time limit and keeps what it found |
| Technology fingerprint | Domain | Software the website runs on (server, CMS, frameworks, analytics) and its tracking IDs, from its headers and HTML |
| Certificate names | Certificate | The sites a certificate covers (its SAN names), its issuer and validity, looked up by serial number in crt.sh |
| IP geolocation | IP address | Approximate location and network owner (ASN) of the address, from the offline IP database first |
| Shodan InternetDB | IP address | Open ports, software, hostnames and version-based CVEs from Shodan's free scan data |
| Reverse DNS | IP address | Host names the address points back to (PTR records) |
| Tor exit list | IP address | Whether the address is a current Tor exit node (Tor Project list) |
| RIPEstat | IP address, AS number | Which network (AS number) announces the address; for an AS number its holder, prefixes and BGP neighbours |
| Spam and abuse blocklists | IP address | Whether the address is on Spamhaus ZEN, SpamCop, PSBL, Mailspike or DroneBL (DNS blocklists) |
| GreyNoise | IP address | Whether the address scans the internet or belongs to a known business service (GreyNoise community data) |
| Reverse IP | IP address | Other domains hosted on the same address, from HackerTarget's free DNS data |
| libphonenumber (offline) | Phone | Country, area, line type, original carrier and time zone from the number itself |
| Bitcoin transactions | Crypto address | Recent Bitcoin transactions in and out of the address, with the wallets on the other side (Blockstream) |
| Blockchain lookup | Crypto address | Balance, transaction count and first/latest activity of a Bitcoin or Ethereum address |
| Dogecoin lookup | Crypto address | Balance, activity and recent transactions of a Dogecoin address, with the wallets on the other side (Blockcypher) |
| Litecoin lookup | Crypto address | Balance, activity and recent transactions of a Litecoin address, with the wallets on the other side |
| Solana lookup | Crypto address | Balance and recent transactions of a Solana address, with the wallets on the other side (Solana RPC) |
| Scam and sanctions lists (offline) | Crypto address | Whether the address is on the US Treasury sanctions list, a known mixer or a reported scam, from lists bundled with Vantage |
| TRON lookup | Crypto address | Balance, activity and recent TRX, USDT and USDC transfers of a TRON address, with the wallets on the other side (TronGrid) |
| Discord ID decoder (offline) | Discord ID | When the Discord account (or server, channel or message) with this ID was created, from the ID itself |

With an API key:

| Source | Key | Takes | What it returns |
|---|---|---|---|
| Have I Been Pwned | Have I Been Pwned | Email | Every known breach and paste the address appears in: when, how large and what kind of data leaked, never the data |
| Shodan host | Shodan | IP address | Every open port with its banner, software, certificate and known vulnerabilities, from Shodan's full host record |
| Censys host | Censys | IP address | Services, software, certificates and known vulnerabilities on the address, from Censys's scans |
| AbuseIPDB | AbuseIPDB | IP address | Abuse reports filed against the address in the last 90 days, with how sure AbuseIPDB is that it is abusive |
| SecurityTrails subdomains | SecurityTrails | Domain | Subdomains of the domain that SecurityTrails has seen in DNS and that still resolve |
| SecurityTrails DNS history | SecurityTrails | Domain | Every address the domain has pointed to, with when SecurityTrails first and last saw it |
| VirusTotal | VirusTotal | Domain, Link, IP address, Hash | Antivirus and reputation verdicts for a domain, IP address, link or file hash, with what VirusTotal knows about it |
| Hunter domain search | Hunter | Domain | Email addresses published on the web for the domain, with names and job titles where Hunter knows them |
| Hunter email check (starts off) | Hunter | Email | Whether the address can receive mail (Hunter asks the domain's mail server) and the pages it was found on |
| numverify | numverify | Phone | Whether the number is valid, with its carrier, line type and area |
| WhoisXML WHOIS | WhoisXML API | Domain | Current WHOIS record: registrar, key dates and the registrant's contact details when they are public |
| WhoisXML WHOIS history (paid credits, starts off) | WhoisXML API | Domain | Past WHOIS records: earlier registrants, registrars and contact details, with when each was on record |

The keys stay in Windows Credential Manager, the macOS keychain or a Secret Service keyring
(GNOME Keyring or KWallet) on Linux, and are masked out of everything a source returns. Several of
these services have small free allowances, so those sources spend only a few lookups per search
and say so when they hold back.

## Install

**Windows 10 and 11 (64-bit).** Download the installer from
[**Releases**](https://github.com/FlinnZee/vantage/releases/latest) and run it. The lookup engine,
Tor and the offline IP database ship inside the app, so there is nothing else to install. The
installer is not code-signed yet, so Windows SmartScreen may say it does not recognise the
publisher. Choose **More info**, then **Run anyway**.

**Linux (64-bit x86).** The same release has a `.deb` (Ubuntu, Debian, Kali, Parrot, Mint), an
`.rpm` (Fedora, openSUSE Tumbleweed) and an AppImage that runs on any distribution, each with the
offline IP database. To route lookups through Tor, also install your distribution's `tor`
package. Saved API keys need a Secret Service keyring (GNOME Keyring or KWallet).

**macOS.** Build it from source (experimental).

[INSTALL.md](INSTALL.md) walks through every step, including checking a download against its
checksum, building from source on Linux and macOS, updating, uninstalling, and fixes for common
problems.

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
  the shell's process id and exits when it disappears. It reads API keys from the system's
  credential store only while a source that needs one runs. **Route through Tor** starts a tor of
  its own (with its own data folder and a free local port) and points the engine's proxy at it;
  that tor stops with the engine.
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
Frontend unit tests: `npm test`. Frontend type checks: `npm run check`.

The backend tests never touch the network. A separate check asks every keyless source once about a
public, non-personal target (example.com, 1.1.1.1, the organisation account `github` and so on) and
prints how each one answered; it fails only when a source cannot read what its service sent:

```bash
backend/.venv/bin/python -m pytest backend/tests/live -m live -s
```

### Installers and packages

Freeze the backend into a folder, then build. The folder ships inside the app as its lookup
engine, unpacked, so it starts without extracting anything to the temp folder:

```bash
backend/.venv/bin/pip install pyinstaller==6.22.3
backend/.venv/bin/python backend/build_sidecar.py      # -> backend/dist/vantage-backend/
npm run tauri build                                     # Windows -> src-tauri/target/release/bundle/
npm run tauri build -- --bundles deb,rpm,appimage       # Linux, the same folder
```

The Windows installers also carry Microsoft's WebView2 runtime installer, so Vantage installs on
machines without WebView2 and without an internet connection.

The release build adds two things a local build does not have. Before freezing the engine it
downloads DB-IP's free country and ASN databases (CC BY 4.0) into `backend/engine/data/`, and for
Windows it puts the Tor Expert Bundle's `tor.exe`, checked against the Tor Browser Developers'
signing key, into the engine's `tor` folder. Without them the engine looks addresses up online and
offers **Route through Tor** only when it finds a `tor` installed on the system.

Every push builds the Windows installers and the Linux packages (on Ubuntu 22.04) in GitHub
Actions, after the tests and a smoke test of each frozen engine. On Windows the installer is then
installed, launched, closed and uninstalled for real; on Linux the `.deb` is installed, launched,
closed and removed, the `.rpm` installed, upgraded and removed, and the AppImage launched and
closed. Pushes to other branches also run the live source check, which never blocks a build or a
release. A build of `main` that passes all of that
publishes the release for the current version with every package and their SHA-256 checksums, and
installed copies are offered the update. A version is published only once, so the next release
needs a new version number in all four places the checks compare.

## License

MIT © **dr.v0id**

Vantage is built on open-source software; their licences are collected in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), which the installer also places next to the app.
After changing dependencies, regenerate it with `backend/.venv/bin/python scripts/notices.py`.

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) explains.

<div align="center">
<sub>Built by dr.v0id.</sub>
</div>
