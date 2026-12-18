//! Lifecycle of the Python backend (the lookup engine).
//!
//! The engine ships unpacked in the app's `engine` resource folder (see
//! backend/build_sidecar.py), so starting it needs no extraction to the temp
//! folder and nothing is left behind when it stops.
//!
//! Every launch gets a fresh localhost port and a random token. The backend only
//! answers requests that carry the token, so other local software (or a web page
//! poking at 127.0.0.1) cannot drive it. The frontend learns both through the
//! `backend_info` command.

use std::fmt::Write as _;
use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::async_runtime::Receiver;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// The engine's executable inside the `engine` resource folder.
#[cfg(windows)]
const ENGINE_EXE: &str = "vantage-backend.exe";
#[cfg(not(windows))]
const ENGINE_EXE: &str = "vantage-backend";

/// The Windows installer carries Tor (from the Tor Expert Bundle) in the
/// engine's `tor` folder. The engine reads the path of the tor to use from
/// this variable (see backend/engine/tor.py).
const TOR_ENV: &str = "VANTAGE_TOR";
#[cfg(windows)]
const TOR_EXE: &str = "tor.exe";
#[cfg(not(windows))]
const TOR_EXE: &str = "tor";

/// Where Homebrew installs tor. An app started from the Finder does not get
/// the shell's PATH, so the engine's own PATH lookup would miss it. Elsewhere
/// the engine's PATH lookup finds the distribution's tor by itself.
#[cfg(target_os = "macos")]
const SYSTEM_TORS: &[&str] = &["/opt/homebrew/bin/tor", "/usr/local/bin/tor"];
#[cfg(not(target_os = "macos"))]
const SYSTEM_TORS: &[&str] = &[];

/// Where the engine reads its token from (see backend/server.py).
const TOKEN_ENV: &str = "VANTAGE_TOKEN";

/// Written to the backend's stdin to ask it to quit (see `_drain_stdin` in
/// backend/server.py).
const STOP_LINE: &[u8] = b"exit\n";

/// How long a backend that was asked to quit gets before it is killed.
const GRACEFUL_STOP: Duration = Duration::from_millis(2500);

/// Emitted to the frontend when the backend stops on its own (crash, killed
/// from outside). Not emitted for restarts or shutdown we asked for.
pub const EXITED_EVENT: &str = "backend-exited";

#[derive(Debug, Clone, Serialize)]
pub struct BackendInfo {
    pub port: u16,
    pub token: String,
}

impl BackendInfo {
    fn fresh() -> io::Result<Self> {
        Ok(Self {
            port: free_port()?,
            token: random_token()?,
        })
    }

    /// Placeholder handed out when not even a port could be reserved. Requests
    /// to port 0 fail at once, so the frontend simply reports the backend offline.
    fn unavailable() -> Self {
        Self {
            port: 0,
            token: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct ExitedPayload {
    code: Option<i32>,
}

/// Set once the sidecar process has exited, so a stop can wait for it.
#[derive(Default)]
struct ExitSignal {
    exited: Mutex<bool>,
    changed: Condvar,
}

impl ExitSignal {
    fn set(&self) {
        *lock(&self.exited) = true;
        self.changed.notify_all();
    }

    /// Waits up to `timeout`; true when the process has exited.
    fn wait(&self, timeout: Duration) -> bool {
        let exited = lock(&self.exited);
        let (exited, _) = self
            .changed
            .wait_timeout_while(exited, timeout, |exited| !*exited)
            .unwrap_or_else(PoisonError::into_inner);
        *exited
    }
}

/// A running sidecar process plus whatever keeps it tied to this app.
struct Sidecar {
    child: CommandChild,
    generation: u64,
    exit: Arc<ExitSignal>,
    #[cfg(windows)]
    _job: Option<crate::job::KillOnCloseJob>,
}

impl Sidecar {
    fn stop(mut self) {
        let pid = self.child.pid();
        // Ask first, so the engine can finish what it is writing (settings)
        // and close its connections; killing is the fallback.
        let grace = match self.child.write(STOP_LINE) {
            Ok(()) => GRACEFUL_STOP,
            // the pipe is gone, so it has exited already or will not listen
            Err(_) => Duration::ZERO,
        };
        if !self.exit.wait(grace) {
            log::warn!("backend (pid {pid}) did not quit when asked, killing it");
        }
        // A no-op after a clean exit; otherwise, with the process group, it
        // takes down the engine and anything it started.
        if let Err(err) = self.child.kill() {
            log::warn!("could not stop backend (pid {pid}): {err}");
        }
        // On Windows the kill-on-close job is dropped here as well, which
        // catches anything the kill above missed.
    }
}

/// Managed state: the current connection details and the running process.
pub struct Backend {
    info: Mutex<BackendInfo>,
    child: Mutex<Option<Sidecar>>,
    generation: AtomicU64,
    attached: bool,
}

impl Backend {
    pub fn new() -> Self {
        let attach = dev_attach();
        Self {
            attached: attach.is_some(),
            info: Mutex::new(attach.unwrap_or_else(BackendInfo::unavailable)),
            child: Mutex::new(None),
            generation: AtomicU64::new(0),
        }
    }

    pub fn info(&self) -> BackendInfo {
        lock(&self.info).clone()
    }

    /// Stops the current sidecar (if any) and starts a new one on a new port
    /// with a new token. The connection details are updated even when the
    /// spawn fails, so a stale token never keeps working.
    pub fn restart<R: Runtime>(&self, app: &AppHandle<R>) -> Result<BackendInfo, String> {
        if self.attached {
            return Ok(self.info());
        }

        let mut slot = lock(&self.child);
        if let Some(old) = slot.take() {
            old.stop();
        }

        let info = BackendInfo::fresh().unwrap_or_else(|err| {
            log::error!("could not reserve a port or token for the backend: {err}");
            BackendInfo::unavailable()
        });
        *lock(&self.info) = info.clone();
        if info.port == 0 {
            return Err("No free local port was available for the backend.".into());
        }

        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        match spawn(app, &info, generation) {
            Ok(sidecar) => {
                log::info!(
                    "backend started (pid {}, port {})",
                    sidecar.child.pid(),
                    info.port
                );
                *slot = Some(sidecar);
                Ok(info)
            }
            Err(err) => {
                log::error!("backend did not start: {err}");
                Err(format!("The backend could not be started: {err}"))
            }
        }
    }

    /// Kills the sidecar. Safe to call more than once.
    pub fn shutdown(&self) {
        let sidecar = lock(&self.child).take();
        if let Some(sidecar) = sidecar {
            sidecar.stop();
        }
    }

    /// Clears the slot if `generation` is still the live process, i.e. it died
    /// without us asking. Returns whether that was the case.
    fn forget(&self, generation: u64) -> bool {
        let mut slot = lock(&self.child);
        match slot.as_ref() {
            Some(current) if current.generation == generation => {
                *slot = None;
                true
            }
            _ => false,
        }
    }
}

impl Default for Backend {
    fn default() -> Self {
        Self::new()
    }
}

/// Starts the backend once at launch. Failure is logged and otherwise
/// ignored: the window still opens and the frontend shows the backend offline.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let backend = app.state::<Backend>();
    if backend.attached {
        log::info!(
            "using the backend already running on port {}",
            backend.info().port
        );
        return;
    }
    // restart() has already logged the reason.
    let _ = backend.restart(app);
}

fn spawn<R: Runtime>(
    app: &AppHandle<R>,
    info: &BackendInfo,
    generation: u64,
) -> Result<Sidecar, Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let engine = engine_path(app)?;
    let tor = bundled_tor(&engine).or_else(|| first_file(SYSTEM_TORS));

    // The token goes to the engine through its environment rather than its
    // command line: on Linux any local user can read another user's command
    // lines (/proc/<pid>/cmdline), while the environment stays private to the
    // user who started it (backend/server.py reads VANTAGE_TOKEN).
    let command = app
        .shell()
        .command(engine)
        .env(TOKEN_ENV, &info.token)
        .arg("--port")
        .arg(info.port.to_string())
        .arg("--parent-pid")
        .arg(std::process::id().to_string())
        .arg("--data-dir")
        .arg(&data_dir)
        .set_process_group(true)
        .kill_on_drop(true);

    // `tauri dev` loads the page from the Vite dev server (devUrl), and the
    // backend only answers that origin when asked to.
    #[cfg(debug_assertions)]
    let command = command.arg("--dev-origins");

    // Hand the engine the Tor that ships with the app (or Homebrew's on
    // macOS), unless the person has pointed VANTAGE_TOR at another one.
    // Otherwise (the Linux packages) the engine looks for a `tor` on PATH.
    let chosen = std::env::var_os(TOR_ENV).is_some_and(|value| !value.is_empty());
    let command = match tor {
        Some(tor) if !chosen => {
            log::info!("tor for the engine: {}", tor.display());
            command.env(TOR_ENV, tor)
        }
        _ => command,
    };

    let (events, child) = command.spawn()?;

    #[cfg(windows)]
    let job = match crate::job::KillOnCloseJob::adopt(child.pid()) {
        Ok(job) => Some(job),
        Err(err) => {
            // Not fatal: the backend also exits when it sees our pid disappear.
            log::warn!("could not tie the backend to the app's lifetime: {err}");
            None
        }
    };

    let exit = Arc::new(ExitSignal::default());
    pump(app.clone(), events, generation, Arc::clone(&exit));

    Ok(Sidecar {
        child,
        generation,
        exit,
        #[cfg(windows)]
        _job: job,
    })
}

/// Where the engine's executable is installed. Fails early with a readable
/// message when the folder is missing (for example a dev build made before
/// the engine was frozen), instead of a bare "file not found" from spawn.
fn engine_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let path = plain_path(app.path().resource_dir()?)
        .join("engine")
        .join(ENGINE_EXE);
    if !path.is_file() {
        return Err(format!(
            "the lookup engine is missing: {} does not exist",
            path.display()
        )
        .into());
    }
    Ok(path)
}

/// The tor executable shipped with the app: in the engine's own `tor` folder
/// (where the release build puts the Tor Expert Bundle), or in a `tor`
/// resource folder next to the engine's. None when the app carries no Tor.
fn bundled_tor(engine_exe: &Path) -> Option<PathBuf> {
    let engine_dir = engine_exe.parent()?;
    let mut folders = vec![engine_dir.join("tor")];
    if let Some(resources) = engine_dir.parent() {
        folders.push(resources.join("tor"));
    }
    folders
        .into_iter()
        .map(|folder| folder.join(TOR_EXE))
        .find(|path| path.is_file())
}

/// The first of these paths that is a file.
fn first_file(paths: &[&str]) -> Option<PathBuf> {
    paths.iter().map(PathBuf::from).find(|path| path.is_file())
}

/// Tauri canonicalises the app's own path, which on Windows yields the
/// extended-length form (`\\?\C:\...`). Hand the engine an ordinary path so
/// nothing inside it has to cope with the prefix. UNC shares keep their form.
fn plain_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

/// Drains the sidecar's output. The pipes must be read even in release builds,
/// otherwise a chatty backend eventually blocks on a full pipe.
fn pump<R: Runtime>(
    app: AppHandle<R>,
    mut events: Receiver<CommandEvent>,
    generation: u64,
    exit: Arc<ExitSignal>,
) {
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => forward(&line),
                CommandEvent::Error(err) => log::warn!("backend output error: {err}"),
                CommandEvent::Terminated(status) => {
                    // Signal before on_terminated: a stop waiting on this may be
                    // holding the lock that on_terminated takes.
                    exit.set();
                    on_terminated(&app, generation, status.code);
                    break;
                }
                _ => {}
            }
        }
        exit.set();
    });
}

fn on_terminated<R: Runtime>(app: &AppHandle<R>, generation: u64, code: Option<i32>) {
    if !app.state::<Backend>().forget(generation) {
        return;
    }
    log::warn!("backend exited unexpectedly (code {code:?})");
    if let Err(err) = app.emit(EXITED_EVENT, ExitedPayload { code }) {
        log::warn!("could not notify the window that the backend exited: {err}");
    }
}

#[cfg(debug_assertions)]
fn forward(line: &[u8]) {
    let text = String::from_utf8_lossy(line);
    let text = text.trim_end();
    if !text.is_empty() {
        log::info!(target: "backend", "{text}");
    }
}

#[cfg(not(debug_assertions))]
fn forward(_line: &[u8]) {}

/// Asks the OS for an unused port. There is a short window between dropping
/// the listener and the backend binding it; on a desktop that race is not
/// worth the complexity of passing a socket handle across processes.
fn free_port() -> io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    Ok(listener.local_addr()?.port())
}

fn random_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    let mut token = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // Writing to a String cannot fail.
        let _ = write!(token, "{byte:02x}");
    }
    Ok(token)
}

/// Debug builds only: point the app at a backend that is already running, e.g.
/// `backend/server.py --dev` started by hand, instead of the bundled sidecar.
/// Set `VANTAGE_BACKEND_PORT` (and `VANTAGE_BACKEND_TOKEN` if it is not "dev").
#[cfg(debug_assertions)]
fn dev_attach() -> Option<BackendInfo> {
    let port = std::env::var("VANTAGE_BACKEND_PORT").ok()?.parse().ok()?;
    let token = std::env::var("VANTAGE_BACKEND_TOKEN").unwrap_or_else(|_| "dev".into());
    Some(BackendInfo { port, token })
}

#[cfg(not(debug_assertions))]
fn dev_attach() -> Option<BackendInfo> {
    None
}

/// A poisoned lock only means another thread panicked mid-update; the data is
/// still a valid value, and refusing to shut the backend down would be worse.
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_64_hex_chars() {
        let token = random_token().unwrap();
        assert_eq!(token.len(), 64);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(token, random_token().unwrap());
    }

    #[test]
    fn exit_signal_wakes_a_waiting_stop() {
        let signal = Arc::new(ExitSignal::default());
        assert!(!signal.wait(Duration::from_millis(10)));
        let setter = Arc::clone(&signal);
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            setter.set();
        });
        assert!(signal.wait(Duration::from_secs(5)));
        thread.join().unwrap();
        // stays set for any later wait
        assert!(signal.wait(Duration::ZERO));
    }

    #[test]
    fn free_port_is_bindable() {
        let port = free_port().unwrap();
        assert_ne!(port, 0);
        TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
    }

    #[test]
    fn bundled_tor_is_found_beside_the_engine() {
        let root =
            std::env::temp_dir().join(format!("vantage-tor-test-{}", random_token().unwrap()));
        let engine_dir = root.join("engine");
        let engine = engine_dir.join(ENGINE_EXE);
        std::fs::create_dir_all(engine_dir.join("tor")).unwrap();
        std::fs::write(&engine, b"").unwrap();

        // nothing bundled: the engine falls back to a tor on PATH by itself
        assert_eq!(bundled_tor(&engine), None);

        // a separate `tor` resource folder next to the engine's
        std::fs::create_dir_all(root.join("tor")).unwrap();
        std::fs::write(root.join("tor").join(TOR_EXE), b"").unwrap();
        assert_eq!(bundled_tor(&engine), Some(root.join("tor").join(TOR_EXE)));

        // the engine's own tor folder (where the release build puts it) wins
        std::fs::write(engine_dir.join("tor").join(TOR_EXE), b"").unwrap();
        assert_eq!(
            bundled_tor(&engine),
            Some(engine_dir.join("tor").join(TOR_EXE))
        );

        // a folder with the program's name is not a program
        std::fs::remove_file(engine_dir.join("tor").join(TOR_EXE)).unwrap();
        std::fs::create_dir_all(engine_dir.join("tor").join(TOR_EXE)).unwrap();
        assert_eq!(bundled_tor(&engine), Some(root.join("tor").join(TOR_EXE)));

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn first_file_skips_what_is_missing() {
        let root =
            std::env::temp_dir().join(format!("vantage-first-file-{}", random_token().unwrap()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("tor");
        std::fs::write(&file, b"").unwrap();
        let missing = root.join("missing").to_string_lossy().into_owned();
        let present = file.to_string_lossy().into_owned();
        assert_eq!(first_file(&[&missing, &present]), Some(file));
        assert_eq!(first_file(&[&missing]), None);
        assert_eq!(first_file(&[]), None);
        std::fs::remove_dir_all(&root).unwrap();
    }
}

#[cfg(all(test, windows))]
mod plain_path_tests {
    use super::plain_path;
    use std::path::PathBuf;

    #[test]
    fn strips_the_extended_length_prefix_from_drive_paths() {
        let got = plain_path(PathBuf::from(r"\\?\C:\Users\a\AppData\Local\Vantage"));
        assert_eq!(got, PathBuf::from(r"C:\Users\a\AppData\Local\Vantage"));
    }

    #[test]
    fn leaves_unc_and_ordinary_paths_alone() {
        let unc = PathBuf::from(r"\\?\UNC\server\share\Vantage");
        assert_eq!(plain_path(unc.clone()), unc);
        let plain = PathBuf::from(r"C:\Program Files\Vantage");
        assert_eq!(plain_path(plain.clone()), plain);
    }
}
