use chrono::Local;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const PROFILES_FILENAME: &str = "tool_profiles.json";
const MAX_PROFILES: usize = 100;

fn store_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PROFILES_FILENAME)
}

pub fn load_profiles(config_dir: &Path) -> Vec<Value> {
    fs::read_to_string(store_path(config_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

fn write_profiles(config_dir: &Path, profiles: &[Value]) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let path = store_path(config_dir);
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(profiles).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

fn slugify(name: &str) -> String {
    let slug: String = name
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' })
        .collect();
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "profile".into()
    } else {
        trimmed.chars().take(48).collect()
    }
}

fn validate(payload: &Value) -> Result<Value, String> {
    let name = payload.get("name").and_then(Value::as_str).unwrap_or("").trim();
    if name.is_empty() || name.len() > 64 {
        return Err("Profile name must be 1-64 characters.".into());
    }
    let frame = payload
        .get("frame")
        .and_then(Value::as_str)
        .unwrap_or("tool")
        .to_ascii_lowercase();
    if frame != "tool" && frame != "user" {
        return Err("Frame must be 'tool' or 'user'.".into());
    }
    let scope = payload
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("weld")
        .to_ascii_lowercase();
    if !matches!(scope.as_str(), "weld" | "all" | "custom") {
        return Err("Scope must be 'weld', 'all', or 'custom'.".into());
    }
    let profile_id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| slugify(name));
    if !profile_id
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        || profile_id.len() > 64
    {
        return Err("Invalid profile id.".into());
    }
    let mut entry = json!({
        "id": profile_id,
        "name": name,
        "frame": frame,
        "scope": scope,
        "updatedAt": Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    });
    for key in ["dx", "dy", "dz", "dw", "dp", "dr"] {
        let val = payload.get(key).and_then(Value::as_f64).unwrap_or(0.0);
        if !val.is_finite() {
            return Err(format!("Non-finite value for {key}."));
        }
        entry[key] = json!((val * 10000.0).round() / 10000.0);
    }
    Ok(entry)
}

pub fn upsert_profile(config_dir: &Path, payload: &Value) -> Result<Vec<Value>, String> {
    let entry = validate(payload)?;
    let mut profiles = load_profiles(config_dir);
    if let Some(existing) = profiles
        .iter_mut()
        .find(|item| item.get("id") == entry.get("id"))
    {
        *existing = entry;
    } else {
        if profiles.len() >= MAX_PROFILES {
            return Err("Maximum profile limit reached.".into());
        }
        profiles.push(entry);
    }
    write_profiles(config_dir, &profiles)?;
    Ok(profiles)
}

pub fn delete_profile(config_dir: &Path, profile_id: &str) -> Result<Vec<Value>, String> {
    let clean = profile_id.trim().to_ascii_lowercase();
    let mut profiles = load_profiles(config_dir);
    let before = profiles.len();
    profiles.retain(|item| item.get("id").and_then(Value::as_str) != Some(clean.as_str()));
    if profiles.len() == before {
        return Err("Profile not found.".into());
    }
    write_profiles(config_dir, &profiles)?;
    Ok(profiles)
}
