use std::env;
use std::fs;
use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "CellCAM";

#[derive(Clone, Debug)]
pub struct AppPaths {
    #[allow(dead_code)]
    pub bundle_dir: PathBuf,
    #[allow(dead_code)]
    pub exec_dir: PathBuf,
    pub config_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub default_docs_dir: PathBuf,
    pub workspace_dir: PathBuf,
    pub frontend_dist: PathBuf,
}

fn env_path(name: &str) -> Option<PathBuf> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn home_dir() -> PathBuf {
    env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn appdata_root() -> PathBuf {
    if let Some(override_dir) = env_path("CELLCAM_APPDATA_DIR") {
        return override_dir;
    }
    if cfg!(windows) {
        let base = env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir().join("AppData").join("Roaming"));
        return base.join(APP_NAME);
    }
    if cfg!(target_os = "macos") {
        return home_dir()
            .join("Library")
            .join("Application Support")
            .join(APP_NAME);
    }
    let xdg = env::var("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join(".config"));
    xdg.join(APP_NAME)
}

fn local_root() -> PathBuf {
    if cfg!(windows) {
        let base = env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir().join("AppData").join("Local"));
        return base.join(APP_NAME);
    }
    if cfg!(target_os = "macos") {
        return home_dir().join("Library").join("Logs").join(APP_NAME);
    }
    let xdg = env::var("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join(".local").join("state"));
    xdg.join(APP_NAME)
}

fn documents_dir() -> PathBuf {
    let docs = home_dir().join("Documents");
    if docs.is_dir() {
        docs.join(APP_NAME)
    } else {
        home_dir().join(APP_NAME)
    }
}

fn find_project_root(start: &Path) -> PathBuf {
    let mut cursor = start.to_path_buf();
    for _ in 0..6 {
        if cursor.join("frontend").is_dir() && cursor.join("Cargo.toml").is_file() {
            return cursor;
        }
        if !cursor.pop() {
            break;
        }
    }
    start.to_path_buf()
}

pub fn resolve_app_paths(workspace_override: Option<PathBuf>) -> AppPaths {
    let exec_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let cwd = env::current_dir().unwrap_or_else(|_| exec_dir.clone());
    let bundle_dir = env_path("CELLCAM_ROOT").unwrap_or_else(|| find_project_root(&cwd));
    let config_dir = env_path("CELLCAM_CONFIG_DIR").unwrap_or_else(|| appdata_root().join("config"));
    let logs_dir = env_path("CELLCAM_LOG_DIR").unwrap_or_else(|| local_root().join("logs"));
    let workspace_dir = workspace_override
        .or_else(|| env_path("TP_DATA_DIR"))
        .unwrap_or_else(|| bundle_dir.join("data"));
    let frontend_dist = [
        bundle_dir.join("frontend").join("dist"),
        exec_dir.join("frontend").join("dist"),
        exec_dir.join("dist"),
    ]
    .into_iter()
    .find(|p| p.join("index.html").is_file())
    .unwrap_or_else(|| bundle_dir.join("frontend").join("dist"));
    AppPaths {
        bundle_dir,
        exec_dir,
        config_dir,
        logs_dir,
        default_docs_dir: documents_dir(),
        workspace_dir,
        frontend_dist,
    }
}

pub fn ensure_standard_dirs(paths: &AppPaths) {
    let _ = fs::create_dir_all(&paths.config_dir);
    let _ = fs::create_dir_all(&paths.logs_dir);
    let _ = fs::create_dir_all(&paths.workspace_dir);
    let target = paths.config_dir.join("tool_profiles.json");
    let legacy = paths.workspace_dir.join("tool_profiles.json");
    if !target.is_file() && legacy.is_file() {
        let _ = fs::copy(legacy, target);
    }
}
