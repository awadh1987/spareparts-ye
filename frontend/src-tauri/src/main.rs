// Prevents an extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{WebviewUrl, WebviewWindowBuilder};

const SPMP_URL: &str = "https://spareparts-ye.online";

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // Thin desktop shell: loads the live platform in a native window.
            let url = SPMP_URL.parse().expect("valid SPMP url");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("SPMP Spare Parts")
                .inner_size(1280.0, 800.0)
                .min_inner_size(900.0, 600.0)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running SPMP desktop");
}
