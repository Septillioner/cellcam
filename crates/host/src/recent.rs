use chrono::Local;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const RECENT_FILENAME: &str = "recent_files.json";
const MAX_RECENT_ITEMS: usize = 15;

fn store_path(config_dir: &Path) -> PathBuf {
    config_dir.join(RECENT_FILENAME)
}

fn file_id(real_path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(real_path.to_string_lossy().to_lowercase().as_bytes());
    format!("{:x}", hasher.finalize())[..16].to_string()
}

fn read_raw(config_dir: &Path) -> Value {
    let path = store_path(config_dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| json!({ "lastDir": "", "items": [] }))
}

fn write_raw(config_dir: &Path, payload: &Value) {
    let _ = fs::create_dir_all(config_dir);
    let path = store_path(config_dir);
    let tmp = path.with_extension("tmp");
    if fs::write(&tmp, serde_json::to_vec_pretty(payload).unwrap_or_default()).is_ok() {
        let _ = fs::rename(tmp, path);
    }
}

pub fn get_last_dir(config_dir: &Path) -> Option<PathBuf> {
    let raw = read_raw(config_dir);
    raw.get("lastDir")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

pub fn set_last_dir(config_dir: &Path, directory: &Path) {
    if !directory.is_dir() {
        return;
    }
    let mut raw = read_raw(config_dir);
    raw["lastDir"] = json!(directory.to_string_lossy());
    write_raw(config_dir, &raw);
}

pub fn record_recent_file(config_dir: &Path, file_path: &Path) {
    let real = fs::canonicalize(file_path).unwrap_or_else(|_| file_path.to_path_buf());
    let ext = real
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let entry = json!({
        "id": file_id(&real),
        "name": real.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        "format": ext,
        "path": real.to_string_lossy(),
        "folder": real.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or(""),
        "lastOpened": Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    });
    let mut raw = read_raw(config_dir);
    let mut items = raw
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    items.retain(|item| item.get("id") != entry.get("id"));
    items.insert(0, entry);
    items.truncate(MAX_RECENT_ITEMS);
    raw["items"] = json!(items);
    if let Some(parent) = real.parent() {
        raw["lastDir"] = json!(parent.to_string_lossy());
    }
    write_raw(config_dir, &raw);
}

pub fn list_recent_entries(config_dir: &Path) -> Vec<Value> {
    let raw = read_raw(config_dir);
    raw.get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|item| {
            let path = item.get("path")?.as_str()?;
            let ext = Path::new(path)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !matches!(ext.as_str(), "tp" | "ls" | "ccm" | "nc" | "gcode" | "tap" | "cnc" | "ngc") {
                return None;
            }
            Some(json!({
                "id": item.get("id").and_then(Value::as_str).unwrap_or(""),
                "name": item.get("name").and_then(Value::as_str).unwrap_or(""),
                "format": ext,
                "folder": item.get("folder").and_then(Value::as_str).unwrap_or(""),
                "lastOpened": item.get("lastOpened").and_then(Value::as_str).unwrap_or(""),
                "exists": Path::new(path).is_file(),
            }))
        })
        .collect()
}

pub fn resolve_recent_path(config_dir: &Path, recent_id: &str) -> Option<PathBuf> {
    let raw = read_raw(config_dir);
    raw.get("items")
        .and_then(Value::as_array)?
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(recent_id))
        .and_then(|item| item.get("path").and_then(Value::as_str))
        .map(PathBuf::from)
}

pub fn clear_recent_files(config_dir: &Path) {
    let mut raw = read_raw(config_dir);
    raw["items"] = json!([]);
    write_raw(config_dir, &raw);
}
