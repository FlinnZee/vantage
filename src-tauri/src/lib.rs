//! Vantage desktop shell: hosts the web UI and supervises the backend sidecar.

mod backend;
mod commands;
#[cfg(windows)]
mod job;
mod lifecycle;
mod window;

use tauri::{Manager, RunEvent};

use backend::Backend;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Must be registered before any other plugin so a second launch exits
    // before it does any work of its own.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        window::focus_main(app);
    }));

    #[cfg(debug_assertions)]
    let builder = builder.plugin(
        tauri_plugin_log::Builder::new()
            .level(log::LevelFilter::Info)
            .build(),
    );

    let app = builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(Backend::new())
        .invoke_handler(tauri::generate_handler![
            commands::backend_info,
            commands::restart_backend
        ])
        .setup(|app| {
            lifecycle::note(
                app.handle(),
                &format!("started {}", app.package_info().version),
            );
            backend::start(app.handle());
            window::create_main(app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to initialise Vantage");

    app.run(|app, event| {
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            if let RunEvent::Exit = event {
                lifecycle::note(app, "exited");
            }
            app.state::<Backend>().shutdown();
        }
    });
}
