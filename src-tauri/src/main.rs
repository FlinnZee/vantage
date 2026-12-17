// Release builds are GUI-subsystem binaries so Windows does not open a console
// window next to the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    app_lib::run();
}
