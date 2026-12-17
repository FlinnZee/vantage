use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // Launch the bundled OSINT backend sidecar and keep it alive
            // for the lifetime of the window. Tauri terminates it on exit.
            let sidecar = app
                .shell()
                .sidecar("vantage-backend")
                .expect("vantage-backend sidecar not found");
            let (mut rx, child) = sidecar.spawn().expect("failed to launch backend");

            tauri::async_runtime::spawn(async move {
                let _child = child; // hold the handle so the process is not dropped
                while let Some(event) = rx.recv().await {
                    if let CommandEvent::Terminated(_) = event {
                        break;
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Vantage");
}
