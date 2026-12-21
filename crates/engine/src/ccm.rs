use serde_json::Value;

use crate::error::{EngineError, EngineResult};

pub const CCM_FORMAT: &str = "cellcam-project";
pub const CCM_VERSION_V1: u64 = 1;
pub const CCM_VERSION_V2: u64 = 2;

pub fn validate_project(data: &Value) -> EngineResult<Value> {
    let obj = data
        .as_object()
        .ok_or_else(|| EngineError::msg("Project payload must be a JSON object."))?;
    let format = obj
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or(CCM_FORMAT);
    let version = obj.get("version").and_then(Value::as_u64).unwrap_or(CCM_VERSION_V1);
    if format != CCM_FORMAT || (version != CCM_VERSION_V1 && version != CCM_VERSION_V2) {
        return Err(EngineError::msg("Unsupported .ccm format or version."));
    }
    if version == CCM_VERSION_V1 {
        return Ok(data.clone());
    }
    validate_v2(data)
}

fn validate_v2(data: &Value) -> EngineResult<Value> {
    if data.get("machineId").and_then(Value::as_str).unwrap_or("").is_empty() {
        return Err(EngineError::msg("v2 .ccm project requires machineId."));
    }
    if data.get("document").and_then(Value::as_object).is_none() {
        return Err(EngineError::msg("v2 .ccm project requires document."));
    }
    Ok(data.clone())
}
