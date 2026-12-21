mod dialogs;
mod http;
mod paths;
mod plugins;
mod profiles;
mod project;
mod recent;

use crate::http::{serve, AppState};
use crate::paths::{ensure_standard_dirs, resolve_app_paths};
use std::env;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

fn parse_args() -> (String, u16, Option<PathBuf>, bool, bool) {
    let mut host = env::var("TP_HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let mut port = env::var("TP_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8888);
    let mut dir = None;
    let mut open_browser = false;
    let mut no_browser = false;
    let args: Vec<String> = env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--host" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    host = val.clone();
                }
            }
            "--port" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    port = val.parse().unwrap_or(port);
                }
            }
            "--dir" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    dir = Some(PathBuf::from(val));
                }
            }
            "--open-browser" => open_browser = true,
            "--no-browser" => no_browser = true,
            _ => {}
        }
        i += 1;
    }
    (host, port, dir, open_browser, no_browser)
}

fn launch_desktop_window(url: &str) {
    let candidates = if cfg!(windows) {
        vec!["msedge", "chrome"]
    } else if cfg!(target_os = "macos") {
        vec!["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    } else {
        vec!["microsoft-edge", "google-chrome", "chromium"]
    };
    for candidate in candidates {
        if Command::new(candidate).arg(format!("--app={url}")).spawn().is_ok() {
            return;
        }
    }
    let _ = if cfg!(target_os = "macos") {
        Command::new("open").arg(url).spawn()
    } else if cfg!(windows) {
        Command::new("cmd").args(["/C", "start", url]).spawn()
    } else {
        Command::new("xdg-open").arg(url).spawn()
    };
}

fn main() {
    let (host, port, dir, open_browser, no_browser) = parse_args();
    let paths = resolve_app_paths(dir);
    ensure_standard_dirs(&paths);
    let _ = std::fs::create_dir_all(&paths.logs_dir);
    let state = Arc::new(Mutex::new(AppState::new(paths)));
    if !no_browser && open_browser {
        let url_host = if host == "0.0.0.0" || host == "::" { "localhost" } else { host.as_str() };
        let url = format!("http://{url_host}:{port}");
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            launch_desktop_window(&url);
        });
    }
    if let Err(err) = serve(state, &host, port) {
        eprintln!("Failed to start CellCAM: {err}");
        std::process::exit(1);
    }
}
