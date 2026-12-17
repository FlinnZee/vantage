# Installing Vantage

| Your system | How to get Vantage | Time |
|---|---|---|
| **Windows 10 or 11** (64-bit) | [Download the installer](#windows) | 2 minutes |
| **Linux** | [Build it from source](#linux) | 15 to 30 minutes the first time |
| **macOS** | [Build it from source](#macos) (experimental) | 15 to 30 minutes the first time |

Vantage is free and open source (MIT). It has no account, no telemetry and needs no API keys.

---

## Windows

### 1. Download

1. Open the [latest release](https://github.com/FlinnZee/vantage/releases/latest).
2. Under **Assets**, download **`Vantage_<version>_x64-setup.exe`**, for example `Vantage_2.0.0_x64-setup.exe`.

The `.msi` next to it is for IT departments that deploy software with Group Policy or Intune.
Everyone else should use the `.exe`.

**Optional: check the download.** The release notes list a SHA-256 checksum for each file. In
PowerShell, in your Downloads folder, run:

```powershell
Get-FileHash .\Vantage_2.0.0_x64-setup.exe -Algorithm SHA256
```

The hash must match the one in the release notes exactly. If it does not, delete the file and
[report it](SECURITY.md).

### 2. Run the installer

1. Open the file you downloaded.
2. Windows SmartScreen may show **"Windows protected your PC"**. The installer is not code-signed
   yet, so Windows does not recognise the publisher. Click **More info**, then **Run anyway**.
3. Follow the installer. It installs for your user only, so it does not ask for administrator
   rights.

The installer carries everything Vantage needs, including Microsoft's WebView2 runtime, so it also
works on a machine without an internet connection.

### 3. Start Vantage

Open **Vantage** from the Start menu. The first launch shows a short intro and offers a sample
case, so you can try every view before you search for anything real.

### Updating

When a new version is published, Vantage tells you about it (you can turn that off in
**Settings > Updates**). Download the new installer and run it over the old version: your cases
and settings are kept. This also works for upgrading from 1.x.

### Uninstalling

1. In Vantage, if you want your investigations gone too, open **Settings > Data** and choose
   **Delete all cases**.
2. Open Windows **Settings > Apps > Installed apps**, find **Vantage** and choose **Uninstall**.
3. To remove every trace, also delete these two folders (paste each one into the Explorer address
   bar):
   - `%APPDATA%\io.drv0id.vantage` (engine settings)
   - `%LOCALAPPDATA%\io.drv0id.vantage` (the app's own storage, which holds your cases)

### If something goes wrong

| What you see | What to do |
|---|---|
| "Windows protected your PC" | Click **More info**, then **Run anyway** (see step 2). |
| The status at the bottom left says the lookup engine is offline | Your antivirus may have blocked `vantage-backend.exe` in the Vantage install folder. Allow it, then click **Check now** in the search panel or restart Vantage. |
| Every lookup fails | Check **Settings > Engine**. If you set a proxy, make sure it is running (for Tor: `socks5h://127.0.0.1:9050`, or port `9150` for Tor Browser). |
| The window opens blank | Install the latest graphics driver. If that does not help, [open an issue](https://github.com/FlinnZee/vantage/issues) with your Windows version. |

---

## Linux

There is no prebuilt Linux package yet, but Vantage builds and runs on Linux. These steps build
a `.deb` (Ubuntu, Debian, Kali, Parrot, Mint), an `.rpm` (Fedora, openSUSE) or an AppImage (any
distribution) from the source. If a step fails on your distribution,
[open an issue](https://github.com/FlinnZee/vantage/issues) with the error and your distribution's
name and version.

### 1. Install the build tools

Pick the block for your distribution.

**Ubuntu, Debian, Kali, Parrot, Linux Mint**

```bash
sudo apt update
sudo apt install -y build-essential curl wget file git \
  libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  python3 python3-venv python3-dev
```

**Fedora**

```bash
sudo dnf install -y webkit2gtk4.1-devel openssl-devel curl wget file git \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel python3 python3-devel
sudo dnf group install -y "c-development"
```

**Arch, Manjaro**

```bash
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file git openssl \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool python
```

### 2. Install Node.js 22

If `node --version` already prints `v22` or newer, skip this step. Otherwise install it with
[nvm](https://github.com/nvm-sh/nvm):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 22
```

### 3. Install Rust

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
```

### 4. Check Python

```bash
python3 --version
```

It should print 3.11 or newer. Every current release of Ubuntu, Debian, Kali, Parrot, Fedora and
Arch already ships a recent enough version.

### 5. Get the source

```bash
git clone https://github.com/FlinnZee/vantage.git
cd vantage
```

To build a specific release instead of the latest code, check out its tag, for example
`git checkout v2.0.0`.

### 6. Install the dependencies

```bash
npm ci
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt pyinstaller==6.22.3
```

### 7. Build the lookup engine

```bash
backend/.venv/bin/python backend/build_sidecar.py
```

This freezes the Python engine into `backend/dist/vantage-backend/`, which the app ships with.

### 8. Build the app

Choose the package type for your distribution:

```bash
npm run tauri build -- --bundles deb        # Ubuntu, Debian, Kali, Parrot, Mint
npm run tauri build -- --bundles rpm        # Fedora, openSUSE
npm run tauri build -- --bundles appimage   # any distribution
```

The first build compiles a lot of Rust and takes a while. The result lands in
`src-tauri/target/release/bundle/`.

### 9. Install it

**.deb**

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/Vantage_*_amd64.deb
```

**.rpm**

```bash
sudo dnf install ./src-tauri/target/release/bundle/rpm/Vantage-*.x86_64.rpm
```

**AppImage** (nothing to install, just run it)

```bash
chmod +x src-tauri/target/release/bundle/appimage/Vantage_*_amd64.AppImage
./src-tauri/target/release/bundle/appimage/Vantage_*_amd64.AppImage
```

Start **Vantage** from your applications menu, or run `vantage` in a terminal.

### Updating

```bash
cd vantage
git pull
npm ci
backend/.venv/bin/pip install -r backend/requirements.txt
backend/.venv/bin/python backend/build_sidecar.py
npm run tauri build -- --bundles deb
```

Then install the new package the same way as before. Your cases and settings are kept.

### Uninstalling

```bash
sudo apt remove vantage        # or: sudo dnf remove vantage
rm -rf ~/.local/share/io.drv0id.vantage ~/.cache/io.drv0id.vantage
```

The second line removes your cases and settings. Skip it to keep them.

### If something goes wrong

| What you see | What to do |
|---|---|
| The window is blank or flickers (common with NVIDIA drivers and on some Wayland setups) | Start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 vantage`. |
| `npm run tauri build` stops with `ResourcePathNotFound` | Step 7 did not finish. Run it again and check that `backend/dist/vantage-backend/` exists. |
| The build complains about `webkit2gtk-4.1` | The packages from step 1 are missing. Your distribution may name them slightly differently; search for `webkit2gtk` 4.1 development files. |
| The globe stays empty | WebGL is turned off in your graphics stack. Every other view still works. |

---

## macOS

macOS builds are experimental: Vantage is built and tested on Windows first, and there is no
signed Mac download. Building it yourself works and avoids Gatekeeper warnings, because apps you
build on your own Mac are not quarantined.

### 1. Install the build tools

```bash
xcode-select --install
```

Then install [Homebrew](https://brew.sh) if you do not have it, and use it for Node.js and Python:

```bash
brew install node@22 python@3.12 git
```

### 2. Install Rust

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
```

### 3. Get the source and its dependencies

```bash
git clone https://github.com/FlinnZee/vantage.git
cd vantage
npm ci
python3.12 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt pyinstaller==6.22.3
```

### 4. Build the engine and the app

```bash
backend/.venv/bin/python backend/build_sidecar.py
npm run tauri build -- --bundles app
```

### 5. Install it

Open `src-tauri/target/release/bundle/macos/` in Finder and drag **Vantage** into
**Applications**.

Data lives in `~/Library/Application Support/io.drv0id.vantage`. On macOS the window buttons are
drawn in Vantage's own style rather than the usual traffic lights. If anything else looks wrong,
[open an issue](https://github.com/FlinnZee/vantage/issues) and say which macOS version and which
chip (Apple silicon or Intel) you have.

---

## Use it responsibly

Vantage only reads what is already public. Use it on yourself, on targets you have permission to
investigate, or for research the law where you live allows. Respect each source's terms of use.
