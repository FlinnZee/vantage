Vantage 2.0 is a rebuild. Same idea, one thing you know in and a map of what it connects to out, but almost every part is new.

### What changed

- **A new board.** Results burst out of whatever found them, leads you have not followed yet carry a small square you can click to expand, and zooming out turns cards into tiles so big cases stay readable.
- **Five views of one case.** Board, Profile (a dossier built from the results), Globe, Timeline and Table all read the same data.
- **22 sources, no keys.** Up from 11. Every result says how sure it is (confirmed, likely, unverified) and how it was found.
- **Follow leads automatically.** Depth 2 and 3 keep going from confirmed emails, domains, IPs and wallets.
- **Photos.** Drop a picture on the board to read its EXIF data; GPS positions land on the globe.
- **Reports.** Export a self-contained HTML report, CSV, Markdown, or print to PDF.
- **First-run intro and a guided tour**, plus a sample case to try everything without searching.

### Privacy and safety

- The lookup engine only listens on 127.0.0.1, on a random port, and rejects anything without the token it was started with.
- All lookups, and now profile pictures too, go through the proxy you set (Tor works). The app window itself never contacts third-party sites.
- The engine shuts down with the app instead of being left running, and it now ships unpacked, so it starts without extracting itself into your temp folder on every launch.

### Installing

Download `Vantage_2.0.0_x64-setup.exe` below and run it. It installs over 1.x and keeps nothing from it running. The installer carries everything it needs, including Microsoft's WebView2 runtime, so it also works on machines without an internet connection. Windows SmartScreen may warn that the publisher is unknown, because the installer is not code-signed: choose **More info**, then **Run anyway**.

The `.msi` is there for managed installs. If you are upgrading from 1.x with it, close Vantage first.

On Linux or macOS, build it from source: [INSTALL.md](https://github.com/FlinnZee/vantage/blob/main/INSTALL.md) has the steps.
