//! The main window.
//!
//! It is declared in tauri.conf.json with `create: false` and built here so a
//! few settings can differ between debug and release builds. It starts hidden;
//! the frontend shows it after its first paint so the user never sees an empty
//! frame. If that never happens (a script error, a very slow machine) we show it
//! anyway after a few seconds rather than leave an invisible app running.

use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow, WebviewWindowBuilder};

pub const MAIN: &str = "main";

const SHOW_FALLBACK: Duration = Duration::from_secs(4);

/// How long the page gets to save the open case after a close request. The
/// page itself gives up waiting for the disk after 3 seconds.
const CLOSE_FALLBACK: Duration = Duration::from_secs(4);

pub fn create_main<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .cloned()
        .unwrap_or_default();

    // `tauri dev` serves the frontend from here; release builds never do.
    let dev_url = app
        .config()
        .build
        .dev_url
        .clone()
        .filter(|_| cfg!(debug_assertions));

    let window = WebviewWindowBuilder::from_config(app, &config)?
        // F5 / Ctrl+R would reload the page and throw away a live
        // investigation; keep them only while developing.
        .browser_accelerator_keys(cfg!(debug_assertions))
        // Nothing may take the app's place in its own window: a file dropped
        // outside the board would open there instead and lose the live
        // investigation, with no way back. Web links go to the browser through
        // the shell plugin and never navigate the window.
        .on_navigation(move |url| {
            let allowed = is_app_url(url, dev_url.as_ref());
            if !allowed {
                log::warn!("refused to navigate the window to a {} URL", url.scheme());
            }
            allowed
        })
        .build()?;

    show_if_still_hidden(window.clone());
    quit_if_close_stalls(&window);
    Ok(window)
}

/// The page listens for close requests so it can save the open case first,
/// and while it listens Tauri leaves the closing to it. Whatever goes wrong
/// in the page, a close request must still end the app: if it is still
/// running a few seconds later, quit from here. Quitting (rather than
/// destroying the window) also stops the engine through the normal exit path.
fn quit_if_close_stalls<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle().clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            crate::lifecycle::note(&app, "close requested");
            let app = app.clone();
            thread::spawn(move || {
                thread::sleep(CLOSE_FALLBACK);
                crate::lifecycle::note(
                    &app,
                    "the page did not close the window; quitting from the shell",
                );
                app.exit(0);
            });
        }
    });
}

/// Brings the existing window forward, used when a second copy is launched.
pub fn focus_main<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// The app's own pages: the bundled frontend under each platform's origin, the
/// dev server while developing, and the empty documents a frame starts from (the
/// print preview is a srcdoc frame, and WebKit asks about frames too).
fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    match (url.scheme(), url.host_str(), url.port()) {
        // macOS and Linux
        ("tauri", Some("localhost"), None) => true,
        // Windows, which serves custom protocols from a regular origin
        ("http" | "https", Some("tauri.localhost"), None) => true,
        ("about", None, None) => matches!(url.path(), "blank" | "srcdoc"),
        _ => dev_url.is_some_and(|dev| url.origin() == dev.origin()),
    }
}

fn show_if_still_hidden<R: Runtime>(window: WebviewWindow<R>) {
    thread::spawn(move || {
        thread::sleep(SHOW_FALLBACK);
        if window.is_visible().unwrap_or(true) {
            return;
        }
        log::warn!("frontend did not show the window in time, showing it now");
        let _ = window.show();
        let _ = window.set_focus();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(url: &str, dev: Option<&str>) -> bool {
        let dev = dev.map(|d| Url::parse(d).unwrap());
        is_app_url(&Url::parse(url).unwrap(), dev.as_ref())
    }

    #[test]
    fn the_app_itself_may_load() {
        for url in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/assets/index.js",
            "about:blank",
            "about:srcdoc",
        ] {
            assert!(allowed(url, None), "{url}");
        }
        assert!(allowed(
            "http://localhost:5123/?x=1",
            Some("http://localhost:5123")
        ));
    }

    #[test]
    fn anything_else_is_refused() {
        for url in [
            "file:///C:/Users/me/Pictures/photo.jpg",
            "file:///home/me/photo.jpg",
            "https://example.com/",
            "http://tauri.localhost.example.com/",
            "http://tauri.localhost:8080/",
            "tauri://evil/",
            "data:text/html,<p>x</p>",
            "blob:http://tauri.localhost/0f6c",
            "about:config",
            "javascript:alert(1)",
            "http://localhost:5123/",
            "http://127.0.0.1:8765/health",
        ] {
            assert!(!allowed(url, None), "{url}");
        }
        assert!(!allowed(
            "http://localhost:5124/",
            Some("http://localhost:5123")
        ));
    }
}
