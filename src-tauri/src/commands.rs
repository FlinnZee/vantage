//! Commands the frontend can invoke.

use tauri::{AppHandle, State};

use crate::backend::{Backend, BackendInfo};

/// Where the backend listens and the token it expects in `X-Vantage-Token`.
#[tauri::command]
pub fn backend_info(backend: State<'_, Backend>) -> BackendInfo {
    backend.info()
}

/// Kills the backend and starts a new one on a new port with a new token.
/// Async so the wait for the old process to exit happens off the UI thread.
#[tauri::command]
pub async fn restart_backend(
    app: AppHandle,
    backend: State<'_, Backend>,
) -> Result<BackendInfo, String> {
    backend.restart(&app)
}
