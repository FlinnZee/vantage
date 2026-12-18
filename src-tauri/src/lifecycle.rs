//! A short record of the app's own lifecycle (start, close requests, how it
//! ended), kept in the app's log folder. It holds no case data, only what is
//! needed to tell why a window did not close or the engine did not start.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Runtime};

const FILE: &str = "lifecycle.log";
/// Past this size the file starts over, so it can never grow without bound.
const MAX_BYTES: u64 = 256 * 1024;

pub fn note<R: Runtime>(app: &AppHandle<R>, what: &str) {
    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join(FILE);
    let too_big = fs::metadata(&path)
        .map(|m| m.len() > MAX_BYTES)
        .unwrap_or(false);
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(!too_big)
        .truncate(too_big)
        .open(&path);
    if let Ok(mut file) = file {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "{secs} {what}");
    }
}
