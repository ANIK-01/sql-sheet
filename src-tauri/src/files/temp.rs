//! Where temporary copies go. The copy needs about as much space as the file (more for
//! .xlsx, which is compressed). The system temp folder is used when it has room to spare,
//! otherwise a hidden folder next to the file (usually a bigger data drive). If neither
//! has room, opening stops early with a clear message instead of filling the disk.

use super::FileKind;
use crate::error::{AppError, AppResult};
use std::path::{Path, PathBuf};

/// Always leave this much free on the system drive, so Windows keeps working.
const KEEP_FREE: u64 = 5_000_000_000;
pub const BESIDE_DIR: &str = ".sql-sheet-temp";

fn gb(n: u64) -> String {
    format!("{:.1} GB", n as f64 / 1e9)
}

fn free(dir: &Path) -> u64 {
    fs4::available_space(dir).unwrap_or(u64::MAX)
}

pub fn new_copy_path(file: &Path, kind: FileKind, size: u64, temp_root: &Path) -> AppResult<PathBuf> {
    let need = size.saturating_mul(if kind == FileKind::Xlsx { 8 } else { 13 }) / if kind == FileKind::Xlsx { 1 } else { 10 } + 200_000_000;
    let name = format!("{}-{}.sqlite", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    std::fs::create_dir_all(temp_root)?;
    if free(temp_root) >= need + KEEP_FREE {
        return Ok(temp_root.join(name));
    }
    if let Some(parent) = file.parent() {
        let beside = parent.join(BESIDE_DIR);
        if free(parent) >= need && std::fs::create_dir_all(&beside).is_ok() {
            remember(temp_root, &beside);
            return Ok(beside.join(name));
        }
    }
    Err(AppError::msg(format!(
        "Not enough free disk space to open this {} file. It needs about {} free for a temporary copy \
         (plus {} kept free for Windows). Free up some space and try again.",
        gb(size),
        gb(need),
        gb(KEEP_FREE)
    )))
}

pub fn remove_copy(copy: &Path) {
    for ext in ["", "-wal", "-shm", "-journal"] {
        remove_soon(Path::new(&format!("{}{ext}", copy.display())));
    }
}

/// Deletes a file, trying again for up to a second while it is still in use. On Windows a
/// file that was just written is often held open for a moment (by virus scanning, say), so
/// the first attempt can fail even though nothing of ours has it open.
fn remove_soon(path: &Path) {
    for _ in 0..20 {
        match std::fs::remove_file(path) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
    }
}

/// Folders outside the temp folder that hold copies, so leftovers there are cleaned too.
fn remember(temp_root: &Path, dir: &Path) {
    let list = temp_root.join("other-folders.txt");
    let mut known: Vec<String> = std::fs::read_to_string(&list).unwrap_or_default().lines().map(String::from).collect();
    let d = dir.display().to_string();
    if !known.contains(&d) {
        known.push(d);
        let _ = std::fs::write(&list, known.join("\n"));
    }
}

/// Deletes copies left behind by a crash or forced quit, in every place copies can be.
pub fn clean_leftovers(temp_root: &Path) {
    let mut dirs = vec![temp_root.to_path_buf()];
    dirs.extend(std::fs::read_to_string(temp_root.join("other-folders.txt")).unwrap_or_default().lines().map(PathBuf::from));
    for dir in &dirs {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for e in entries.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if n.ends_with(".sqlite") || n.ends_with(".sqlite-journal") || n.ends_with(".sqlite-wal") || n.ends_with(".sqlite-shm") {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        if dir != temp_root {
            let _ = std::fs::remove_dir(dir); // only if empty
        }
    }
}
