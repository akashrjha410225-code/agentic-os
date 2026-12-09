use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            // System tray with listener state toggles & panic kill switch
            let toggle_i = MenuItem::with_id(app, "toggle", "Toggle Launcher (Super+Space)", true, None::<&str>)?;
            let off_i = MenuItem::with_id(app, "listen_off", "Listener: OFF", true, None::<&str>)?;
            let standby_i = MenuItem::with_id(app, "listen_standby", "Listener: STANDBY", true, None::<&str>)?;
            let live_i = MenuItem::with_id(app, "listen_live", "Listener: LIVE", true, None::<&str>)?;
            let panic_i = MenuItem::with_id(app, "panic", "STOP ALL (Ctrl+Alt+Esc)", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit OpenAgentOS", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&toggle_i, &off_i, &standby_i, &live_i, &panic_i, &quit_i])?;
            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                        let _ = app.emit("openagent://toggle-launcher", ());
                    }
                    "listen_off" => {
                        let _ = app.emit("openagent://set-listener", "OFF");
                    }
                    "listen_standby" => {
                        let _ = app.emit("openagent://set-listener", "STANDBY");
                    }
                    "listen_live" => {
                        let _ = app.emit("openagent://set-listener", "LIVE");
                    }
                    "panic" => {
                        let _ = app.emit("openagent://panic-stop", ());
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            // Global hotkeys (Wayland-safe: log and continue if compositor restricts global grab)
            let launcher_sc = Shortcut::new(Some(Modifiers::SUPER), Code::Space);
            let panic_sc = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Escape);

            if let Err(err) = app.global_shortcut().on_shortcut(launcher_sc, |app, _sc, _ev| {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
                let _ = app.emit("openagent://toggle-launcher", ());
            }) {
                eprintln!("[OpenAgentOS] Global launcher hotkey skipped (Wayland/compositor): {err}");
            }

            if let Err(err) = app.global_shortcut().on_shortcut(panic_sc, |app, _sc, _ev| {
                let _ = app.emit("openagent://panic-stop", ());
            }) {
                eprintln!("[OpenAgentOS] Global panic hotkey skipped (Wayland/compositor): {err}");
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running OpenAgentOS Tauri shell");
}
