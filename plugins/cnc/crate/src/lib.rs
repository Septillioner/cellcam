pub mod map;
pub mod parse;

use cellcam_engine::command::CommandSpec;
use cellcam_engine::ir::{CamDocument, MachineDefinition};
use cellcam_engine::session::CamSession;
use cellcam_engine::{EngineError, EngineResult};
use cellcam_plugin::{Plugin, PluginManifest};
use serde_json::{json, Value};

use crate::map::gcode_to_cam;
use crate::parse::{
    format_motion_text, parse_gcode, program_text, reparse_program, GcodeProgram,
};

pub const PLUGIN_ID: &str = "cnc";
pub const MACHINE_ID: &str = "iso.mill-3";

pub struct CncPlugin {
    manifest: PluginManifest,
}

impl CncPlugin {
    pub fn new() -> Self {
        let manifest: PluginManifest =
            serde_json::from_str(include_str!("../../plugin.json")).expect("cnc plugin.json");
        Self { manifest }
    }
}

impl Default for CncPlugin {
    fn default() -> Self {
        Self::new()
    }
}

pub fn cnc_data(doc: &CamDocument) -> Value {
    doc.plugin_data
        .get(PLUGIN_ID)
        .cloned()
        .unwrap_or_else(|| json!({}))
}

pub fn current_program(doc: &CamDocument) -> Option<GcodeProgram> {
    serde_json::from_value(cnc_data(doc).get("program")?.clone()).ok()
}

pub fn store_program(doc: &mut CamDocument, program: &GcodeProgram) {
    let mut data = cnc_data(doc);
    if !data.is_object() {
        data = json!({});
    }
    data["program"] = serde_json::to_value(program).unwrap_or(Value::Null);
    data["text"] = json!(program_text(program));
    doc.plugin_data.insert(PLUGIN_ID.into(), data);
    doc.program = gcode_to_cam(program);
    doc.source.ls_text = Some(program_text(program));
}

fn require_cnc_document(session: &CamSession) -> EngineResult<()> {
    let doc = session.require_document()?;
    let machine = session
        .machine(&doc.machine_id)
        .ok_or_else(|| EngineError::UnknownMachine(doc.machine_id.clone()))?;
    if machine.controller_plugin_id != PLUGIN_ID {
        return Err(EngineError::msg("this project is not a CNC mill"));
    }
    Ok(())
}

fn require_program(session: &CamSession) -> EngineResult<GcodeProgram> {
    require_cnc_document(session)?;
    let doc = session.require_document()?;
    current_program(doc).ok_or_else(|| EngineError::msg("no G-code program is loaded"))
}

fn write_program(session: &mut CamSession, program: GcodeProgram) -> EngineResult<()> {
    let parsed = reparse_program(&program);
    let doc = session.require_document_mut()?;
    store_program(doc, &parsed);
    Ok(())
}

fn line_index(program: &GcodeProgram, line_number: u32) -> EngineResult<usize> {
    program
        .lines
        .iter()
        .position(|line| line.line_number == line_number)
        .ok_or_else(|| EngineError::msg("line not found"))
}

fn previous_xyz(program: &GcodeProgram, index: usize) -> (f64, f64, f64) {
    program.lines[..index]
        .iter()
        .rev()
        .find_map(|line| line.motion.as_ref().map(|motion| (motion.x, motion.y, motion.z)))
        .unwrap_or((0.0, 0.0, 0.0))
}

pub fn load_gcode_into_session(
    session: &mut CamSession,
    filename: &str,
    text: &str,
) -> EngineResult<Value> {
    require_cnc_document(session)?;
    let program = parse_gcode(filename, text);
    let doc = session.require_document_mut()?;
    doc.source.filename = filename.to_string();
    doc.source.format = filename
        .rsplit('.')
        .next()
        .unwrap_or("nc")
        .to_ascii_lowercase();
    doc.source.raw_base64 = None;
    store_program(doc, &program);
    Ok(json!({
        "filename": filename,
        "format": doc.source.format,
        "program": program,
        "text": program_text(&program),
    }))
}

impl Plugin for CncPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn machines(&self) -> Vec<MachineDefinition> {
        vec![MachineDefinition {
            id: MACHINE_ID.into(),
            vendor: "ISO".into(),
            name: "3-Axis Mill".into(),
            controller_plugin_id: PLUGIN_ID.into(),
            process_ids: Vec::new(),
            program_formats: vec![
                "nc".into(),
                "gcode".into(),
                "tap".into(),
                "cnc".into(),
                "ngc".into(),
            ],
            axes: 3,
        }]
    }

    fn register(&self, session: &mut CamSession) {
        session.registry.register(
            CommandSpec::new("cnc.line.update", "Update G-code Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("text is required".into()))?;
                let mut program = require_program(session)?;
                let index = line_index(&program, line_number)?;
                program.lines[index].text = text.to_string();
                write_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("cnc.pose.set", "Set G-code Pose", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let index = line_index(&program, line_number)?;
                let start = previous_xyz(&program, index);
                let Some(motion) = program.lines[index].motion.as_mut() else {
                    return Err(EngineError::msg("selected line is not a motion"));
                };
                if let Some(x) = params.get("x").and_then(Value::as_f64) {
                    motion.x = x;
                }
                if let Some(y) = params.get("y").and_then(Value::as_f64) {
                    motion.y = y;
                }
                if let Some(z) = params.get("z").and_then(Value::as_f64) {
                    motion.z = z;
                }
                if let Some(feed) = params.get("feed").and_then(Value::as_f64) {
                    motion.feed_mm_per_min = feed;
                }
                program.lines[index].text = format_motion_text(motion, start);
                write_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("cnc.line.insert", "Insert G-code Line", |session, params| {
                let after = params
                    .get("afterLine")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as u32;
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or(crate::parse::DEFAULT_INSERT_LINE);
                let mut program = require_program(session).or_else(|_| {
                    require_cnc_document(session)?;
                    Ok(GcodeProgram {
                        name: "PROGRAM".into(),
                        lines: Vec::new(),
                        warnings: Vec::new(),
                    })
                })?;
                let index = program
                    .lines
                    .iter()
                    .position(|line| line.line_number == after)
                    .map(|idx| idx + 1)
                    .unwrap_or(program.lines.len());
                program.lines.insert(
                    index,
                    crate::parse::GcodeLine {
                        line_number: 0,
                        text: text.into(),
                        commented: false,
                        kind: "other".into(),
                        motion: None,
                    },
                );
                write_program(session, program)?;
                Ok(json!({ "lineNumber": (index + 1) as u32 }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("cnc.line.delete", "Delete G-code Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let index = line_index(&program, line_number)?;
                program.lines.remove(index);
                write_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("cnc.line.move", "Move G-code Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let delta = params.get("delta").and_then(Value::as_i64).unwrap_or(0);
                let mut program = require_program(session)?;
                let index = line_index(&program, line_number)?;
                let target = index as i64 + delta;
                if target < 0 || target >= program.lines.len() as i64 {
                    return Ok(json!({ "lineNumber": line_number }));
                }
                program.lines.swap(index, target as usize);
                write_program(session, program)?;
                Ok(json!({ "lineNumber": (target + 1) as u32 }))
            })
            .undoable(),
        );
        session.registry.register(
            CommandSpec::new("cnc.line.comment", "Comment G-code Line", |session, params| {
                let line_number = params
                    .get("lineNumber")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("lineNumber is required".into()))?
                    as u32;
                let mut program = require_program(session)?;
                let index = line_index(&program, line_number)?;
                let text = program.lines[index].text.trim_start();
                program.lines[index].text = if text.starts_with(';') {
                    text.trim_start_matches(';').trim_start().to_string()
                } else {
                    format!("; {text}")
                };
                write_program(session, program)?;
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
    }

    fn import_bytes(
        &self,
        session: &mut CamSession,
        filename: &str,
        _ext: &str,
        bytes: &[u8],
    ) -> EngineResult<Value> {
        let text = String::from_utf8(bytes.to_vec())
            .map_err(|_| EngineError::msg("G-code file is not valid UTF-8 text"))?;
        load_gcode_into_session(session, filename, &text)
    }

    fn export_bytes(&self, session: &CamSession, _ext: &str) -> EngineResult<Vec<u8>> {
        let program = require_program(session)?;
        Ok(program_text(&program).into_bytes())
    }

    fn inspect_contribution(&self, session: &CamSession) -> Value {
        let Some(doc) = session.document.as_ref() else {
            return json!({ "program": null });
        };
        if session
            .machine(&doc.machine_id)
            .map(|machine| machine.controller_plugin_id.as_str())
            != Some(PLUGIN_ID)
        {
            return json!({ "program": null });
        }
        let program = current_program(doc);
        json!({
            "program": program,
            "sourceName": doc.source.filename,
            "sourceFormat": doc.source.format,
            "text": doc.source.ls_text,
            "fileId": doc.source.file_id,
        })
    }
}
