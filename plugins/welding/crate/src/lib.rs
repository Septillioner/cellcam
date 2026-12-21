pub mod compensate;
pub mod geometry;

use cellcam_engine::command::CommandSpec;
use cellcam_engine::session::CamSession;
use cellcam_engine::{EngineError, EngineResult};
use cellcam_fanuc::{active_native_program, real_program, remap_document};
use cellcam_plugin::{Plugin, PluginManifest};
use serde_json::{json, Value};

use crate::compensate::{default_welding_state, seed_custom_points};
use crate::geometry::{
    compute_torch_angles_for_datum, evaluate_weld_datum, extract_auto_weld_datums, VirtualWeldDatum,
    DEFAULT_COLORS, DEFAULT_PLANE_SCALE,
};

pub const PLUGIN_ID: &str = "welding";

pub struct WeldingPlugin {
    manifest: PluginManifest,
}

impl WeldingPlugin {
    pub fn new() -> Self {
        let manifest: PluginManifest =
            serde_json::from_str(include_str!("../../plugin.json")).expect("welding plugin.json");
        Self { manifest }
    }
}

impl Default for WeldingPlugin {
    fn default() -> Self {
        Self::new()
    }
}

fn welding_state(session: &CamSession) -> Value {
    session
        .document
        .as_ref()
        .and_then(|doc| doc.plugin_data.get(PLUGIN_ID).cloned())
        .unwrap_or_else(default_welding_state)
}

fn write_welding_state(session: &mut CamSession, state: Value) -> EngineResult<()> {
    let doc = session.require_document_mut()?;
    doc.plugin_data.insert(PLUGIN_ID.into(), state);
    remap_document(doc);
    Ok(())
}

pub fn seed_after_open(session: &mut CamSession) -> EngineResult<()> {
    if !session.plugin_enabled(PLUGIN_ID) {
        return Ok(());
    }
    let Some(doc) = session.document.as_ref() else {
        return Ok(());
    };
    let Some(program) = real_program(doc) else {
        return Ok(());
    };
    let mut state = default_welding_state();
    let datums = extract_auto_weld_datums(&program, "Kaynak");
    state["customToolPointIds"] = seed_custom_points(&program);
    state["selectedDatumId"] = datums
        .first()
        .map(|d| json!(d.id.clone()))
        .unwrap_or(Value::Null);
    state["datums"] = serde_json::to_value(&datums).unwrap_or(json!([]));
    write_welding_state(session, state)
}

impl Plugin for WeldingPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn register(&self, session: &mut CamSession) {
        session.registry.register(
            CommandSpec::new("welding.tool.set", "Set Tool Offset", |session, params| {
                session.require_document()?;
                let mut state = welding_state(session);
                if let Some(offset) = params.get("offset") {
                    state["toolOffset"] = offset.clone();
                } else {
                    let mut offset = state.get("toolOffset").cloned().unwrap_or(json!({}));
                    for key in ["frame", "dx", "dy", "dz", "dw", "dp", "dr"] {
                        if let Some(val) = params.get(key) {
                            offset[key] = val.clone();
                        }
                    }
                    state["toolOffset"] = offset;
                }
                if let Some(scope) = params.get("scope") {
                    state["toolScope"] = scope.clone();
                }
                write_welding_state(session, state)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.custom.toggle", "Toggle Custom Point", |session, params| {
                let pos_id = params
                    .get("posId")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("posId is required".into()))?;
                let checked = params.get("checked").and_then(Value::as_bool).unwrap_or(true);
                session.require_document()?;
                let mut state = welding_state(session);
                state["customToolPointIds"][pos_id.to_string()] = json!(checked);
                write_welding_state(session, state)?;
                Ok(json!({ "posId": pos_id, "checked": checked }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.datum.regenerate", "Regenerate Datums", |session, _| {
                let program = {
                    let doc = session.require_document()?;
                    active_native_program(doc).ok_or_else(|| EngineError::msg("no program loaded"))?
                };
                let mut state = welding_state(session);
                let manuals: Vec<VirtualWeldDatum> = serde_json::from_value(
                    state.get("datums").cloned().unwrap_or(json!([])),
                )
                .unwrap_or_default();
                let manuals: Vec<_> = manuals.into_iter().filter(|d| d.source == "manual").collect();
                let mut datums = extract_auto_weld_datums(&program, "Kaynak");
                datums.extend(manuals);
                state["selectedDatumId"] = datums
                    .first()
                    .map(|d| json!(d.id.clone()))
                    .unwrap_or(Value::Null);
                state["datums"] = serde_json::to_value(datums).unwrap_or(json!([]));
                write_welding_state(session, state)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.datum.create", "Create Datum", |session, params| {
                let mut state = welding_state(session);
                let mut datums: Vec<VirtualWeldDatum> =
                    serde_json::from_value(state.get("datums").cloned().unwrap_or(json!([])))
                        .unwrap_or_default();
                let name = params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Manual")
                    .to_string();
                let point_ids = params
                    .get("pointIds")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(Value::as_u64).map(|v| v as u32).collect())
                    .unwrap_or_default();
                let datum = VirtualWeldDatum {
                    id: format!("manual-{}", datums.len() + 1),
                    name,
                    source: "manual".into(),
                    point_ids,
                    center_mode: "auto".into(),
                    visible: true,
                    show_plane: true,
                    show_center: true,
                    show_circle: true,
                    plane_scale: DEFAULT_PLANE_SCALE,
                    color: DEFAULT_COLORS[datums.len() % DEFAULT_COLORS.len()].into(),
                };
                state["selectedDatumId"] = json!(datum.id.clone());
                datums.push(datum);
                state["datums"] = serde_json::to_value(datums).unwrap_or(json!([]));
                write_welding_state(session, state)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.datum.update", "Update Datum", |session, params| {
                let id = params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("id is required".into()))?;
                let patch = params.get("patch").cloned().unwrap_or(json!({}));
                let mut state = welding_state(session);
                let mut datums: Vec<Value> = serde_json::from_value(
                    state.get("datums").cloned().unwrap_or(json!([])),
                )
                .unwrap_or_default();
                if let Some(datum) = datums.iter_mut().find(|d| d.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let Some(obj) = datum.as_object_mut() {
                        if let Some(patch_obj) = patch.as_object() {
                            for (k, v) in patch_obj {
                                obj.insert(k.clone(), v.clone());
                            }
                        }
                    }
                }
                state["datums"] = json!(datums);
                write_welding_state(session, state)?;
                Ok(json!({ "id": id }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.datum.delete", "Delete Datum", |session, params| {
                let id = params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("id is required".into()))?;
                let mut state = welding_state(session);
                let datums: Vec<Value> = serde_json::from_value(
                    state.get("datums").cloned().unwrap_or(json!([])),
                )
                .unwrap_or_default();
                let remaining: Vec<_> = datums
                    .into_iter()
                    .filter(|d| d.get("id").and_then(Value::as_str) != Some(id))
                    .collect();
                state["selectedDatumId"] = remaining
                    .first()
                    .and_then(|d| d.get("id").cloned())
                    .unwrap_or(Value::Null);
                state["datums"] = json!(remaining);
                write_welding_state(session, state)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.orient.apply", "Apply Datum Orientation", |session, params| {
                let datum_id = params
                    .get("datumId")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("datumId is required".into()))?;
                let work = params.get("workAngleDeg").and_then(Value::as_f64).unwrap_or(0.0);
                let travel = params.get("travelAngleDeg").and_then(Value::as_f64).unwrap_or(0.0);
                let roll = params.get("rollDeg").and_then(Value::as_f64).unwrap_or(0.0);
                let target = params.get("target").and_then(Value::as_str).unwrap_or("weld");
                let selected = params.get("selectedPosId").and_then(Value::as_u64).map(|v| v as u32);
                let mut program = {
                    let doc = session.require_document()?;
                    active_native_program(doc).ok_or_else(|| EngineError::msg("no program loaded"))?
                };
                let state = welding_state(session);
                let datums: Vec<VirtualWeldDatum> =
                    serde_json::from_value(state.get("datums").cloned().unwrap_or(json!([])))
                        .unwrap_or_default();
                let datum = datums
                    .iter()
                    .find(|d| d.id == datum_id)
                    .ok_or_else(|| EngineError::msg("datum not found"))?;
                let evaluated = evaluate_weld_datum(datum, Some(&program));
                let ids: Vec<u32> = if target == "selected" {
                    selected.into_iter().collect()
                } else {
                    datum.point_ids.clone()
                };
                for pid in ids {
                    if let Some(pos) = program.positions.get_mut(&pid.to_string()) {
                        if pos.get("kind").and_then(Value::as_str) != Some("cartesian") {
                            continue;
                        }
                        let (w, p, r) =
                            compute_torch_angles_for_datum(pos, &evaluated, work, travel, roll);
                        pos["w"] = json!(w);
                        pos["p"] = json!(p);
                        pos["r"] = json!(r);
                    }
                }
                let doc = session.require_document_mut()?;
                cellcam_fanuc::store_real_program(doc, &program);
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("welding.center.origin", "Center Weld To Origin", |session, params| {
                let datum_id = params.get("datumId").and_then(Value::as_str);
                let program = {
                    let doc = session.require_document()?;
                    real_program(doc).ok_or_else(|| EngineError::msg("no program loaded"))?
                };
                let mut state = welding_state(session);
                let datums: Vec<VirtualWeldDatum> =
                    serde_json::from_value(state.get("datums").cloned().unwrap_or(json!([])))
                        .unwrap_or_default();
                let datum = datum_id
                    .and_then(|id| datums.iter().find(|d| d.id == id))
                    .or_else(|| datums.first())
                    .ok_or_else(|| EngineError::msg("no datum available"))?;
                let evaluated = evaluate_weld_datum(datum, Some(&program));
                if !evaluated.valid {
                    return Err(EngineError::msg("datum is not valid"));
                }
                state["toolOffset"] = json!({
                    "frame": "user",
                    "dx": -evaluated.center.x,
                    "dy": -evaluated.center.y,
                    "dz": -evaluated.center.z,
                    "dw": 0.0,
                    "dp": 0.0,
                    "dr": 0.0
                });
                state["toolScope"] = json!("weld");
                write_welding_state(session, state)?;
                Ok(json!({ "center": evaluated.center }))
            })
            .undoable(),
        );
    }

    fn inspect_contribution(&self, session: &CamSession) -> Value {
        let state = welding_state(session);
        let program = session.document.as_ref().and_then(active_native_program);
        let datums: Vec<VirtualWeldDatum> =
            serde_json::from_value(state.get("datums").cloned().unwrap_or(json!([]))).unwrap_or_default();
        let evaluated: Vec<_> = datums
            .iter()
            .map(|d| evaluate_weld_datum(d, program.as_ref()))
            .collect();
        json!({
            "toolOffset": state.get("toolOffset").cloned().unwrap_or(json!({})),
            "toolScope": state.get("toolScope").cloned().unwrap_or(json!("weld")),
            "customToolPointIds": state.get("customToolPointIds").cloned().unwrap_or(json!({})),
            "selectedProfileId": state.get("selectedProfileId").cloned().unwrap_or(json!("")),
            "datums": datums,
            "evaluatedDatums": evaluated,
            "selectedDatumId": state.get("selectedDatumId").cloned().unwrap_or(Value::Null),
        })
    }

    fn after_open(&self, session: &mut CamSession) -> EngineResult<()> {
        let already_seeded = session
            .document
            .as_ref()
            .and_then(|doc| doc.plugin_data.get(PLUGIN_ID))
            .is_some();
        if already_seeded {
            return Ok(());
        }
        seed_after_open(session)
    }

    fn load_legacy_project(
        &self,
        session: &mut CamSession,
        _filename: &str,
        project: &Value,
    ) -> EngineResult<()> {
        if session.document.is_none() {
            return Ok(());
        }
        if session
            .document
            .as_ref()
            .and_then(|doc| doc.plugin_data.get(PLUGIN_ID))
            .is_none()
        {
            seed_after_open(session)?;
        }
        let doc = session.require_document_mut()?;
        let mut welding = doc
            .plugin_data
            .get(PLUGIN_ID)
            .cloned()
            .unwrap_or_else(default_welding_state);
        if let Some(tool) = project.get("tool") {
            if let Some(offset) = tool.get("offset") {
                welding["toolOffset"] = offset.clone();
            }
            if let Some(scope) = tool.get("scope") {
                welding["toolScope"] = scope.clone();
            }
            if let Some(custom) = tool.get("customPointIds") {
                welding["customToolPointIds"] = custom.clone();
            }
            if let Some(profile) = tool.get("selectedProfileId") {
                welding["selectedProfileId"] = profile.clone();
            }
        }
        if let Some(objects) = project.get("virtualObjects") {
            if objects.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
                welding["datums"] = objects.clone();
                welding["selectedDatumId"] = objects
                    .as_array()
                    .and_then(|arr| arr.first())
                    .and_then(|d| d.get("id").cloned())
                    .unwrap_or(Value::Null);
            }
        }
        doc.plugin_data.insert(PLUGIN_ID.into(), welding);
        remap_document(doc);
        Ok(())
    }
}
