use base64::Engine;
use cellcam_engine::ccm::{validate_project, CCM_FORMAT, CCM_VERSION_V1, CCM_VERSION_V2};
use cellcam_engine::ir::CamDocument;
use cellcam_engine::session::CamSession;
use cellcam_engine::{EngineError, EngineResult};
use cellcam_plugin::PluginHost;
use chrono::Local;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

pub fn load_ccm_into_session(
    session: &mut CamSession,
    plugins: &PluginHost,
    filename: &str,
    data: &Value,
) -> EngineResult<Value> {
    let validated = validate_project(data)?;
    let version = validated
        .get("version")
        .and_then(Value::as_u64)
        .unwrap_or(CCM_VERSION_V1);
    if version == CCM_VERSION_V2 {
        let document: CamDocument = serde_json::from_value(
            validated
                .get("document")
                .cloned()
                .ok_or_else(|| EngineError::msg("v2 .ccm project requires document."))?,
        )
        .map_err(|err| EngineError::BadParams(err.to_string()))?;
        session.document = Some(document);
        plugins.after_open(session)?;
        return Ok(json!({ "filename": filename, "format": "ccm", "project": validated }));
    }
    open_v1(session, plugins, filename, &validated)
}

fn open_v1(
    session: &mut CamSession,
    plugins: &PluginHost,
    filename: &str,
    project: &Value,
) -> EngineResult<Value> {
    plugins.load_legacy_project(session, filename, project)?;
    if let Some(doc) = session.document.as_mut() {
        if let Some(workpiece) = project.get("workpiece") {
            if let Some(config) = workpiece.get("config") {
                if !config.is_null() {
                    doc.workpiece = serde_json::from_value(config.clone()).ok();
                    if let Some(wp) = doc.workpiece.as_mut() {
                        wp.embedded_base64 = workpiece
                            .get("embeddedBase64")
                            .and_then(Value::as_str)
                            .map(|s| s.to_string());
                    }
                }
            }
        }
        if let Some(viewport) = project.get("viewport") {
            if let Ok(vp) = serde_json::from_value(viewport.clone()) {
                doc.viewport = vp;
            }
        }
    }
    plugins.after_open(session)?;
    plugins.load_legacy_project(session, filename, project)?;
    Ok(json!({ "filename": filename, "format": "ccm", "project": project }))
}

pub fn document_to_ccm_v2(session: &CamSession) -> EngineResult<Value> {
    let doc = session.require_document()?;
    Ok(json!({
        "format": CCM_FORMAT,
        "version": CCM_VERSION_V2,
        "savedAt": Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        "machineId": doc.machine_id,
        "document": doc,
    }))
}

pub fn write_json_atomic(path: &Path, value: &Value) -> EngineResult<usize> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| EngineError::msg(err.to_string()))?;
    }
    let encoded = serde_json::to_vec_pretty(value).map_err(|err| EngineError::msg(err.to_string()))?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, &encoded).map_err(|err| EngineError::msg(err.to_string()))?;
    fs::rename(&tmp, path).map_err(|err| EngineError::msg(err.to_string()))?;
    Ok(encoded.len())
}

pub fn decode_base64(text: &str) -> EngineResult<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|_| EngineError::msg("Malformed base64 payload."))
}

pub fn encode_base64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}
