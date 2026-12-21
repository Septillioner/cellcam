use crate::codec::{TpHeader, TpLine, TpProgram};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn format_motion_line_text(line: &TpLine) -> String {
    let prefix = if line.commented { "//" } else { "" };
    let pos_label = if line.pos_index == Some(0) {
        "...".to_string()
    } else {
        line.pos_index.unwrap_or(1).to_string()
    };
    let spd_text = if line.speed_unit.as_deref() == Some("WELD_SPEED") {
        "WELD_SPEED".to_string()
    } else {
        format!(
            "{}{}",
            line.speed.unwrap_or(100),
            line.speed_unit.clone().unwrap_or_else(|| "%".into())
        )
    };
    let term_text = if line.term_type.as_deref() == Some("CNT") {
        format!("CNT{}", line.term_value.unwrap_or(100))
    } else {
        "FINE".to_string()
    };
    let weld_suffix = match line.weld_action.as_deref() {
        Some("start") => match line.weld_params {
            Some(p) => format!(" Weld Start[{},{}]", p[0], p[1]),
            None => " Weld Start".into(),
        },
        Some("end") => match line.weld_params {
            Some(p) => format!(" Weld End[{},{}]", p[0], p[1]),
            None => " Weld End".into(),
        },
        _ => String::new(),
    };
    format!(
        "{prefix}{} {}[{pos_label}] {spd_text} {term_text}{weld_suffix}",
        line.motion_type.clone().unwrap_or_else(|| "J".into()),
        line.pos_type.clone().unwrap_or_else(|| "P".into())
    )
}

pub fn export_program_to_ls(program: &TpProgram) -> String {
    let name = if program.header.name.is_empty() {
        "PROGRAM".to_string()
    } else {
        program.header.name.to_ascii_uppercase()
    };
    let created = if program.header.created.len() >= 19 {
        &program.header.created
    } else {
        "2026-01-01 00:00:00"
    };
    let modified = if program.header.modified.len() >= 19 {
        &program.header.modified
    } else {
        "2026-01-01 00:00:00"
    };
    let mut lines_out = vec![
        format!("/PROG  {name}"),
        "/ATTR".into(),
        format!(
            "OWNER\t\t= {};",
            if program.header.owner.is_empty() {
                "MNEDITOR"
            } else {
                &program.header.owner
            }
        ),
        format!("COMMENT\t\t= \"{}\";", program.header.comment),
        format!("PROG_SIZE\t= {};", program.header.prog_size),
        format!(
            "CREATE\t\t= DATE {}  TIME {};",
            &created[2..10],
            &created[11..]
        ),
        format!(
            "MODIFIED\t= DATE {}  TIME {};",
            &modified[2..10],
            &modified[11..]
        ),
        "FILE_NAME\t= ;".into(),
        "VERSION\t\t= 0;".into(),
        format!("LINE_COUNT\t= {};", program.lines.len()),
        format!("MEMORY_SIZE\t= {};", program.header.memory_size),
        "PROTECT\t\t= READ_WRITE;".into(),
        "DEFAULT_GROUP\t= 1,*,*,*,*;".into(),
        "CONTROL_CODE\t= 00000000 00000000;".into(),
        "/MN".into(),
    ];
    for line in &program.lines {
        let num = format!("{:>4}", line.line_number);
        let indent = if line.kind == "motion" && !line.commented {
            ""
        } else {
            "  "
        };
        let text = if line.text.is_empty() { " " } else { &line.text };
        lines_out.push(format!("{num}:{indent}{text}   ;"));
    }
    lines_out.push("/POS".into());
    for (id, pos) in &program.positions {
        lines_out.push(format!("P[{id}]{{"));
        lines_out.push("   GP1:".into());
        let uf = pos.get("uf").and_then(Value::as_u64).unwrap_or(1);
        let ut = pos.get("ut").and_then(Value::as_u64).unwrap_or(1);
        if pos.get("kind").and_then(Value::as_str) == Some("cartesian") {
            let turns = pos
                .get("turns")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|v| v.as_i64().unwrap_or(0).to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_else(|| "0, 0, 0".into());
            lines_out.push(format!(
                "\tUF : {uf}, UT : {ut},\t\tCONFIG : 'N U T, {turns}',"
            ));
            let x = pos.get("x").and_then(Value::as_f64).unwrap_or(0.0);
            let y = pos.get("y").and_then(Value::as_f64).unwrap_or(0.0);
            let z = pos.get("z").and_then(Value::as_f64).unwrap_or(0.0);
            let w = pos.get("w").and_then(Value::as_f64).unwrap_or(0.0);
            let p = pos.get("p").and_then(Value::as_f64).unwrap_or(0.0);
            let r = pos.get("r").and_then(Value::as_f64).unwrap_or(0.0);
            lines_out.push(format!(
                "\tX = {x:9.3}  mm,\tY = {y:9.3}  mm,\tZ = {z:9.3}  mm,"
            ));
            lines_out.push(format!(
                "\tW = {w:9.3} deg,\tP = {p:9.3} deg,\tR = {r:9.3} deg"
            ));
        }
        lines_out.push("};".into());
    }
    lines_out.push("/END".into());
    lines_out.join("\r\n") + "\r\n"
}

pub fn parse_ls_text(text: &str) -> TpProgram {
    let name = text
        .lines()
        .find_map(|line| line.strip_prefix("/PROG").map(|rest| rest.trim().to_string()))
        .unwrap_or_else(|| "PROGRAM".into());
    let owner = capture_after(text, "OWNER").unwrap_or_else(|| "MNEDITOR".into());
    let comment = text
        .lines()
        .find_map(|line| {
            let trimmed = line.trim();
            trimmed
                .strip_prefix("COMMENT")
                .and_then(|rest| rest.split('"').nth(1).map(|s| s.to_string()))
        })
        .unwrap_or_default();

    let mn_start = text.find("/MN");
    let pos_start = text.find("/POS");
    let end_start = text.find("/END");
    let mut lines = Vec::new();
    if let Some(mn) = mn_start {
        let mn_end = pos_start.or(end_start).unwrap_or(text.len());
        for raw_line in text[mn + 3..mn_end].lines() {
            let Some((num_txt, rest)) = raw_line.split_once(':') else { continue };
            let Ok(num) = num_txt.trim().parse::<u32>() else { continue };
            let content = rest.trim().trim_end_matches(';').trim().to_string();
            let commented = content.starts_with("//");
            let clean = if commented {
                content[2..].trim().to_string()
            } else {
                content.clone()
            };
            if let Some(line) = parse_motion_line(num, &content, commented, &clean) {
                lines.push(line);
                continue;
            }
            lines.push(TpLine {
                line_number: num,
                orig_line_number: None,
                kind: if clean.is_empty() { "blank".into() } else { "other".into() },
                commented,
                text: content,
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
            });
        }
    }

    let mut positions = BTreeMap::new();
    if let Some(pos) = pos_start {
        let pos_end = end_start.unwrap_or(text.len());
        let section = &text[pos + 4..pos_end];
        for block in section.split("P[").skip(1) {
            let Some((id_txt, body)) = block.split_once(']') else { continue };
            let Ok(pid) = id_txt.parse::<u32>() else { continue };
            let x = capture_axis(body, 'X');
            let y = capture_axis(body, 'Y');
            let z = capture_axis(body, 'Z');
            if let (Some(x), Some(y), Some(z)) = (x, y, z) {
                positions.insert(
                    pid.to_string(),
                    json!({
                        "id": pid,
                        "kind": "cartesian",
                        "group": 1,
                        "uf": 1,
                        "ut": 1,
                        "x": x, "y": y, "z": z,
                        "w": capture_axis(body, 'W').unwrap_or(0.0),
                        "p": capture_axis(body, 'P').unwrap_or(0.0),
                        "r": capture_axis(body, 'R').unwrap_or(0.0),
                        "turns": [0, 0, 0],
                        "configByte": 0x31,
                        "extAxisDeg": null
                    }),
                );
            }
        }
    }

    TpProgram {
        header: TpHeader {
            name,
            owner,
            comment,
            prog_size: 0,
            created: String::new(),
            modified: String::new(),
            line_count: lines.len() as u32,
            memory_size: 0,
            group_mask: 1,
        },
        lines,
        positions,
        warnings: Vec::new(),
    }
}

fn capture_after(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let trimmed = line.trim();
        trimmed.strip_prefix(key).map(|rest| {
            rest.trim()
                .trim_start_matches('=')
                .trim()
                .trim_end_matches(';')
                .trim()
                .to_string()
        })
    })
}

fn capture_axis(body: &str, axis: char) -> Option<f64> {
    let key = format!("{axis}");
    for token in body.split(|c: char| c == ',' || c == '\n' || c == '\t') {
        let token = token.trim();
        if let Some(rest) = token.strip_prefix(&format!("{key} =")).or_else(|| token.strip_prefix(&format!("{key}="))) {
            let num = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim();
            if let Ok(val) = num.parse::<f64>() {
                return Some(val);
            }
        }
    }
    None
}

fn parse_motion_line(num: u32, content: &str, commented: bool, clean: &str) -> Option<TpLine> {
    let mut parts = clean.split_whitespace();
    let motion = parts.next()?;
    if !matches!(motion, "J" | "L" | "C" | "A") {
        return None;
    }
    let pos = parts.next()?;
    if !(pos.starts_with("P[") || pos.starts_with("PR[")) {
        return None;
    }
    let pos_type = if pos.starts_with("PR[") { "PR" } else { "P" };
    let idx_txt = pos
        .trim_start_matches("PR[")
        .trim_start_matches("P[")
        .trim_end_matches(']');
    let pos_index = if idx_txt == "..." {
        0
    } else {
        idx_txt.parse().ok()?
    };
    let spd_raw = parts.next().unwrap_or("100%");
    let term = parts.next().unwrap_or("FINE");
    let rest: String = parts.collect::<Vec<_>>().join(" ");
    let weld_action = if rest.to_ascii_lowercase().contains("weld start")
        || rest.to_ascii_lowercase().contains("arc start")
    {
        Some("start".into())
    } else if rest.to_ascii_lowercase().contains("weld end") || rest.to_ascii_lowercase().contains("arc end") {
        Some("end".into())
    } else {
        None
    };
    let (speed, speed_unit) = if spd_raw == "WELD_SPEED" {
        (0, "WELD_SPEED".to_string())
    } else {
        let num: String = spd_raw.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
        let unit = spd_raw[num.len()..].to_string();
        (
            num.parse::<f64>().unwrap_or(0.0) as u32,
            if unit.is_empty() { "%".into() } else { unit },
        )
    };
    Some(TpLine {
        line_number: num,
        orig_line_number: None,
        kind: "motion".into(),
        commented,
        text: content.to_string(),
        motion_type: Some(motion.to_string()),
        pos_type: Some(pos_type.into()),
        pos_index: Some(pos_index),
        speed: Some(speed),
        speed_unit: Some(speed_unit),
        term_type: Some(if term.starts_with("CNT") { "CNT".into() } else { "FINE".into() }),
        term_value: Some(if term.starts_with("CNT") {
            term[3..].parse().unwrap_or(0)
        } else {
            0
        }),
        term_note: None,
        weld_action,
        weld_params: None,
        remark_text: None,
        call_target: None,
        wait_sec: None,
    })
}
