//! File access for boards. What the files mean is decided in src/board-store.js.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// Returned when a file is not what the caller last read. Also in board-store.js.
const CHANGED: &str = "changed-on-disk";

#[derive(Serialize)]
pub struct BoardFile {
    path: String,
    text: String,
    /// Milliseconds since 1970.
    created: u64,
    modified: u64,
}

#[derive(Serialize, Default)]
pub struct BoardFiles {
    board: Option<String>,
    tickets: Vec<BoardFile>,
    epics: Vec<BoardFile>,
    comments: Vec<BoardFile>,
    history: Vec<BoardFile>,
    /// Files that could not be read, such as ones that are not UTF-8.
    skipped: Vec<String>,
}

fn millis(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

/// The files directly in `dir` with one of these extensions, by name.
/// A folder that does not exist counts as empty.
fn list(dir: &Path, extensions: &[&str], skipped: &mut Vec<String>) -> Result<Vec<BoardFile>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Could not read {}: {e}", dir.display())),
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if name.starts_with('.') || !extensions.contains(&extension.as_str()) || !path.is_file() {
            continue;
        }
        match (fs::read_to_string(&path), fs::metadata(&path)) {
            (Ok(text), Ok(meta)) => files.push(BoardFile {
                path: path.to_string_lossy().into_owned(),
                text,
                created: millis(meta.created().or_else(|_| meta.modified())),
                modified: millis(meta.modified()),
            }),
            _ => skipped.push(name),
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

#[tauri::command(async)]
pub fn read_board(folder: String) -> Result<BoardFiles, String> {
    let root = Path::new(&folder);
    if !root.is_dir() {
        return Err(format!("The folder {folder} could not be found."));
    }
    const MD: &[&str] = &["md", "markdown"];
    let mut skipped = Vec::new();
    let mut tickets = list(root, MD, &mut skipped)?;
    tickets.retain(|f| {
        let name = Path::new(&f.path).file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        name != "board.md" && name != "readme.md"
    });
    tickets.extend(list(&root.join("tickets"), MD, &mut skipped)?);
    Ok(BoardFiles {
        board: read(&root.join("board.md"))?,
        tickets,
        epics: list(&root.join("epics"), MD, &mut skipped)?,
        comments: list(&root.join("comments"), MD, &mut skipped)?,
        history: list(&root.join(".history"), &["jsonl"], &mut skipped)?,
        skipped,
    })
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Could not read {}: {e}", path.display())),
    }
}

fn make_parent(path: &Path) -> Result<(), String> {
    match path.parent() {
        Some(dir) => fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display())),
        None => Ok(()),
    }
}

/// Write a file only if it still holds `expected` (nothing: it must not exist).
#[tauri::command(async)]
pub fn write_board_file(path: String, contents: String, expected: Option<String>) -> Result<(), String> {
    let file = Path::new(&path);
    if read(file)? != expected {
        return Err(CHANGED.into());
    }
    make_parent(file)?;
    fs::write(file, contents).map_err(|e| format!("Could not save {path}: {e}"))
}

#[tauri::command(async)]
pub fn append_board_file(path: String, contents: String) -> Result<(), String> {
    let file = Path::new(&path);
    make_parent(file)?;
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)
        .and_then(|mut f| f.write_all(contents.as_bytes()))
        .map_err(|e| format!("Could not save {path}: {e}"))
}

/// Move a file to the Trash, where it can be put back from.
#[tauri::command(async)]
pub fn trash_board_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSFileManager, NSString, NSURL};
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|e| format!("Could not move {path} to the Trash: {}", e.localizedDescription()))
    }
    #[cfg(not(target_os = "macos"))]
    Err(format!("Could not delete {path}: moving to the Trash only works on macOS."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_writes_and_refuses_stale_writes() {
        let dir = std::env::temp_dir().join(format!("mdsmyth-board-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let at = |name: &str| dir.join(name).to_string_lossy().into_owned();

        write_board_file(at("tickets/a.md"), "one".into(), None).unwrap();
        assert_eq!(write_board_file(at("tickets/a.md"), "x".into(), None).unwrap_err(), CHANGED);
        assert_eq!(write_board_file(at("tickets/a.md"), "x".into(), Some("old".into())).unwrap_err(), CHANGED);
        write_board_file(at("tickets/a.md"), "two".into(), Some("one".into())).unwrap();
        append_board_file(at(".history/i.jsonl"), "1\n".into()).unwrap();
        append_board_file(at(".history/i.jsonl"), "2\n".into()).unwrap();
        fs::write(dir.join("README.md"), "no").unwrap();
        fs::write(dir.join("note.md"), "yes").unwrap();
        fs::write(dir.join("bad.md"), [0xff, 0xfe]).unwrap();

        let files = read_board(dir.to_string_lossy().into_owned()).unwrap();
        let names: Vec<_> = files.tickets.iter().map(|f| f.text.as_str()).collect();
        assert_eq!(names, ["yes", "two"]);
        assert_eq!(files.history[0].text, "1\n2\n");
        assert_eq!(files.skipped, ["bad.md"]);
        assert!(files.tickets[0].modified > 0);
        assert!(read_board(at("missing")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
