use cellcam_fanuc::codec::encode_new_tp;
use serde_json::json;
use std::env;
use std::fs;

fn main() {
    let path = env::args().nth(1).unwrap_or_else(|| "sample.TP".into());
    let edits = json!({
        "programLines": [
            {
                "kind": "motion",
                "commented": false,
                "motionType": "L",
                "posType": "P",
                "posIndex": 1,
                "speed": 100,
                "speedUnit": "mm/sec",
                "termType": "FINE",
                "termValue": 0,
                "weldAction": "start",
                "weldParams": [1, 1]
            },
            {
                "kind": "motion",
                "commented": false,
                "motionType": "L",
                "posType": "P",
                "posIndex": 2,
                "speed": 100,
                "speedUnit": "mm/sec",
                "termType": "FINE",
                "termValue": 0,
                "weldAction": "end",
                "weldParams": [1, 1]
            }
        ],
        "positions": {
            "1": { "x": 10.0, "y": 20.0, "z": 30.0, "w": 0.0, "p": 0.0, "r": 0.0, "turns": [0, 0, 0] },
            "2": { "x": 40.0, "y": 20.0, "z": 30.0, "w": 0.0, "p": 0.0, "r": 0.0, "turns": [0, 0, 0] }
        }
    });
    let encoded = encode_new_tp(&edits, Some("TESTPROG")).expect("encode sample TP");
    fs::write(&path, encoded).expect("write sample TP");
}
