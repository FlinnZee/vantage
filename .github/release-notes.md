Vantage 2.1.1 replaces the demo case. Nothing else changes from 2.1.0, so the notes for 2.1 follow below.

- The demo case now follows the handle `drv0id`: the same 18 results, 5 findings and 8 sources, with every name, address and place made up.
- Cases you saved are left as they are.

---

Vantage 2.1 nearly triples the sources, adds optional API keys for nine services, builds Tor in, places IP addresses from an offline database, and comes as Linux packages too. Cases from 2.0 open as they are.

### More sources

65 sources, up from 22. 53 of them need no account and no key.

- **Usernames.** About 490 more sites from the WhatsMyName list, GitHub repositories and keys, GitLab keys, Keybase, Codeberg and Gitea, Twitch, TikTok and Telegram.
- **Email addresses and names.** Libravatar, likely company addresses built from a name and a domain, paste site searches you open yourself, DKIM keys in the mail security check, and fuller breach details from XposedOrNot (when it happened, how many records, how passwords were stored).
- **Domains.** Cert Spotter, certificate lookups by serial number, TXT, SOA, CAA and DNSSEC records, robots.txt and sitemaps, the site's favicon hash and technology fingerprint, and a subdomain brute force with a short and a long list. The brute force reaches the target's own servers, so it starts switched off.
- **IP addresses and AS numbers.** RIPEstat, GreyNoise, five spam and abuse blocklists, and the other domains on the same address. You can now search for an AS number directly.
- **Crypto.** Bitcoin transactions with the wallets on the other side, Litecoin, Dogecoin, TRON, Solana and ENS names, and an offline check against the US Treasury sanctions list, a known mixer and reported scam addresses. Search recognises the new chains by their checksums, so a typo is caught before anything is sent.
- **File hashes.** MD5, SHA-1 and SHA-256 can be searched too; with a VirusTotal key they are looked up there.

### Optional API keys

Add a key in **Settings > API keys** for Have I Been Pwned, Shodan, Censys, AbuseIPDB, SecurityTrails, VirusTotal, Hunter, numverify or WhoisXML API, and 12 more sources join every search. Without keys, nothing changes.

- Keys are kept in Windows Credential Manager, the macOS keychain, or GNOME Keyring or KWallet on Linux, never in a file of Vantage's own, and they are masked out of everything a source returns.
- Services with a small free allowance spend only a few lookups per search and say when they hold back.
- WhoisXML's WHOIS history spends paid credits and Hunter's email check asks the address's own mail server, so both start switched off.

### Privacy

- **Route through Tor** in **Settings > Engine** sends every lookup through Tor. The Windows installer carries Tor; on Linux and macOS, install your system's `tor` and the switch appears. While Tor connects, lookups fail rather than go out directly, and a chip in the title bar shows whether Tor is connecting, connected or failed.
- **IP geolocation answers offline first**, from DB-IP's free database inside the app, so the address is not sent to a geolocation service. Those answers are country-level rather than city-level. Addresses the database does not know are still looked up online.
- **Update the bundled lists** (the IP database and the WhatsMyName sites) from **Settings > Engine** when you choose, through your proxy or Tor.

### On the board

- Draw a link between two cards yourself and label it (press L on a card, or use the selection bar).
- Tag cards and mark targets. The table, the report and the exports carry both.
- Find cards with Ctrl F, and hide the ones you do not need for now.
- Export the board as a PNG, an SVG or JSON.

### Photos and documents

- More EXIF and XMP details, and a clean copy of a photo with its metadata removed.
- Copies of the same picture are recognised, even resized, by a perceptual hash.
- Drop a PDF, Word, Excel, PowerPoint or OpenDocument file: its author, company and dates become results.
- Reverse image search links for Google Lens, Yandex, Bing and TinEye. Nothing is uploaded; for a photo on your disk you drop it on their page yourself.

### Linux

Each release now has a `.deb` (Ubuntu, Debian, Kali, Parrot, Mint), an `.rpm` (Fedora, openSUSE Tumbleweed) and an AppImage for 64-bit x86. They are built on Ubuntu 22.04 and need glibc 2.35 or newer. They carry the offline IP database but not Tor: install your distribution's `tor` to use **Route through Tor**. Saved API keys need GNOME Keyring or KWallet.

### Not checked yet

- Most of the new sources were written against each service's published answer format and tested with recorded answers. They have not all been run against the live services yet. If one reports an error on every lookup, please [open an issue](https://github.com/FlinnZee/vantage/issues).
- Saving API keys was tried with GNOME Keyring on Linux. Windows Credential Manager and the macOS keychain have not been tried with a release build yet.
- **Route through Tor** in the AppImage uses your distribution's `tor` and has not been tried on every distribution. If it fails there but works with the `.deb` or `.rpm`, use the package.
- macOS is still build-from-source and experimental.

### Installing

**Windows:** download `Vantage_2.1.1_x64-setup.exe` below and run it. It installs over 2.0 and 2.1.0 and keeps your cases and settings. Windows SmartScreen may warn that the publisher is unknown, because the installer is not code-signed: choose **More info**, then **Run anyway**. The `.msi` is there for managed installs.

**Linux:** download the package for your distribution and install it with your package manager, or make the AppImage executable and run it.

**macOS:** build it from source.

[INSTALL.md](https://github.com/FlinnZee/vantage/blob/main/INSTALL.md) has every step, including how to check a download against the checksums below.
