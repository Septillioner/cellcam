use cellcam_engine::ir::{CamInstruction, CamMotion, CamPoint, CamProgram};
use cellcam_engine::math::{Basis, Vec3};
use serde_json::json;
use std::collections::BTreeMap;

use crate::parse::GcodeProgram;

pub const MM_PER_MIN_TO_MM_PER_SEC: f64 = 60.0;

pub fn gcode_to_cam(program: &GcodeProgram) -> CamProgram {
    let mut points = BTreeMap::new();
    let mut instructions = Vec::new();
    for line in &program.lines {
        let mut instruction = CamInstruction {
            index: line.line_number,
            kind: line.kind.clone(),
            commented: line.commented,
            text: line.text.clone(),
            motion: None,
            process_event: None,
            native: json!({}),
        };
        if let Some(motion) = &line.motion {
            let point_id = line.line_number;
            points.insert(
                point_id,
                CamPoint {
                    id: point_id,
                    kind: "cartesian".into(),
                    xyz: Vec3::new(motion.x, motion.y, motion.z),
                    orientation: Basis::default(),
                    joints: None,
                    native: json!({ "code": motion.code }),
                },
            );
            let motion_type = match motion.code.as_str() {
                "G0" => "rapid",
                "G2" | "G3" => "arc",
                _ => "feed",
            };
            instruction.motion = Some(CamMotion {
                motion_type: motion_type.into(),
                point_id,
                speed: motion.feed_mm_per_min / MM_PER_MIN_TO_MM_PER_SEC,
                speed_unit: "mm/sec".into(),
                termination: "fine".into(),
                termination_value: 0.0,
            });
            if let Some(arc) = &motion.arc {
                instruction.native = json!({
                    "arc": {
                        "cx": arc.cx,
                        "cy": arc.cy,
                        "cz": arc.cz,
                        "clockwise": arc.clockwise,
                        "plane": arc.plane,
                    }
                });
            }
        }
        instructions.push(instruction);
    }
    CamProgram {
        name: program.name.clone(),
        instructions,
        points,
        warnings: program.warnings.clone(),
    }
}
