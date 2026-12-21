use cellcam_engine::ir::{CamInstruction, CamMotion, CamPoint, CamProgram};
use cellcam_engine::math::Vec3;
use serde_json::{json, Value};

use crate::codec::TpProgram;
use crate::wpr::compute_tool_basis;

pub fn tp_to_cam(program: &TpProgram) -> CamProgram {
    let mut cam = CamProgram {
        name: program.header.name.clone(),
        warnings: program.warnings.clone(),
        ..CamProgram::default()
    };
    for (key, pos) in &program.positions {
        let id = pos.get("id").and_then(Value::as_u64).unwrap_or_else(|| key.parse().unwrap_or(0)) as u32;
        let kind = pos.get("kind").and_then(Value::as_str).unwrap_or("cartesian").to_string();
        if kind == "joint" {
            cam.points.insert(
                id,
                CamPoint {
                    id,
                    kind,
                    xyz: Vec3::default(),
                    orientation: Default::default(),
                    joints: pos.get("joints").and_then(Value::as_array).map(|arr| {
                        arr.iter().filter_map(Value::as_f64).collect()
                    }),
                    native: pos.clone(),
                },
            );
            continue;
        }
        let w = pos.get("w").and_then(Value::as_f64).unwrap_or(0.0);
        let p = pos.get("p").and_then(Value::as_f64).unwrap_or(0.0);
        let r = pos.get("r").and_then(Value::as_f64).unwrap_or(0.0);
        cam.points.insert(
            id,
            CamPoint {
                id,
                kind: "cartesian".into(),
                xyz: Vec3::new(
                    pos.get("x").and_then(Value::as_f64).unwrap_or(0.0),
                    pos.get("y").and_then(Value::as_f64).unwrap_or(0.0),
                    pos.get("z").and_then(Value::as_f64).unwrap_or(0.0),
                ),
                orientation: compute_tool_basis(w, p, r),
                joints: None,
                native: pos.clone(),
            },
        );
    }
    for line in &program.lines {
        let motion = if line.kind == "motion" {
            Some(CamMotion {
                motion_type: match line.motion_type.as_deref() {
                    Some("J") => "joint".into(),
                    Some("A") => "arc".into(),
                    Some("C") => "circle".into(),
                    _ => "linear".into(),
                },
                point_id: line.pos_index.unwrap_or(0),
                speed: line.speed.unwrap_or(0) as f64,
                speed_unit: line.speed_unit.clone().unwrap_or_default(),
                termination: line.term_type.clone().unwrap_or_else(|| "FINE".into()),
                termination_value: line.term_value.unwrap_or(0) as f64,
            })
        } else {
            None
        };
        let process_event = match line.weld_action.as_deref() {
            Some("start") => Some("weld.start".into()),
            Some("end") => Some("weld.end".into()),
            _ => None,
        };
        cam.instructions.push(CamInstruction {
            index: line.line_number,
            kind: line.kind.clone(),
            commented: line.commented,
            text: line.text.clone(),
            motion,
            process_event,
            native: serde_json::to_value(line).unwrap_or(json!({})),
        });
    }
    cam
}

pub fn cam_native_program(doc_plugin: &Value) -> Option<TpProgram> {
    serde_json::from_value(doc_plugin.get("program")?.clone()).ok()
}
