// Where the page sends people. Download now always opens the latest release page.

export const RELEASES_LATEST = "https://github.com/FlinnZee/vantage/releases/latest";
export const REPO = "https://github.com/FlinnZee/vantage";
/** The step-by-step install guide: Windows, then building and installing on Linux and macOS. */
export const INSTALL_GUIDE = `${REPO}/blob/main/INSTALL.md`;
export const INSTALL_LINUX = `${INSTALL_GUIDE}#linux`;
export const INSTALL_MACOS = `${INSTALL_GUIDE}#macos`;
/** The developer's build, for Windows users who would rather not run an unsigned installer. */
export const BUILD_FROM_SOURCE = `${REPO}#build-from-source`;
