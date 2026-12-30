mod board;
mod runtime;

use std::fs;
use std::path::Path;

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// Read a UTF-8 text file from disk.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(Path::new(&path)).map_err(|e| format!("Could not read {path}: {e}"))
}

/// Write UTF-8 text to disk, replacing the file.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    fs::write(Path::new(&path), contents).map_err(|e| format!("Could not save {path}: {e}"))
}

fn config_file(app: &AppHandle, name: &str) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

/// The file's text, or nothing if there is no such file.
#[tauri::command]
fn read_if_exists(path: String) -> Result<Option<String>, String> {
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Could not read {path}: {e}")),
    }
}

/// Picture bytes for the preview. Only image files can be read this way.
#[tauri::command]
fn read_image(path: String) -> Result<tauri::ipc::Response, String> {
    let extension = Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif") => fs::read(&path)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string()),
        _ => Err("Not an image file".into()),
    }
}

#[derive(serde::Serialize)]
struct Vimrc {
    path: String,
    contents: String,
}

/// The user's vimrc, from the usual places. Takes no path, so it reads nothing else.
#[tauri::command]
fn read_vimrc(app: AppHandle) -> Option<Vimrc> {
    let home = app.path().home_dir().ok()?;
    [".vimrc", ".vim/vimrc", ".config/nvim/init.vim"]
        .iter()
        .find_map(|name| {
            let path = home.join(name);
            let size = fs::metadata(&path).ok()?.len();
            let contents = (size <= 256 * 1024).then(|| fs::read_to_string(&path).ok())??;
            Some(Vimrc { path: format!("~/{name}"), contents })
        })
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    app.state::<runtime::Runtime>().stop();
    app.exit(0);
}

/// The saved settings, or nothing on first launch.
#[tauri::command]
fn load_settings(app: AppHandle) -> Result<Option<String>, String> {
    read_config(&app, "settings.json")
}

#[tauri::command]
fn load_session(app: AppHandle) -> Result<Option<String>, String> {
    read_config(&app, "session.json")
}

/// Write to a temporary file first, so quitting mid-save cannot corrupt settings.
#[tauri::command]
fn save_settings(app: AppHandle, contents: String) -> Result<(), String> {
    write_config(&app, "settings.json", contents)
}

#[tauri::command]
fn save_session(app: AppHandle, contents: String) -> Result<(), String> {
    write_config(&app, "session.json", contents)
}

fn read_config(app: &AppHandle, name: &str) -> Result<Option<String>, String> {
    read_if_exists(config_file(app, name)?.to_string_lossy().into_owned())
}

fn write_config(app: &AppHandle, name: &str, contents: String) -> Result<(), String> {
    let path = config_file(app, name)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, contents).map_err(|e| e.to_string())?;
    fs::rename(&temp, &path).map_err(|e| e.to_string())
}

/// A light trackpad tap (Force Touch trackpads only; otherwise does nothing).
#[tauri::command]
fn haptic_tick(app: AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(|| {
        use objc2_app_kit::{
            NSHapticFeedbackManager, NSHapticFeedbackPattern, NSHapticFeedbackPerformanceTime,
            NSHapticFeedbackPerformer,
        };
        NSHapticFeedbackManager::defaultPerformer().performFeedbackPattern_performanceTime(
            NSHapticFeedbackPattern::Alignment,
            NSHapticFeedbackPerformanceTime::Now,
        );
    });
}

/// Native menu bar. Custom File/Edit actions are forwarded to the frontend
/// as a "menu" event carrying the item id, so the editor can handle them
/// (undo history is managed in JS, and Cmd+W closes a tab, not the window).
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let app_menu = SubmenuBuilder::new(app, "mdsmyth")
        .about(None)
        .separator()
        .item(&MenuItemBuilder::with_id("settings", "Settings…").accelerator("CmdOrCtrl+,").build(app)?)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        // Not the built-in Quit item: that one exits without letting the app ask
        // about unsaved changes.
        .item(&MenuItemBuilder::with_id("quit", "Quit mdsmyth").accelerator("CmdOrCtrl+Q").build(app)?)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("new", "New").accelerator("CmdOrCtrl+N").build(app)?)
        .item(&MenuItemBuilder::with_id("open", "Open…").accelerator("CmdOrCtrl+O").build(app)?)
        .item(
            &MenuItemBuilder::with_id("open_board", "Open Board Folder…")
                .accelerator("CmdOrCtrl+Shift+O")
                .build(app)?,
        )
        .separator()
        .item(&MenuItemBuilder::with_id("save", "Save").accelerator("CmdOrCtrl+S").build(app)?)
        .item(
            &MenuItemBuilder::with_id("save_as", "Save As…")
                .accelerator("CmdOrCtrl+Shift+S")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id("close_tab", "Close Tab")
                .accelerator("CmdOrCtrl+W")
                .build(app)?,
        )
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&MenuItemBuilder::with_id("undo", "Undo").accelerator("CmdOrCtrl+Z").build(app)?)
        .item(
            &MenuItemBuilder::with_id("redo", "Redo")
                .accelerator("CmdOrCtrl+Shift+Z")
                .build(app)?,
        )
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&MenuItemBuilder::with_id("find", "Find…").accelerator("CmdOrCtrl+F").build(app)?)
        .item(&MenuItemBuilder::with_id("find_next", "Find Next").accelerator("CmdOrCtrl+G").build(app)?)
        .item(
            &MenuItemBuilder::with_id("find_previous", "Find Previous")
                .accelerator("CmdOrCtrl+Shift+G")
                .build(app)?,
        )
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&MenuItemBuilder::with_id("zoom_in", "Zoom In").accelerator("CmdOrCtrl+=").build(app)?)
        .item(&MenuItemBuilder::with_id("zoom_out", "Zoom Out").accelerator("CmdOrCtrl+-").build(app)?)
        .item(&MenuItemBuilder::with_id("zoom_reset", "Actual Size").accelerator("CmdOrCtrl+0").build(app)?)
        .build()?;

    let view_menu_vim = MenuItemBuilder::with_id("vim", "Toggle Vim Mode")
        .accelerator("CmdOrCtrl+Shift+V")
        .build(app)?;
    view_menu.append(&tauri::menu::PredefinedMenuItem::separator(app)?)?;
    view_menu.append(&view_menu_vim)?;

    let go_menu = SubmenuBuilder::new(app, "Go")
        .item(&MenuItemBuilder::with_id("back", "Back").accelerator("CmdOrCtrl+[").build(app)?)
        .item(&MenuItemBuilder::with_id("forward", "Forward").accelerator("CmdOrCtrl+]").build(app)?)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window").minimize().build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &go_menu, &window_menu])
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(runtime::Runtime::default())
        .invoke_handler(tauri::generate_handler![read_text_file, write_text_file, haptic_tick, load_settings, save_settings, load_session, save_session, read_if_exists, read_image, read_vimrc, exit_app, runtime::runtime_status, runtime::terminal_run, runtime::terminal_write, runtime::terminal_drawn, runtime::terminal_resize, runtime::terminal_stop, board::read_board, board::write_board_file, board::append_board_file, board::trash_board_file])
        .setup(|app| {
            let menu = build_menu(app.handle())?;
            app.set_menu(menu)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref().to_string();
            let _ = app.emit("menu", id);
        })
        .run(tauri::generate_context!())
        .expect("error while running mdsmyth");
}
