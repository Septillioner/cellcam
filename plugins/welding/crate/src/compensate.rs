use cellcam_fanuc::weld_point_ids;
use cellcam_fanuc::codec::TpProgram;
use serde_json::{json, Value};

pub fn default_welding_state() -> Value {
    json!({
        "toolOffset": { "frame": "tool", "dx": 0.0, "dy": 0.0, "dz": 0.0, "dw": 0.0, "dp": 0.0, "dr": 0.0 },
        "toolScope": "weld",
        "customToolPointIds": {},
        "selectedProfileId": "",
        "datums": [],
        "selectedDatumId": null
    })
}

pub fn seed_custom_points(program: &TpProgram) -> Value {
    let weld_ids = weld_point_ids(program);
    let mut map = serde_json::Map::new();
    for (key, pos) in &program.positions {
        if pos.get("kind").and_then(Value::as_str) == Some("cartesian") {
            let id = pos
                .get("id")
                .and_then(Value::as_u64)
                .or_else(|| key.parse().ok())
                .unwrap_or(0) as u32;
            map.insert(id.to_string(), json!(weld_ids.contains(&id)));
        }
    }
    Value::Object(map)
}
