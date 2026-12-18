# Installing Vantage

| Your system | How to get Vantage | Time |
|---|---|---|
| **Windows 10 or 11** (64-bit) | [Download the installer](#windows) | 2 minutes |
| **Linux** (64-bit, x86) | [Download a package](#download-a-package): `.deb`, `.rpm` or AppImage | 2 minutes |
| **Linux**, other processors | [Build it from source](#build-it-from-source) | 15 to 30 minutes the first time |
| **macOS** | [Build it from source](#macos) (experimental) | 15 to 30 minutes the first time |

Vantage is free and open source (MIT). It has no account and no telemetry. It works without any
API keys: 53 of its 65 sources need none. The other 12 use a key from one of nine services and are
skipped until you add that key in **Settings > API keys**.

---

## Windows

### 1. Download

1. Open the [latest release](https://github.com/FlinnZee/vantage/releases/latest).
2. Under **Assets**, download **`Vantage_<version>_x64-setup.exe`**, for example `Vantage_2.1.0_x64-setup.exe`.

The `.msi` next to it is for IT departments that deploy software with Group Policy or Intune.
Everyone else should use the `.exe`.

**Optional: check the download.** The release notes list a SHA-256 checksum for each file. In
PowerShell, in your Downloads folder, run:

```powershell
Get-FileHash .\Vantage_2.1.0_x64-setup.exe -Algorithm SHA256
```

The hash must match the one in the release notes exactly. If it does not, delete the file and
[report it](SECURITY.md).

### 2. Run the installer

1. Open the file you downloaded.
2. Windows SmartScreen may show **"Windows protected your PC"**. The installer is not code-signed
   yet, so Windows does not recognise the publisher. Click **More info**, then **Run anyway**.
3. Follow the installer. It installs for your user only, so it does not ask for administrator
   rights.

The installer carries everything Vantage needs, including Microsoft's WebView2 runtime, Tor (for
**Route through Tor** in **Settings > Engine**) and the offline IP database, so it also works on a
machine without an internet connection.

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
   - `%APPDATA%\io.drv0id.vantage` (engine settings, Tor's working folder and updated data lists)
   - `%LOCALAPPDATA%\io.drv0id.vantage` (the app's own storage, which holds your cases)
4. API keys you saved stay in Windows Credential Manager after an uninstall. Remove them in
   **Settings > API keys** before you uninstall, or afterwards in **Control Panel > Credential
   Manager > Windows Credentials**, where each one is listed as `Vantage/<name>` (for example
   `Vantage/shodan`). If you also see `api-key@Vantage/<name>`, an older copy of a key you
   replaced, remove it too. In a terminal, `cmdkey /list | findstr Vantage` lists them and
   `cmdkey /delete:Vantage/shodan` removes one (or `cmdkey /delete:api-key@Vantage/shodan`).

### If something goes wrong

| What you see | What to do |
|---|---|
| "Windows protected your PC" | Click **More info**, then **Run anyway** (see step 2). |
| The status at the bottom left says the lookup engine is offline | Your antivirus may have blocked `vantage-backend.exe` in the Vantage install folder. Allow it, then click **Check now** in the search panel or restart Vantage. |
| Every lookup fails | Check **Settings > Engine**. While **Route through Tor** is connecting, lookups fail rather than go out directly; wait until it says it is connected, or turn it off. If you set a proxy by hand, make sure it is running. |
| **Route through Tor** never connects | Your network may block Tor. The message under the switch says what tor reported. Turn the switch off to look things up directly, or set a proxy that your network allows. |
| The window opens blank | Install the latest graphics driver. If that does not help, [open an issue](https://github.com/FlinnZee/vantage/issues) with your Windows version. |

---

## Linux

Each release has three Linux packages for 64-bit x86 machines. They are built on Ubuntu 22.04
and run on any distribution from about 2022 on (glibc 2.35 or newer, with WebKitGTK 4.1).

| Package | For |
|---|---|
| `Vantage_<version>_amd64.deb` | Ubuntu, Debian, Kali, Parrot, Linux Mint, Pop!_OS |
| `Vantage-<version>-1.x86_64.rpm` | Fedora, openSUSE Tumbleweed |
| `Vantage_<version>_amd64.AppImage` | any distribution, nothing to install |

On another processor (ARM, for example), [build it from source](#build-it-from-source).

### Download a package

1. Open the [latest release](https://github.com/FlinnZee/vantage/releases/latest).
2. Under **Assets**, download the package for your distribution, and `SHA256SUMS.txt`.

**Optional: check the download.** In the folder you downloaded to, run:

```bash
sha256sum --check --ignore-missing SHA256SUMS.txt
```

It must print `OK` next to the file you downloaded. If it says `FAILED`, delete the file and
[report it](SECURITY.md).

### Install it

**.deb** (the package manager installs WebKitGTK and anything else it needs)

```bash
sudo apt install ./Vantage_2.1.0_amd64.deb
```

**.rpm**

```bash
sudo dnf install ./Vantage-2.1.0-1.x86_64.rpm        # openSUSE: sudo zypper install ./Vantage-2.1.0-1.x86_64.rpm
```

Start **Vantage** from your applications menu, or run `vantage` in a terminal. The first launch
shows a short intro and offers a sample case.

**AppImage** (nothing to install, just run it)

```bash
chmod +x Vantage_2.1.0_amd64.AppImage
./Vantage_2.1.0_amd64.AppImage
```

If it stops with a message about FUSE, run it with
`./Vantage_2.1.0_amd64.AppImage --appimage-extract-and-run`, or see the AppImage project's
[FUSE guide](https://docs.appimage.org/user-guide/troubleshooting/fuse.html).

### Route lookups through Tor

The Linux packages do not carry Tor. Install your distribution's `tor` package and restart
Vantage, and **Settings > Engine** shows **Route through Tor**. Vantage then starts its own copy of
tor when you turn the switch on, with its own data folder, and stops it when you turn it off or
close the app.

```bash
sudo apt install tor        # Fedora: sudo dnf install tor
```

On Debian and Ubuntu this package also starts a system-wide tor service. Vantage does not need
it; `sudo systemctl disable --now tor` turns it off.

The AppImage uses the system's `tor` too. It carries libraries from the system it was built on
(Ubuntu 22.04), and Vantage takes them out of tor's library path so tor loads your distribution's
own. That has not been tried on every distribution yet: if **Route through Tor** fails in the
AppImage but works with the `.deb` or `.rpm`, use the package, and please
[open an issue](https://github.com/FlinnZee/vantage/issues) with your distribution and what the
switch reports.

### API keys

Saved API keys live in your desktop's keyring, through the Secret Service interface: GNOME
Keyring (GNOME, Cinnamon, MATE, Xfce) or KWallet (KDE). Vantage never writes a key to a file of
its own, so with neither keyring running it still works, but **Settings > API keys** says keys
cannot be saved and the 12 sources that need one are skipped. On a desktop without one, install
`gnome-keyring` (or KWallet) and log in again. If the keyring is locked, unlock it when your desktop
asks, or Vantage says so next to each key.

### Updating

When a new version is published, Vantage tells you about it (you can turn that off in
**Settings > Updates**). Download the new package and install it the same way: your cases and
settings are kept. For the AppImage, replace the old file with the new one.

### Uninstalling

```bash
sudo apt remove vantage        # or: sudo dnf remove vantage; for the AppImage, delete the file
rm -rf ~/.local/share/io.drv0id.vantage ~/.cache/io.drv0id.vantage
```

The second line removes your cases, settings and updated data lists. Skip it to keep them. API
keys you saved stay in your keyring: remove them in **Settings > API keys** first, or afterwards
in your keyring manager (Passwords and Keys, or KWalletManager), where each one is named after
`Vantage/<name>`, for example `Vantage/shodan`. With `secret-tool` (package `libsecret-tools`,
or `libsecret` on Fedora): `secret-tool clear service Vantage/shodan username api-key`.

### If something goes wrong

| What you see | What to do |
|---|---|
| The window is blank or flickers (common with NVIDIA drivers and on some Wayland setups) | Start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 vantage`. |
| The status at the bottom left says the lookup engine is offline | Start the engine by hand to see why: `/usr/lib/Vantage/engine/vantage-backend --dev` (it should say `Uvicorn running`; Ctrl+C stops it). For the AppImage, unpack it first with `./Vantage_2.1.0_amd64.AppImage --appimage-extract`, then run `squashfs-root/usr/lib/Vantage/engine/vantage-backend --dev`, and delete the `squashfs-root` folder afterwards. [Open an issue](https://github.com/FlinnZee/vantage/issues) with what it prints. |
| **Route through Tor** is missing from **Settings > Engine** | Install your distribution's `tor` package (see above) and restart Vantage. |
| **Settings > API keys** says keys cannot be saved | No Secret Service keyring is running. See [API keys](#api-keys) above. |
| The globe stays empty | WebGL is turned off in your graphics stack. Every other view still works. |

### Build it from source

These steps build the same packages from the source code. They were last followed on Ubuntu
24.04 (with Python 3.13 rather than the system's 3.12) to build the `.deb`, `.rpm` and AppImage;
the `.deb` and the AppImage were then installed and started, and the `.rpm` was installed and
removed but not started. Every release build repeats them on Ubuntu 22.04 with Python 3.12. If a
step fails on your distribution, [open an issue](https://github.com/FlinnZee/vantage/issues) with
the error and your distribution's name and version.

A build from source has no Tor and no offline IP database of its own: the release build downloads
those. Vantage then uses your distribution's `tor` if it is installed, and looks addresses up
online, as **Settings > Engine** shows under bundled data.

#### 1. Install the build tools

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

#### 2. Install Node.js 22

If `node --version` already prints `v22` or newer, skip this step. Otherwise install it with
[nvm](https://github.com/nvm-sh/nvm):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 22
```

#### 3. Install Rust

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
```

#### 4. Check Python

```bash
python3 --version
```

It should print 3.11 or newer. Every current release of Ubuntu, Debian, Kali, Parrot, Fedora and
Arch already ships a recent enough version.

#### 5. Get the source

```bash
git clone https://github.com/FlinnZee/vantage.git
cd vantage
```

To build a specific release instead of the latest code, check out its tag, for example
`git checkout v2.1.0`.

#### 6. Install the dependencies

```bash
npm ci
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt pyinstaller==6.22.3
```

#### 7. Build the lookup engine

```bash
backend/.venv/bin/python backend/build_sidecar.py
```

This freezes the Python engine into `backend/dist/vantage-backend/`, which the app ships with. It
takes about a minute.

#### 8. Build the app

Choose the package type for your distribution:

```bash
npm run tauri build -- --bundles deb        # Ubuntu, Debian, Kali, Parrot, Mint
npm run tauri build -- --bundles rpm        # Fedora, openSUSE
npm run tauri build -- --bundles appimage   # any distribution
```

To build more than one, list them in one command (`--bundles deb,appimage`); each separate
command compiles the app again. The first build compiles a lot of Rust and takes 5 to 15 minutes.
The AppImage build downloads its packaging tools from GitHub, so it needs an internet connection.
The result lands in `src-tauri/target/release/bundle/`.

#### 9. Install it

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

#### Updating a build from source

```bash
cd vantage
git pull
npm ci
backend/.venv/bin/pip install -r backend/requirements.txt
backend/.venv/bin/python backend/build_sidecar.py
npm run tauri build -- --bundles deb
```

Then install the new package the same way as before. Your cases and settings are kept.

#### If the build goes wrong

| What you see | What to do |
|---|---|
| `npm run tauri build` stops with `ResourcePathNotFound` | Step 7 did not finish. Run it again and check that `backend/dist/vantage-backend/` exists. |
| The build complains about `webkit2gtk-4.1` | The packages from step 1 are missing. Your distribution may name them slightly differently; search for `webkit2gtk` 4.1 development files. |
| The AppImage build stops while downloading `linuxdeploy` | It needs to reach github.com. Build the `.deb` or `.rpm` instead, or try again later. |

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

Data lives in `~/Library/Application Support/io.drv0id.vantage`, and API keys in your login
keychain. A build from source carries no Tor: for **Route through Tor**, install it with
`brew install tor` and restart Vantage. On macOS the window buttons are drawn in Vantage's own
style rather than the usual traffic lights. If anything else looks wrong,
[open an issue](https://github.com/FlinnZee/vantage/issues) and say which macOS version and which
chip (Apple silicon or Intel) you have.

### Uninstalling

1. In Vantage, if you want your investigations gone too, open **Settings > Data** and choose
   **Delete all cases**.
2. Quit Vantage and drag it from **Applications** to the Bin.
3. To remove every trace, also delete `~/Library/Application Support/io.drv0id.vantage` (engine
   settings, Tor's working folder and updated data lists), and `~/Library/Caches/io.drv0id.vantage`
   and `~/Library/WebKit/io.drv0id.vantage` where they exist.
4. API keys you saved stay in your login keychain. Remove them in **Settings > API keys** before
   you uninstall, or afterwards in **Keychain Access**: search for `Vantage/` and delete each
   entry, for example `Vantage/shodan`. In Terminal,
   `security delete-generic-password -s Vantage/shodan -a api-key` removes one.

---

## Use it responsibly

Vantage only reads what is already public. Use it on yourself, on targets you have permission to
investigate, or for research the law where you live allows. Respect each source's terms of use.
