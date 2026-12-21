pub mod codec;
pub mod ls;
pub mod map;
pub mod wpr;

use cellcam_engine::command::CommandSpec;
use cellcam_engine::ir::{CamDocument, MachineDefinition};
use cellcam_engine::session::CamSession;
use cellcam_engine::{EngineError, EngineResult};
use cellcam_plugin::{Plugin, PluginManifest};
use serde_json::{json, Value};

use crate::codec::{apply_edits_and_encode, encode_new_tp, parse_tp, program_to_edits, TpLine, TpProgram};
use crate::ls::{export_program_to_ls, format_motion_line_text, parse_ls_text};
use crate::map::tp_to_cam;
use crate::wpr::{basis_to_euler_deg, compute_tool_basis};

pub const PLUGIN_ID: &str = "fanuc";
pub const MACHINE_ID: &str = "fanuc.arc-mate";

pub struct FanucPlugin {
    manifest: PluginManifest,
}

impl FanucPlugin {
    pub fn new() -> Self {
        let manifest: PluginManifest =
            serde_json::from_str(include_str!("../../plugin.json")).expect("fanuc plugin.json");
        Self { manifest }
    }
}

impl Default for FanucPlugin {
    fn default() -> Self {
        Self::new()
    }
}

pub fn fanuc_data(doc: &CamDocument) -> Value {
    doc.plugin_data
        .get(PLUGIN_ID)
        .cloned()
        .unwrap_or_else(|| json!({}))
}

pub fn real_program(doc: &CamDocument) -> Option<TpProgram> {
    serde_json::from_value(fanuc_data(doc).get("program")?.clone()).ok()
}

pub fn store_real_program(doc: &mut CamDocument, program: &TpProgram) {
    let mut data = fanuc_data(doc);
    if !data.is_object() {
        data = json!({});
    }
    data["program"] = serde_json::to_value(program).unwrap_or(Value::Null);
    doc.plugin_data.insert(PLUGIN_ID.into(), data);
    remap_document(doc);
}

pub fn remap_document(doc: &mut CamDocument) {
    if let Some(program) = active_native_program(doc) {
        doc.program = tp_to_cam(&program);
    }
}

pub fn active_native_program(doc: &CamDocument) -> Option<TpProgram> {
    real_program(doc)
}

fn require_program(session: &CamSession) -> EngineResult<TpProgram> {
    let doc = session.require_document()?;
    active_native_program(doc).ok_or_else(|| EngineError::msg("no FANUC program is loaded"))
}

fn write_active_program(session: &mut CamSession, program: TpProgram) -> EngineResult<()> {
    let doc = session.require_document_mut()?;
    store_real_program(doc, &program);
    Ok(())
}

pub fn load_program_into_session(
    session: &mut CamSession,
    filename: &str,
    format: &str,
    program: TpProgram,
    raw_base64: Option<String>,
    ls_text: Option<String>,
) -> EngineResult<Value> {
    let doc = session.require_document()?;
    let machine = session
        .machine(&doc.machine_id)
        .ok_or_else(|| EngineError::UnknownMachine(doc.machine_id.clone()))?;
    if machine.controller_plugin_id != PLUGIN_ID {
        return Err(EngineError::msg("this project is not a FANUC robot"));
    }
    let doc = session.require_document_mut()?;
    doc.source.filename = filename.to_string();
    doc.source.format = format.to_string();
    doc.source.raw_base64 = raw_base64;
    doc.source.ls_text = ls_text;
    store_real_program(doc, &program);
    Ok(json!({
        "filename": filename,
        "format": format,
        "program": program,
    }))
}

fn renumber(lines: &mut [TpLine]) {
    for (idx, line) in lines.iter_mut().enumerate() {
        line.line_number = (idx + 1) as u32;
    }
}

fn first_cartesian_id(program: &TpProgram) -> u32 {
    program
        .positions
        .iter()
        .filter_map(|(key, pos)| {
            if pos.get("kind").and_then(Value::as_str) == Some("cartesian") {
                key.parse().ok()
            } else {
                None
            }
        })
        .min()
        .unwrap_or(1)
}

fn next_free_pos_id(program: &TpProgram) -> u32 {
    program
        .positions
        .keys()
        .filter_map(|k| k.parse::<u32>().ok())
        .max()
        .unwrap_or(0)
        + 1
}

impl Plugin for FanucPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn machines(&self) -> Vec<MachineDefinition> {
        vec![MachineDefinition {
            id: MACHINE_ID.into(),
            vendor: "FANUC".into(),
            name: "Arc Mate".into(),
            controller_plugin_id: PLUGIN_ID.into(),
            process_ids: vec!["welding".into()],
            program_formats: vec!["tp".into(), "ls".into()],
            axes: 6,
        }]
    }

    fn register(&self, session: &mut CamSession) {
        session.registry.register(
            CommandSpec::new("fanuc.program.set", "Set FANUC Program", |session, params| {
                let program: TpProgram = serde_json::from_value(
                    params
                        .get("program")
                        .cloned()
                        .ok_or_else(|| EngineError::BadParams("program is required".into()))?,
                )
                .map_err(|err| EngineError::BadParams(err.to_string()))?;
                write_active_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.update", "Update Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let patch = params.get("patch").cloned().unwrap_or(json!({}));
                let mut program = require_program(session)?;
                let line = program
                    .lines
                    .iter_mut()
                    .find(|line| line.line_number == line_number)
                    .ok_or_else(|| EngineError::msg("line not found"))?;
                apply_line_patch(line, &patch);
                write_active_program(session, program)?;
                Ok(json!({ "lineNumber": line_number }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.insert", "Insert Line", |session, params| {
                let kind = params.get("kind").and_then(Value::as_str).unwrap_or("motion");
                let after = params.get("afterLine").and_then(Value::as_u64).unwrap_or(0) as u32;
                let selected = params.get("selectedPosId").and_then(Value::as_u64).map(|v| v as u32);
                let mut program = require_program(session)?;
                let insert_at = program
                    .lines
                    .iter()
                    .position(|line| line.line_number == after)
                    .map(|idx| idx + 1)
                    .unwrap_or(program.lines.len());
                let pos_id = selected
                    .filter(|id| program.positions.contains_key(&id.to_string()))
                    .unwrap_or_else(|| first_cartesian_id(&program));
                program.lines.insert(insert_at, new_line(kind, pos_id));
                renumber(&mut program.lines);
                write_active_program(session, program)?;
                Ok(json!({ "lineNumber": insert_at + 1 }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.delete", "Delete Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                if program.lines.len() <= 1 {
                    return Err(EngineError::msg("cannot delete the last line"));
                }
                program.lines.retain(|line| line.line_number != line_number);
                renumber(&mut program.lines);
                write_active_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.move", "Move Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let delta = params.get("delta").and_then(Value::as_i64).unwrap_or(0);
                let mut program = require_program(session)?;
                let idx = program
                    .lines
                    .iter()
                    .position(|line| line.line_number == line_number)
                    .ok_or_else(|| EngineError::msg("line not found"))?;
                let next = idx as i64 + delta;
                if next < 0 || next >= program.lines.len() as i64 {
                    return Ok(json!({ "lineNumber": line_number }));
                }
                let item = program.lines.remove(idx);
                program.lines.insert(next as usize, item);
                renumber(&mut program.lines);
                write_active_program(session, program)?;
                Ok(json!({ "lineNumber": next + 1 }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.duplicate", "Duplicate Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let idx = program
                    .lines
                    .iter()
                    .position(|line| line.line_number == line_number)
                    .ok_or_else(|| EngineError::msg("line not found"))?;
                let copy = program.lines[idx].clone();
                program.lines.insert(idx + 1, copy);
                renumber(&mut program.lines);
                write_active_program(session, program)?;
                Ok(json!({ "lineNumber": idx + 2 }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.line.comment", "Toggle Comment", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let line = program
                    .lines
                    .iter_mut()
                    .find(|line| line.line_number == line_number)
                    .ok_or_else(|| EngineError::msg("line not found"))?;
                if line.kind != "blank" {
                    line.commented = !line.commented;
                    if line.kind == "motion" {
                        line.text = format_motion_line_text(line);
                    } else if line.commented {
                        if !line.text.starts_with("//") {
                            line.text = format!("//{}", line.text);
                        }
                    } else {
                        line.text = line.text.trim_start_matches('/').trim_start_matches('/').to_string();
                    }
                }
                write_active_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.pose.set", "Set FANUC Pose", |session, params| {
                let pos_id = params
                    .get("posId")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("posId is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let pos = program
                    .positions
                    .get_mut(&pos_id.to_string())
                    .ok_or_else(|| EngineError::msg("position not found"))?;
                if pos.get("kind").and_then(Value::as_str) != Some("cartesian") {
                    return Err(EngineError::msg("position is not cartesian"));
                }
                for key in ["x", "y", "z", "w", "p", "r"] {
                    if let Some(val) = params.get(key).and_then(Value::as_f64) {
                        pos[key] = json!(val);
                    }
                }
                write_active_program(session, program)?;
                Ok(json!({ "posId": pos_id }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("fanuc.position.add", "Add Position", |session, params| {
                let source = params.get("sourcePosId").and_then(Value::as_u64).map(|v| v as u32);
                let mut program = require_program(session)?;
                let new_id = next_free_pos_id(&program);
                let base = source
                    .and_then(|id| program.positions.get(&id.to_string()).cloned())
                    .or_else(|| {
                        program
                            .positions
                            .get(&first_cartesian_id(&program).to_string())
                            .cloned()
                    })
                    .unwrap_or_else(|| {
                        json!({
                            "id": new_id,
                            "kind": "cartesian",
                            "group": 1,
                            "uf": 1,
                            "ut": 1,
                            "x": 0.0, "y": 0.0, "z": 0.0,
                            "w": 0.0, "p": 0.0, "r": 0.0,
                            "turns": [0, 0, 0],
                            "configByte": 49,
                            "extAxisDeg": null
                        })
                    });
                let mut created = base;
                created["id"] = json!(new_id);
                program.positions.insert(new_id.to_string(), created);
                write_active_program(session, program)?;
                Ok(json!({ "posId": new_id }))
            })
            .undoable(),
        );
        session.registry.register(CommandSpec::new(
            "fanuc.wpr.to_basis",
            "WPR To Basis",
            |_, params| {
                let w = params.get("w").and_then(Value::as_f64).unwrap_or(0.0);
                let p = params.get("p").and_then(Value::as_f64).unwrap_or(0.0);
                let r = params.get("r").and_then(Value::as_f64).unwrap_or(0.0);
                Ok(serde_json::to_value(compute_tool_basis(w, p, r)).unwrap_or(Value::Null))
            },
        ));
        session.registry.register(CommandSpec::new(
            "fanuc.basis.to_wpr",
            "Basis To WPR",
            |_, params| {
                let basis = serde_json::from_value(
                    params
                        .get("orientation")
                        .cloned()
                        .ok_or_else(|| EngineError::BadParams("orientation is required".into()))?,
                )
                .map_err(|err| EngineError::BadParams(err.to_string()))?;
                let fallback_w = params.get("w").and_then(Value::as_f64).unwrap_or(0.0);
                let fallback_r = params.get("r").and_then(Value::as_f64).unwrap_or(0.0);
                let (w, p, r) = basis_to_euler_deg(basis, fallback_w, fallback_r);
                Ok(json!({ "w": w, "p": p, "r": r }))
            },
        ));
    }

    fn import_bytes(
        &self,
        session: &mut CamSession,
        filename: &str,
        ext: &str,
        bytes: &[u8],
    ) -> EngineResult<Value> {
        match ext {
            "tp" => {
                let program = parse_tp(bytes).map_err(|err| EngineError::msg(err.to_string()))?;
                let raw = base64_encode(bytes);
                load_program_into_session(session, filename, "tp", program, Some(raw), None)
            }
            "ls" => {
                let text = String::from_utf8_lossy(bytes).to_string();
                let program = parse_ls_text(&text);
                load_program_into_session(session, filename, "ls", program, None, Some(text))
            }
            _ => Err(EngineError::msg("unsupported FANUC format")),
        }
    }

    fn export_bytes(&self, session: &CamSession, ext: &str) -> EngineResult<Vec<u8>> {
        let doc = session.require_document()?;
        let program = compile_real_program(doc)?;
        match ext {
            "ls" => Ok(export_program_to_ls(&program).into_bytes()),
            "tp" => {
                let edits = program_to_edits(&program);
                let name = program.header.name.clone();
                if let Some(raw_b64) = &doc.source.raw_base64 {
                    let raw = base64_decode(raw_b64)?;
                    apply_edits_and_encode(&raw, &edits, Some(&name))
                        .map_err(|err| EngineError::msg(err.to_string()))
                } else {
                    encode_new_tp(&edits, Some(&name)).map_err(|err| EngineError::msg(err.to_string()))
                }
            }
            _ => Err(EngineError::msg("unsupported FANUC export")),
        }
    }

    fn inspect_contribution(&self, session: &CamSession) -> Value {
        let Some(doc) = session.document.as_ref() else {
            return json!({ "realProgram": null, "activeProgram": null });
        };
        if session
            .machine(&doc.machine_id)
            .map(|machine| machine.controller_plugin_id.as_str())
            != Some(PLUGIN_ID)
        {
            return json!({ "realProgram": null, "activeProgram": null });
        }
        let real = real_program(doc);
        json!({
            "program": real,
            "realProgram": real,
            "activeProgram": real,
            "sourceName": doc.source.filename,
            "sourceFormat": doc.source.format,
            "rawBase64": doc.source.raw_base64,
            "lsText": doc.source.ls_text,
            "text": doc.source.ls_text,
            "fileId": doc.source.file_id,
        })
    }

    fn load_legacy_project(
        &self,
        session: &mut CamSession,
        filename: &str,
        project: &Value,
    ) -> EngineResult<()> {
        let Some(program_value) = project.pointer("/program/realProgram").cloned() else {
            return Ok(());
        };
        let source = project.get("source").cloned().unwrap_or(json!({}));
        let src_name = source
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or(filename)
            .to_string();
        let src_format = source.get("format").and_then(Value::as_str).unwrap_or("tp");
        let program = serde_json::from_value(program_value).map_err(|err| EngineError::BadParams(err.to_string()))?;
        let raw = source.get("tpBase64").and_then(Value::as_str).map(|s| s.to_string());
        let ls_text = source.get("lsText").and_then(Value::as_str).map(|s| s.to_string());
        if session.document.is_none() {
            session.document = Some(CamDocument::new(MACHINE_ID));
        }
        load_program_into_session(session, &src_name, src_format, program, raw, ls_text)?;
        Ok(())
    }

    fn apply_legacy_save(&self, session: &mut CamSession, body: &Value) -> EngineResult<()> {
        let Some(edits) = body.get("edits") else {
            return Ok(());
        };
        let mut program = session
            .document
            .as_ref()
            .and_then(real_program)
            .ok_or_else(|| EngineError::msg("no program loaded"))?;
        if let Some(lines) = edits.get("programLines") {
            program.lines = serde_json::from_value(lines.clone()).unwrap_or(program.lines);
        }
        if let Some(positions) = edits.get("positions").and_then(Value::as_object) {
            for (key, patch) in positions {
                if let Some(existing) = program.positions.get_mut(key) {
                    if let (Some(dst), Some(src)) = (existing.as_object_mut(), patch.as_object()) {
                        for (k, v) in src {
                            dst.insert(k.clone(), v.clone());
                        }
                    }
                } else {
                    program.positions.insert(key.clone(), patch.clone());
                }
            }
        }
        let doc = session.require_document_mut()?;
        store_real_program(doc, &program);
        Ok(())
    }
}

pub fn compile_real_program(doc: &CamDocument) -> EngineResult<TpProgram> {
    real_program(doc).ok_or_else(|| EngineError::msg("no FANUC program is loaded"))
}

pub fn weld_point_ids(program: &TpProgram) -> Vec<u32> {
    let mut ids = Vec::new();
    let mut active = false;
    for line in &program.lines {
        if line.kind != "motion" || line.commented {
            continue;
        }
        if line.weld_action.as_deref() == Some("start") {
            active = true;
        }
        if active {
            if let Some(pid) = line.pos_index {
                if pid > 0 && !ids.contains(&pid) {
                    ids.push(pid);
                }
            }
        }
        if line.weld_action.as_deref() == Some("end") {
            active = false;
        }
    }
    ids
}

pub fn apply_offset_value(pos: &Value, offset: &Value, dir: f64) -> Value {
    let frame = offset.get("frame").and_then(Value::as_str).unwrap_or("tool");
    let (x, y, z, w, p, r) = wpr::transform_pose_with_offset(
        pos.get("x").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("y").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("z").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("w").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("p").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("r").and_then(Value::as_f64).unwrap_or(0.0),
        frame,
        offset.get("dx").and_then(Value::as_f64).unwrap_or(0.0),
        offset.get("dy").and_then(Value::as_f64).unwrap_or(0.0),
        offset.get("dz").and_then(Value::as_f64).unwrap_or(0.0),
        offset.get("dw").and_then(Value::as_f64).unwrap_or(0.0),
        offset.get("dp").and_then(Value::as_f64).unwrap_or(0.0),
        offset.get("dr").and_then(Value::as_f64).unwrap_or(0.0),
        dir,
    );
    let mut next = pos.clone();
    next["x"] = json!(x);
    next["y"] = json!(y);
    next["z"] = json!(z);
    next["w"] = json!(w);
    next["p"] = json!(p);
    next["r"] = json!(r);
    next
}

fn apply_line_patch(line: &mut TpLine, patch: &Value) {
    if let Some(v) = patch.get("commented").and_then(Value::as_bool) {
        line.commented = v;
    }
    if let Some(v) = patch.get("motionType").and_then(Value::as_str) {
        line.motion_type = Some(v.to_string());
    }
    if let Some(v) = patch.get("posType").and_then(Value::as_str) {
        line.pos_type = Some(v.to_string());
    }
    if let Some(v) = patch.get("posIndex").and_then(Value::as_u64) {
        line.pos_index = Some(v as u32);
    }
    if let Some(v) = patch.get("speed").and_then(Value::as_u64) {
        line.speed = Some(v as u32);
    }
    if let Some(v) = patch.get("speedUnit").and_then(Value::as_str) {
        line.speed_unit = Some(v.to_string());
    }
    if let Some(v) = patch.get("termType").and_then(Value::as_str) {
        line.term_type = Some(v.to_string());
    }
    if let Some(v) = patch.get("termValue").and_then(Value::as_u64) {
        line.term_value = Some(v as u32);
    }
    if patch.get("weldAction").is_some() {
        line.weld_action = patch
            .get("weldAction")
            .and_then(Value::as_str)
            .map(|s| s.to_string());
    }
    if let Some(v) = patch.get("remarkText").and_then(Value::as_str) {
        line.remark_text = Some(v.to_string());
    }
    if let Some(v) = patch.get("callTarget").and_then(Value::as_str) {
        line.call_target = Some(v.to_string());
    }
    if let Some(v) = patch.get("waitSec").and_then(Value::as_f64) {
        line.wait_sec = Some(v);
    }
    if let Some(v) = patch.get("text").and_then(Value::as_str) {
        line.text = v.to_string();
    } else if line.kind == "motion" {
        line.text = format_motion_line_text(line);
    } else if line.kind == "remark" {
        let prefix = if line.commented { "//" } else { "" };
        line.text = format!("{prefix}!{}", line.remark_text.clone().unwrap_or_default());
    } else if line.kind == "call" {
        let prefix = if line.commented { "//" } else { "" };
        line.text = format!("{prefix}CALL {}", line.call_target.clone().unwrap_or_default());
    } else if line.kind == "wait" {
        let prefix = if line.commented { "//" } else { "" };
        line.text = format!(
            "{prefix}WAIT   {:.2}(sec)",
            line.wait_sec.unwrap_or(0.0)
        );
    }
}

fn new_line(kind: &str, pos_id: u32) -> TpLine {
    match kind {
        "remark" => TpLine {
            line_number: 0,
            orig_line_number: None,
            kind: "remark".into(),
            commented: false,
            text: "!COMMENT".into(),
            motion_type: None,
            pos_type: None,
            pos_index: None,
            speed: None,
            speed_unit: None,
            term_type: None,
            term_value: None,
            term_note: None,
            weld_action: None,
            weld_params: None,
            remark_text: Some("COMMENT".into()),
            call_target: None,
            wait_sec: None,
        },
        "call" => TpLine {
            line_number: 0,
            orig_line_number: None,
            kind: "call".into(),
            commented: false,
            text: "CALL HOME".into(),
            motion_type: None,
            pos_type: None,
            pos_index: None,
            speed: None,
            speed_unit: None,
            term_type: None,
            term_value: None,
            term_note: None,
            weld_action: None,
            weld_params: None,
            remark_text: None,
            call_target: Some("HOME".into()),
            wait_sec: None,
        },
        "wait" => TpLine {
            line_number: 0,
            orig_line_number: None,
            kind: "wait".into(),
            commented: false,
            text: "WAIT   1.00(sec)".into(),
            motion_type: None,
            pos_type: None,
            pos_index: None,
            speed: None,
            speed_unit: None,
            term_type: None,
            term_value: None,
            term_note: None,
            weld_action: None,
            weld_params: None,
            remark_text: None,
            call_target: None,
            wait_sec: Some(1.0),
        },
        "blank" => TpLine {
            line_number: 0,
            orig_line_number: None,
            kind: "blank".into(),
            commented: false,
            text: String::new(),
            motion_type: None,
            pos_type: None,
            pos_index: None,
            speed: None,
            speed_unit: None,
            term_type: None,
            term_value: None,
            term_note: None,
            weld_action: None,
            weld_params: None,
            remark_text: None,
            call_target: None,
            wait_sec: None,
        },
        _ => {
            let mut line = TpLine {
                line_number: 0,
                orig_line_number: None,
                kind: "motion".into(),
                commented: false,
                text: String::new(),
                motion_type: Some("L".into()),
                pos_type: Some("P".into()),
                pos_index: Some(pos_id),
                speed: Some(100),
                speed_unit: Some("mm/sec".into()),
                term_type: Some("FINE".into()),
                term_value: Some(0),
                term_note: None,
                weld_action: None,
                weld_params: None,
                remark_text: None,
                call_target: None,
                wait_sec: None,
            };
            line.text = format_motion_line_text(&line);
            line
        }
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as u32;
        let b = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let c = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (a << 16) | (b << 8) | c;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_decode(text: &str) -> EngineResult<Vec<u8>> {
    fn val(c: u8) -> EngineResult<u8> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(EngineError::msg("invalid base64")),
        }
    }
    let clean: Vec<u8> = text.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err(EngineError::msg("invalid base64"));
    }
    let mut out = Vec::new();
    for chunk in clean.chunks(4) {
        let pad = chunk.iter().filter(|c| **c == b'=').count();
        let n = (val(chunk[0])? as u32) << 18
            | (val(chunk[1])? as u32) << 12
            | (if chunk[2] == b'=' { 0 } else { val(chunk[2])? as u32 }) << 6
            | (if chunk[3] == b'=' { 0 } else { val(chunk[3])? as u32 });
        out.push(((n >> 16) & 255) as u8);
        if pad < 2 {
            out.push(((n >> 8) & 255) as u8);
        }
        if pad < 1 {
            out.push((n & 255) as u8);
        }
    }
    Ok(out)
}
