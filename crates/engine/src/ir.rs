use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

use crate::math::{Basis, Vec3};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineDefinition {
    pub id: String,
    pub vendor: String,
    pub name: String,
    pub controller_plugin_id: String,
    pub process_ids: Vec<String>,
    pub program_formats: Vec<String>,
    pub axes: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CamPoint {
    pub id: u32,
    pub kind: String,
    pub xyz: Vec3,
    pub orientation: Basis,
    #[serde(default)]
    pub joints: Option<Vec<f64>>,
    #[serde(default)]
    pub native: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CamMotion {
    pub motion_type: String,
    pub point_id: u32,
    pub speed: f64,
    pub speed_unit: String,
    pub termination: String,
    #[serde(default)]
    pub termination_value: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CamInstruction {
    pub index: u32,
    pub kind: String,
    pub commented: bool,
    pub text: String,
    #[serde(default)]
    pub motion: Option<CamMotion>,
    #[serde(default)]
    pub process_event: Option<String>,
    #[serde(default)]
    pub native: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CamProgram {
    pub name: String,
    pub instructions: Vec<CamInstruction>,
    pub points: BTreeMap<u32, CamPoint>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkpieceState {
    pub filename: String,
    pub format: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub rx: f64,
    pub ry: f64,
    pub rz: f64,
    pub scale: f64,
    pub opacity: f64,
    pub wireframe: bool,
    pub visible: bool,
    #[serde(default)]
    pub embedded_base64: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportState {
    pub projection_mode: String,
    pub show_torch: bool,
    pub show_labels: bool,
    pub show_grid: bool,
    pub show_shadow: bool,
    pub show_virtual_objects: bool,
    pub show_push_angle: bool,
    pub show_torch_angle: bool,
    pub show_angle_chart: bool,
    pub playback_rate: f64,
    pub loop_playback: bool,
}

impl Default for ViewportState {
    fn default() -> Self {
        Self {
            projection_mode: "ortho".into(),
            show_torch: true,
            show_labels: true,
            show_grid: true,
            show_shadow: true,
            show_virtual_objects: true,
            show_push_angle: true,
            show_torch_angle: true,
            show_angle_chart: true,
            playback_rate: 1.0,
            loop_playback: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceState {
    pub filename: String,
    pub format: String,
    #[serde(default)]
    pub file_id: Option<String>,
    #[serde(default)]
    pub raw_base64: Option<String>,
    #[serde(default)]
    pub ls_text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CamDocument {
    pub machine_id: String,
    pub program: CamProgram,
    pub source: SourceState,
    pub workpiece: Option<WorkpieceState>,
    pub viewport: ViewportState,
    #[serde(default)]
    pub plugin_data: BTreeMap<String, Value>,
}

impl CamDocument {
    pub fn new(machine_id: impl Into<String>) -> Self {
        Self {
            machine_id: machine_id.into(),
            program: CamProgram::default(),
            source: SourceState {
                filename: String::new(),
                format: String::new(),
                file_id: None,
                raw_base64: None,
                ls_text: None,
            },
            workpiece: None,
            viewport: ViewportState::default(),
            plugin_data: BTreeMap::new(),
        }
    }
}
