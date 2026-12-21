use crate::dialogs::{ask_open_file, ask_save_file};
use crate::paths::AppPaths;
use crate::profiles::{delete_profile, load_profiles, upsert_profile};
use crate::plugins::register_embedded;
use crate::project::{
    decode_base64, document_to_ccm_v2, encode_base64, load_ccm_into_session, write_json_atomic,
};
use crate::recent::{
    clear_recent_files, get_last_dir, list_recent_entries, record_recent_file, resolve_recent_path,
    set_last_dir,
};
use cellcam_engine::session::CamSession;
use cellcam_engine::EngineError;
use cellcam_plugin::PluginHost;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use uuid::Uuid;

const MAX_BODY_BYTES: usize = 50 * 1024 * 1024;

pub struct AppState {
    pub paths: AppPaths,
    pub session: CamSession,
    pub plugins: PluginHost,
    pub handles: HashMap<String, PathBuf>,
}

impl AppState {
    pub fn new(paths: AppPaths) -> Self {
        let mut session = CamSession::new();
        let mut plugins = PluginHost::new();
        register_embedded(&mut session, &mut plugins);
        Self {
            paths,
            session,
            plugins,
            handles: HashMap::new(),
        }
    }

    pub fn inspect(&self) -> Value {
        let mut payload = self.session.inspect();
        payload["plugins"] = self.plugins.inspect(&self.session);
        payload["formats"] = json!({
            "open": self.open_extensions(),
            "save": self.save_extensions(),
        });
        payload
    }

    fn open_extensions(&self) -> Vec<String> {
        let mut exts = vec!["ccm".to_string()];
        for manifest in self.plugins.manifests() {
            if !self.session.plugin_enabled(&manifest.id) {
                continue;
            }
            for entry in manifest.entries {
                if entry.kind == "importer" {
                    for ext in entry.extensions {
                        if !exts.contains(&ext) {
                            exts.push(ext);
                        }
                    }
                }
            }
        }
        exts
    }

    fn save_extensions(&self) -> Vec<String> {
        let mut exts = vec!["ccm".to_string()];
        for manifest in self.plugins.manifests() {
            if !self.session.plugin_enabled(&manifest.id) {
                continue;
            }
            for entry in manifest.entries {
                if entry.kind == "exporter" {
                    for ext in entry.extensions {
                        if !exts.contains(&ext) {
                            exts.push(ext);
                        }
                    }
                }
            }
        }
        exts
    }

    fn register_handle(&mut self, path: &Path) -> String {
        let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if let Some((id, _)) = self.handles.iter().find(|(_, existing)| *existing == &real) {
            return id.clone();
        }
        let id = Uuid::new_v4().simple().to_string()[..16].to_string();
        self.handles.insert(id.clone(), real);
        id
    }

    fn resolve_handle(&self, file_id: &str) -> Result<PathBuf, String> {
        self.handles
            .get(file_id)
            .cloned()
            .ok_or_else(|| "File session handle expired or invalid.".into())
    }
}

pub fn serve(state: Arc<Mutex<AppState>>, host: &str, port: u16) -> Result<(), String> {
    let server = Server::http(format!("{host}:{port}")).map_err(|err| err.to_string())?;
    println!("CellCAM listening on http://{host}:{port}");
    for request in server.incoming_requests() {
        let state = Arc::clone(&state);
        std::thread::spawn(move || {
            if let Err(err) = handle_request(state, request) {
                eprintln!("request error: {err}");
            }
        });
    }
    Ok(())
}

fn handle_request(state: Arc<Mutex<AppState>>, mut request: Request) -> Result<(), String> {
    let method = request.method().clone();
    let url = request.url().to_string();
    let (path, query) = split_url(&url);
    let loopback = is_loopback(request.remote_addr().map(|addr| addr.ip()));

    if method == Method::Get && (path == "/" || path == "/index.html" || path.starts_with("/assets/") || !path.starts_with("/api/"))
    {
        return serve_static(&state, request, &path);
    }

    let result = match (method, path.as_str()) {
        (Method::Get, "/api/health") => Ok(json!({ "status": "ok" })),
        (Method::Get, "/api/capabilities") => Ok(json!({
            "desktopMode": loopback,
            "recentFilesSupported": loopback,
            "configStore": "appdata",
        })),
        (Method::Get, "/api/commands") => with_state(&state, |app| {
            app.session
                .execute("engine.commands", &json!({}))
                .map_err(|e| e.to_string())
        }),
        (Method::Get, "/api/inspect") | (Method::Post, "/api/inspect") => {
            with_state(&state, |app| Ok(app.inspect()))
        }
        (Method::Post, "/api/execute") => {
            let body = read_json(&mut request)?;
            execute_command(&state, &body, loopback)
        }
        (Method::Get, "/api/recent-files") => {
            require_loopback(loopback)?;
            with_state(&state, |app| Ok(json!({ "items": list_recent_entries(&app.paths.config_dir) })))
        }
        (Method::Delete, "/api/recent-files") => {
            require_loopback(loopback)?;
            with_state(&state, |app| {
                clear_recent_files(&app.paths.config_dir);
                Ok(json!({ "items": [] }))
            })
        }
        (Method::Get, "/api/files") => with_state(&state, |app| Ok(json!({ "files": list_workspace(&app.paths.workspace_dir, &app.open_extensions()) }))),
        (Method::Get, "/api/file") => load_file_route(&state, &query, loopback),
        (Method::Get, "/api/tool-profiles") => with_state(&state, |app| {
            Ok(json!({ "profiles": load_profiles(&app.paths.config_dir) }))
        }),
        (Method::Post, "/api/tool-profiles") => {
            let body = read_json(&mut request)?;
            with_state(&state, |app| {
                upsert_profile(&app.paths.config_dir, &body).map(|profiles| json!({ "profiles": profiles }))
            })
        }
        (Method::Delete, "/api/tool-profiles") => {
            let id = query_value(&query, "id").unwrap_or_default();
            with_state(&state, |app| {
                delete_profile(&app.paths.config_dir, &id).map(|profiles| json!({ "profiles": profiles }))
            })
        }
        (Method::Post, "/api/parse-tp") => {
            let body = read_json(&mut request)?;
            parse_tp_route(&state, &body)
        }
        (Method::Post, "/api/dialog/open-program") => {
            require_loopback(loopback)?;
            let body = read_json_allow_empty(&mut request)?;
            open_program_dialog(&state, &body)
        }
        (Method::Post, "/api/dialog/open-workpiece") => {
            require_loopback(loopback)?;
            let body = read_json_allow_empty(&mut request)?;
            open_workpiece_dialog(&state, &body)
        }
        (Method::Post, "/api/open-recent") => {
            require_loopback(loopback)?;
            let body = read_json(&mut request)?;
            open_recent(&state, &body)
        }
        (Method::Post, "/api/dialog/save-tp") => {
            require_loopback(loopback)?;
            let body = read_json(&mut request)?;
            save_tp_dialog(&state, &body)
        }
        (Method::Post, "/api/dialog/save-ccm") => {
            require_loopback(loopback)?;
            let body = read_json(&mut request)?;
            save_ccm_dialog(&state, &body)
        }
        (Method::Post, "/api/dialog/export-ls") => {
            require_loopback(loopback)?;
            let body = read_json(&mut request)?;
            export_ls_dialog(&state, &body)
        }
        (Method::Post, "/api/export-tp") => {
            let body = read_json(&mut request)?;
            export_tp_route(&state, &body)
        }
        (Method::Post, "/api/save-tp") => {
            let body = read_json(&mut request)?;
            save_tp_route(&state, &body, loopback)
        }
        (Method::Post, "/api/save-ccm") => {
            let body = read_json(&mut request)?;
            save_ccm_route(&state, &body, loopback)
        }
        _ => Err("Not found.".into()),
    };

    match result {
        Ok(payload) => send_json(request, 200, payload),
        Err(err) if err == "Not found." => send_json(request, 404, json!({ "error": err })),
        Err(err) if err.contains("restricted") => send_json(request, 403, json!({ "error": err })),
        Err(err) if err.contains("already exists") => send_json(request, 409, json!({ "error": err })),
        Err(err) => send_json(request, 400, json!({ "error": err })),
    }
}

fn execute_command(state: &Arc<Mutex<AppState>>, body: &Value, loopback: bool) -> Result<Value, String> {
    let command = body
        .get("command")
        .or_else(|| body.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "command is required".to_string())?;
    let params = body.get("params").cloned().unwrap_or_else(|| json!({}));
    if command == "file.open" {
        return host_file_open(state, &params, loopback);
    }
    if command == "file.save" {
        return host_file_save(state, &params, loopback);
    }
    with_state(state, |app| {
        let result = if command == "engine.batch" {
            app.session.batch(
                params
                    .get("commands")
                    .and_then(Value::as_array)
                    .ok_or_else(|| "commands array is required".to_string())?,
            )
        } else {
            app.session.execute(command, &params)
        };
        result
            .map(|value| json!({ "ok": true, "result": value, "inspect": app.inspect() }))
            .map_err(|err| err.to_string())
    })
}

fn host_file_open(state: &Arc<Mutex<AppState>>, params: &Value, loopback: bool) -> Result<Value, String> {
    if let Some(b64) = params.get("base64").and_then(Value::as_str) {
        let filename = params
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or("program.TP");
        let bytes = decode_base64(b64).map_err(|e| e.to_string())?;
        return with_state(state, |app| {
            open_bytes(app, filename, &bytes, None)?;
            Ok(json!({ "ok": true, "inspect": app.inspect() }))
        });
    }
    if let Some(text) = params.get("text").and_then(Value::as_str) {
        let filename = params
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or("program.LS");
        return with_state(state, |app| {
            open_bytes(app, filename, text.as_bytes(), None)?;
            Ok(json!({ "ok": true, "inspect": app.inspect() }))
        });
    }
    if let Some(project) = params.get("project") {
        let filename = params
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or("project.ccm");
        return with_state(state, |app| {
            load_ccm_into_session(&mut app.session, &app.plugins, filename, project).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "inspect": app.inspect() }))
        });
    }
    let path = if let Some(file_id) = params.get("fileId").and_then(Value::as_str) {
        require_loopback(loopback)?;
        with_state(state, |app| app.resolve_handle(file_id))?
    } else if let Some(name) = params.get("name").and_then(Value::as_str) {
        with_state(state, |app| resolve_workspace_file(&app.paths.workspace_dir, name))?
    } else {
        return Err("file.open needs fileId, name, base64, text, or project".into());
    };
    with_state(state, |app| {
        open_path(app, &path, loopback)?;
        Ok(json!({ "ok": true, "inspect": app.inspect() }))
    })
}

fn host_file_save(state: &Arc<Mutex<AppState>>, params: &Value, loopback: bool) -> Result<Value, String> {
    let ext = params
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or("ccm")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    with_state(state, |app| {
        let bytes = export_session(app, &ext)?;
        if params.get("download").and_then(Value::as_bool).unwrap_or(false) {
            return Ok(json!({
                "ok": true,
                "base64": encode_base64(&bytes),
                "size": bytes.len(),
            }));
        }
        let path = if let Some(file_id) = params.get("fileId").and_then(Value::as_str) {
            require_loopback(loopback)?;
            app.resolve_handle(file_id)?
        } else if let Some(name) = params.get("name").and_then(Value::as_str) {
            resolve_workspace_file(&app.paths.workspace_dir, name)?
        } else {
            return Err("file.save needs fileId or name".into());
        };
        write_bytes_atomic(&path, &bytes)?;
        Ok(json!({ "ok": true, "size": bytes.len(), "inspect": app.inspect() }))
    })
}

fn open_bytes(app: &mut AppState, filename: &str, bytes: &[u8], path: Option<&Path>) -> Result<Value, String> {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "ccm" {
        let data: Value = serde_json::from_slice(bytes).map_err(|_| "Malformed .ccm project file.".to_string())?;
        let payload = load_ccm_into_session(&mut app.session, &app.plugins, filename, &data).map_err(|e| e.to_string())?;
        if let Some(path) = path {
            let file_id = app.register_handle(path);
            record_recent_file(&app.paths.config_dir, path);
            if let Some(doc) = app.session.document.as_mut() {
                doc.source.file_id = Some(file_id);
            }
        }
        return Ok(payload);
    }
    if !app.open_extensions().iter().any(|item| item == &ext) {
        return Err("Unsupported file extension.".into());
    }
    if app.session.document.is_none() {
        return Err("Open a project before loading a program.".into());
    }
    let plugin = app
        .plugins
        .importer_for(&app.session, &ext)
        .ok_or_else(|| "No importer is available for this format.".to_string())?;
    plugin
        .import_bytes(&mut app.session, filename, &ext, bytes)
        .map_err(|e| e.to_string())?;
    app.plugins.after_open(&mut app.session).map_err(|e| e.to_string())?;
    if let Some(path) = path {
        let file_id = app.register_handle(path);
        record_recent_file(&app.paths.config_dir, path);
        if let Some(doc) = app.session.document.as_mut() {
            doc.source.file_id = Some(file_id.clone());
        }
        return Ok(json!({ "fileId": file_id }));
    }
    Ok(json!({}))
}

fn open_path(app: &mut AppState, path: &Path, loopback: bool) -> Result<Value, String> {
    let bytes = fs::read(path).map_err(|_| "File not found.".to_string())?;
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("program")
        .to_string();
    let payload = open_bytes(app, &filename, &bytes, Some(path))?;
    let mut response = loaded_payload(app, path, loopback)?;
    if let Some(file_id) = payload.get("fileId") {
        response["fileId"] = file_id.clone();
    }
    Ok(response)
}

fn loaded_payload(app: &AppState, path: &Path, loopback: bool) -> Result<Value, String> {
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("program")
        .to_string();
    let folder = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let inspect = app.inspect();
    let contribution = first_program_contribution(&inspect);
    let format = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut payload = json!({
        "filename": filename,
        "folder": folder,
        "format": format,
        "cancelled": false,
        "inspect": inspect,
    });
    if format == "ccm" {
        payload["project"] = document_to_ccm_v2(&app.session).unwrap_or(json!({}));
        payload["format"] = json!("ccm");
    } else {
        payload["program"] = contribution.get("program").cloned().unwrap_or(Value::Null);
        payload["text"] = contribution.get("text").cloned().unwrap_or(json!(""));
        payload["rawBase64"] = contribution.get("rawBase64").cloned().unwrap_or(Value::Null);
    }
    if loopback {
        if let Some(file_id) = app.session.document.as_ref().and_then(|d| d.source.file_id.clone()) {
            payload["fileId"] = json!(file_id);
        }
    }
    Ok(payload)
}

fn export_session(app: &AppState, ext: &str) -> Result<Vec<u8>, String> {
    if ext == "ccm" {
        let project = document_to_ccm_v2(&app.session).map_err(|e| e.to_string())?;
        return serde_json::to_vec_pretty(&project).map_err(|e| e.to_string());
    }
    let plugin = app
        .plugins
        .exporter_for(&app.session, ext)
        .ok_or_else(|| "No exporter is available for this format.".to_string())?;
    plugin
        .export_bytes(&app.session, ext)
        .map_err(|e| e.to_string())
}

fn load_file_route(state: &Arc<Mutex<AppState>>, query: &str, loopback: bool) -> Result<Value, String> {
    if let Some(file_id) = query_value(query, "fileId") {
        require_loopback(loopback)?;
        return with_state(state, |app| {
            let path = app.resolve_handle(&file_id)?;
            open_path(app, &path, loopback)
        });
    }
    let name = query_value(query, "name").ok_or_else(|| "Missing file name.".to_string())?;
    with_state(state, |app| {
        let path = resolve_workspace_file(&app.paths.workspace_dir, &name)?;
        open_path(app, &path, loopback)
    })
}

fn parse_tp_route(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    let filename = body
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("program.TP");
    let raw = body
        .get("base64")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing base64 payload.".to_string())?;
    let bytes = decode_base64(raw).map_err(|e| e.to_string())?;
    with_state(state, |app| {
        open_bytes(app, filename, &bytes, None)?;
        let inspect = app.inspect();
        Ok(json!({
            "filename": filename,
            "format": "tp",
            "program": first_program_contribution(&inspect).get("program").cloned().unwrap_or(Value::Null),
        }))
    })
}

fn open_program_dialog(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    let init_dir = dialog_initial_dir(state, body, false)?;
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or("program");
    let filters = with_state(state, |app| Ok(open_dialog_filters(app, kind)))?;
    let title = if kind == "project" {
        "Open CellCAM Project"
    } else {
        "Load Robot Program"
    };
    let selected = ask_open_file(title, &filters, &init_dir);
    let Some(path) = selected else {
        return Ok(json!({ "cancelled": true }));
    };
    with_state(state, |app| open_path(app, &path, true))
}

fn open_workpiece_dialog(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    let init_dir = dialog_initial_dir(state, body, false)?;
    let selected = ask_open_file(
        "Load CAD Workpiece",
        &[("3D Mesh Files".into(), vec!["stl".into(), "STL".into(), "obj".into(), "OBJ".into()])],
        &init_dir,
    );
    let Some(path) = selected else {
        return Ok(json!({ "cancelled": true }));
    };
    let raw = fs::read(&path).map_err(|_| "Workpiece file not found.".to_string())?;
    if raw.len() > MAX_BODY_BYTES {
        return Err("Workpiece file exceeds size limit.".into());
    }
    with_state(state, |app| {
        set_last_dir(&app.paths.config_dir, path.parent().unwrap_or(Path::new(".")));
        Ok(json!({
            "cancelled": false,
            "filename": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "format": path.extension().and_then(|e| e.to_str()).unwrap_or("stl").to_ascii_lowercase(),
            "base64": encode_base64(&raw),
        }))
    })
}

fn open_recent(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    with_state(state, |app| {
        let path = resolve_recent_path(&app.paths.config_dir, id)
            .ok_or_else(|| "Recent file no longer exists on disk.".to_string())?;
        if !path.is_file() {
            return Err("Recent file no longer exists on disk.".into());
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "ccm" && app.session.document.is_none() {
            return Err("Open a project before loading a program.".into());
        }
        open_path(app, &path, true)
    })
}

fn save_tp_dialog(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    apply_legacy_edits(state, body)?;
    let init_name = body
        .get("suggestedName")
        .and_then(Value::as_str)
        .unwrap_or("program.TP");
    let init_dir = dialog_initial_dir(state, body, true)?;
    let selected = ask_save_file(
        "Save Program",
        init_name,
        &save_dialog_filters_for(state, "tp")?,
        &init_dir,
    );
    let Some(path) = selected else {
        return Ok(json!({ "cancelled": true }));
    };
    with_state(state, |app| write_tp(app, &path, true))
}

fn save_ccm_dialog(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    if let Some(project) = body.get("project") {
        with_state(state, |app| {
            load_ccm_into_session(&mut app.session, &app.plugins, "project.ccm", project).map_err(|e| e.to_string())?;
            Ok(())
        })?;
    }
    let init_name = body
        .get("suggestedName")
        .and_then(Value::as_str)
        .unwrap_or("project.ccm");
    let init_dir = dialog_initial_dir(state, body, true)?;
    let selected = ask_save_file(
        "Save CellCAM Project (.ccm)",
        init_name,
        &[("CellCAM Project (.ccm)".into(), vec!["ccm".into()])],
        &init_dir,
    );
    let Some(path) = selected else {
        return Ok(json!({ "cancelled": true }));
    };
    with_state(state, |app| write_ccm(app, &path, true))
}

fn export_ls_dialog(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    let init_name = body
        .get("suggestedName")
        .and_then(Value::as_str)
        .unwrap_or("PROGRAM.LS");
    let init_dir = dialog_initial_dir(state, body, true)?;
    let selected = ask_save_file(
        "Export Program",
        init_name,
        &save_dialog_filters_for(state, "ls")?,
        &init_dir,
    );
    let Some(path) = selected else {
        return Ok(json!({ "cancelled": true }));
    };
    with_state(state, |app| {
        let bytes = if let Some(text) = body.get("lsText").and_then(Value::as_str) {
            text.as_bytes().to_vec()
        } else {
            export_session(app, "ls")?
        };
        write_bytes_atomic(&path, &bytes)?;
        set_last_dir(&app.paths.config_dir, path.parent().unwrap_or(Path::new(".")));
        Ok(json!({
            "cancelled": false,
            "filename": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "folder": path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or(""),
            "size": bytes.len(),
        }))
    })
}

fn export_tp_route(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<Value, String> {
    apply_legacy_edits(state, body)?;
    with_state(state, |app| {
        let bytes = export_session(app, "tp")?;
        let name = body
            .get("targetName")
            .and_then(Value::as_str)
            .unwrap_or("PROGRAM.TP");
        Ok(json!({
            "filename": name,
            "size": bytes.len(),
            "base64": encode_base64(&bytes),
        }))
    })
}

fn save_tp_route(state: &Arc<Mutex<AppState>>, body: &Value, loopback: bool) -> Result<Value, String> {
    apply_legacy_edits(state, body)?;
    with_state(state, |app| {
        let path = if let Some(file_id) = body.get("targetFileId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            require_loopback(loopback)?;
            app.resolve_handle(file_id)?
        } else {
            let name = body.get("targetName").and_then(Value::as_str).unwrap_or("");
            let path = resolve_workspace_file(&app.paths.workspace_dir, name)?;
            if path.exists() && !body.get("overwrite").and_then(Value::as_bool).unwrap_or(false) {
                return Err("Target file already exists.".into());
            }
            path
        };
        write_tp(app, &path, loopback)
    })
}

fn save_ccm_route(state: &Arc<Mutex<AppState>>, body: &Value, loopback: bool) -> Result<Value, String> {
    if let Some(project) = body.get("project") {
        with_state(state, |app| {
            load_ccm_into_session(&mut app.session, &app.plugins, "project.ccm", project).map_err(|e| e.to_string())?;
            Ok(())
        })?;
    }
    with_state(state, |app| {
        let path = if let Some(file_id) = body.get("targetFileId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            require_loopback(loopback)?;
            app.resolve_handle(file_id)?
        } else {
            let name = body.get("targetName").and_then(Value::as_str).unwrap_or("");
            let path = resolve_workspace_file(&app.paths.workspace_dir, name)?;
            if path.exists() && !body.get("overwrite").and_then(Value::as_bool).unwrap_or(false) {
                return Err("Target .ccm file already exists.".into());
            }
            path
        };
        write_ccm(app, &path, loopback)
    })
}

fn apply_legacy_edits(state: &Arc<Mutex<AppState>>, body: &Value) -> Result<(), String> {
    if body.get("edits").is_none() {
        return Ok(());
    }
    with_state(state, |app| {
        app.plugins
            .apply_legacy_save(&mut app.session, body)
            .map_err(|e| e.to_string())
    })
}

fn first_program_contribution(inspect: &Value) -> Value {
    inspect
        .pointer("/plugins/contributions")
        .and_then(Value::as_object)
        .and_then(|map| {
            map.values()
                .find(|item| {
                    item.get("program").is_some_and(|program| !program.is_null())
                        || item.get("rawBase64").is_some_and(|raw| !raw.is_null())
                })
                .cloned()
        })
        .unwrap_or(json!({}))
}

fn open_dialog_filters(app: &AppState, kind: &str) -> Vec<(String, Vec<String>)> {
    if kind == "project" {
        return vec![("CellCAM Project (.ccm)".into(), vec!["ccm".into()])];
    }
    let program_exts: Vec<String> = app
        .open_extensions()
        .into_iter()
        .filter(|ext| ext != "ccm")
        .collect();
    let mut filters = vec![("Programs".into(), program_exts)];
    filters.extend(app.plugins.dialog_filters(&app.session, "importer"));
    filters
}

fn save_dialog_filters_for(state: &Arc<Mutex<AppState>>, ext: &str) -> Result<Vec<(String, Vec<String>)>, String> {
    with_state(state, |app| {
        let mut filters = app.plugins.dialog_filters(&app.session, "exporter");
        if filters.is_empty() {
            filters.push((ext.to_ascii_uppercase(), vec![ext.to_string()]));
        }
        Ok(filters)
    })
}

fn write_tp(app: &mut AppState, path: &Path, loopback: bool) -> Result<Value, String> {
    let bytes = export_session(app, "tp")?;
    write_bytes_atomic(path, &bytes)?;
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("program.TP");
    open_bytes(app, filename, &bytes, Some(path))?;
    let mut payload = loaded_payload(app, path, loopback)?;
    payload["size"] = json!(bytes.len());
    payload["cancelled"] = json!(false);
    Ok(payload)
}

fn write_ccm(app: &mut AppState, path: &Path, loopback: bool) -> Result<Value, String> {
    let project = document_to_ccm_v2(&app.session).map_err(|e| e.to_string())?;
    let size = write_json_atomic(path, &project).map_err(|e| e.to_string())?;
    let file_id = if loopback {
        Some(app.register_handle(path))
    } else {
        None
    };
    if loopback {
        record_recent_file(&app.paths.config_dir, path);
    }
    Ok(json!({
        "cancelled": false,
        "fileId": file_id,
        "filename": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        "folder": path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or(""),
        "size": size,
        "project": project,
    }))
}

fn dialog_initial_dir(state: &Arc<Mutex<AppState>>, body: &Value, create_docs: bool) -> Result<PathBuf, String> {
    with_state(state, |app| {
        if let Some(file_id) = body.get("currentFileId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if let Ok(path) = app.resolve_handle(file_id) {
                if let Some(parent) = path.parent() {
                    if parent.is_dir() {
                        return Ok(parent.to_path_buf());
                    }
                }
            }
        }
        if let Some(last) = get_last_dir(&app.paths.config_dir) {
            return Ok(last);
        }
        if create_docs {
            let _ = fs::create_dir_all(&app.paths.default_docs_dir);
        }
        if app.paths.default_docs_dir.is_dir() {
            return Ok(app.paths.default_docs_dir.clone());
        }
        Ok(app.paths.workspace_dir.clone())
    })
}

fn list_workspace(dir: &Path, allowed: &[String]) -> Vec<Value> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return files;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !allowed.iter().any(|item| item == &ext) {
            continue;
        }
        let meta = entry.metadata().ok();
        files.push(json!({
            "name": name,
            "format": ext,
            "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
            "modified": "",
        }));
    }
    files.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    files
}

fn resolve_workspace_file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err("Invalid filename.".into());
    }
    Ok(dir.join(name))
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

fn serve_static(state: &Arc<Mutex<AppState>>, request: Request, path: &str) -> Result<(), String> {
    let dist = with_state(state, |app| Ok(app.paths.frontend_dist.clone()))?;
    let rel = if path == "/" || path == "/index.html" {
        "index.html"
    } else {
        path.trim_start_matches('/')
    };
    if rel.contains("..") {
        return send_json(request, 404, json!({ "error": "Not found." }));
    }
    let file_path = dist.join(rel);
    if !file_path.is_file() {
        if path.starts_with("/api/") {
            return send_json(request, 404, json!({ "error": "Not found." }));
        }
        let index = dist.join("index.html");
        if index.is_file() {
            let bytes = fs::read(index).map_err(|e| e.to_string())?;
            return send_bytes(request, 200, "text/html; charset=utf-8", bytes);
        }
        return send_json(request, 404, json!({ "error": "Frontend build not found." }));
    }
    let bytes = fs::read(&file_path).map_err(|e| e.to_string())?;
    send_bytes(request, 200, mime_for(&file_path), bytes)
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "js" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "html" => "text/html; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn read_json(request: &mut Request) -> Result<Value, String> {
    read_json_inner(request, false)
}

fn read_json_allow_empty(request: &mut Request) -> Result<Value, String> {
    read_json_inner(request, true)
}

fn read_json_inner(request: &mut Request, allow_empty: bool) -> Result<Value, String> {
    let mut raw = Vec::new();
    request
        .as_reader()
        .take(MAX_BODY_BYTES as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.is_empty() && allow_empty {
        return Ok(json!({}));
    }
    if raw.len() > MAX_BODY_BYTES {
        return Err("Request payload size out of bounds.".into());
    }
    serde_json::from_slice(&raw).map_err(|_| "Invalid JSON payload.".into())
}

fn send_json(request: Request, status: u16, payload: Value) -> Result<(), String> {
    let body = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
    send_bytes(request, status, "application/json; charset=utf-8", body)
}

fn send_bytes(request: Request, status: u16, content_type: &str, body: Vec<u8>) -> Result<(), String> {
    let response = Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(Header::from_bytes("Content-Type", content_type).unwrap())
        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap());
    request.respond(response).map_err(|e| e.to_string())
}

fn with_state<T>(state: &Arc<Mutex<AppState>>, f: impl FnOnce(&mut AppState) -> Result<T, String>) -> Result<T, String> {
    let mut guard = state.lock().map_err(|_| "session lock poisoned".to_string())?;
    f(&mut guard)
}

fn split_url(url: &str) -> (String, String) {
    match url.split_once('?') {
        Some((path, query)) => (path.to_string(), query.to_string()),
        None => (url.to_string(), String::new()),
    }
}

fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            Some(urlencoding_decode(v))
        } else {
            None
        }
    })
}

fn urlencoding_decode(value: &str) -> String {
    let mut out = String::new();
    let bytes = value.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&value[i + 1..i + 3], 16) {
                out.push(hex as char);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { ' ' } else { bytes[i] as char });
        i += 1;
    }
    out
}

fn is_loopback(ip: Option<IpAddr>) -> bool {
    matches!(ip, Some(IpAddr::V4(v4)) if v4.is_loopback())
        || matches!(ip, Some(IpAddr::V6(v6)) if v6.is_loopback())
}

fn require_loopback(loopback: bool) -> Result<(), String> {
    if loopback {
        Ok(())
    } else {
        Err("Desktop file access is restricted to local connections.".into())
    }
}

#[allow(dead_code)]
fn engine_error(err: EngineError) -> String {
    err.to_string()
}
