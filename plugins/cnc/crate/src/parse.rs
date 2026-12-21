use serde::{Deserialize, Serialize};

pub const DEFAULT_FEED_MM_PER_MIN: f64 = 500.0;
pub const RAPID_FEED_MM_PER_MIN: f64 = 3000.0;
pub const DEFAULT_INSERT_LINE: &str = "G1 X0 Y0 Z0 F500";
pub const INCH_TO_MM: f64 = 25.4;
pub const FULL_CIRCLE_EPS: f64 = 1e-6;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeArc {
    pub cx: f64,
    pub cy: f64,
    pub cz: f64,
    pub clockwise: bool,
    pub plane: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeMotion {
    pub code: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub feed_mm_per_min: f64,
    #[serde(default)]
    pub arc: Option<GcodeArc>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeLine {
    pub line_number: u32,
    pub text: String,
    pub commented: bool,
    pub kind: String,
    #[serde(default)]
    pub motion: Option<GcodeMotion>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeProgram {
    pub name: String,
    pub lines: Vec<GcodeLine>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug)]
struct ModalState {
    motion: String,
    absolute: bool,
    metric: bool,
    plane: String,
    x: f64,
    y: f64,
    z: f64,
    feed: f64,
}

impl Default for ModalState {
    fn default() -> Self {
        Self {
            motion: "G0".into(),
            absolute: true,
            metric: true,
            plane: "xy".into(),
            x: 0.0,
            y: 0.0,
            z: 0.0,
            feed: DEFAULT_FEED_MM_PER_MIN,
        }
    }
}

#[derive(Clone, Debug)]
struct Word {
    letter: char,
    value: f64,
}

pub fn parse_gcode(filename: &str, text: &str) -> GcodeProgram {
    let mut program = GcodeProgram {
        name: program_name(filename),
        lines: Vec::new(),
        warnings: Vec::new(),
    };
    let mut modal = ModalState::default();
    for (idx, raw) in text.lines().enumerate() {
        let line_number = (idx + 1) as u32;
        let parsed = parse_line(line_number, raw, &mut modal, &mut program.warnings);
        program.lines.push(parsed);
    }
    program
}

pub fn program_text(program: &GcodeProgram) -> String {
    let mut out = program
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

pub fn reparse_program(program: &GcodeProgram) -> GcodeProgram {
    let mut next = parse_gcode(&program.name, &program_text(program));
    next.name = program.name.clone();
    next
}

fn program_name(filename: &str) -> String {
    std::path::Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("PROGRAM")
        .to_string()
}

fn parse_line(line_number: u32, raw: &str, modal: &mut ModalState, warnings: &mut Vec<String>) -> GcodeLine {
    let text = raw.trim_end().to_string();
    let stripped = strip_comments(raw);
    let trimmed = stripped.trim();
    if trimmed.is_empty() {
        return GcodeLine {
            line_number,
            text,
            commented: raw.trim_start().starts_with(';') || raw.trim_start().starts_with('('),
            kind: if raw.trim().is_empty() { "blank".into() } else { "comment".into() },
            motion: None,
        };
    }
    if trimmed == "%" {
        return other_line(line_number, text, "other");
    }

    let words = tokenize(trimmed);
    if words.is_empty() {
        return other_line(line_number, text, "other");
    }

    apply_modal_codes(&words, modal, warnings, line_number);

    let motion_code = words.iter().find_map(|word| motion_from_g(word)).or_else(|| {
        if has_axis_word(&words) {
            Some(modal.motion.clone())
        } else {
            None
        }
    });

    let Some(code) = motion_code else {
        return other_line(line_number, text, "other");
    };
    modal.motion = code.clone();

    if let Some(feed) = word_value(&words, 'F') {
        modal.feed = to_mm(feed, modal.metric);
    }

    let start = (modal.x, modal.y, modal.z);
    let target = resolve_target(&words, modal);
    modal.x = target.0;
    modal.y = target.1;
    modal.z = target.2;

    let feed = if code == "G0" {
        RAPID_FEED_MM_PER_MIN
    } else {
        modal.feed
    };
    let arc = if code == "G2" || code == "G3" {
        build_arc(&words, start, target, modal, code == "G2", warnings, line_number)
    } else {
        None
    };

    GcodeLine {
        line_number,
        text,
        commented: false,
        kind: "motion".into(),
        motion: Some(GcodeMotion {
            code,
            x: target.0,
            y: target.1,
            z: target.2,
            feed_mm_per_min: feed,
            arc,
        }),
    }
}

fn other_line(line_number: u32, text: String, kind: &str) -> GcodeLine {
    GcodeLine {
        line_number,
        text,
        commented: false,
        kind: kind.into(),
        motion: None,
    }
}

fn strip_comments(raw: &str) -> String {
    let mut out = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == ';' {
            break;
        }
        if ch == '(' {
            for next in chars.by_ref() {
                if next == ')' {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn tokenize(line: &str) -> Vec<Word> {
    let mut words = Vec::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_ascii_alphabetic() {
            let letter = ch.to_ascii_uppercase();
            i += 1;
            let start = i;
            if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
                i += 1;
            }
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            if start == i {
                continue;
            }
            if let Ok(value) = chars[start..i].iter().collect::<String>().parse::<f64>() {
                words.push(Word { letter, value });
            }
            continue;
        }
        i += 1;
    }
    words
}

fn apply_modal_codes(words: &[Word], modal: &mut ModalState, warnings: &mut Vec<String>, line_number: u32) {
    for word in words {
        if word.letter != 'G' {
            continue;
        }
        let code = word.value.round() as i32;
        match code {
            0 | 1 | 2 | 3 => modal.motion = format!("G{code}"),
            17 => modal.plane = "xy".into(),
            18 => modal.plane = "xz".into(),
            19 => modal.plane = "yz".into(),
            20 => modal.metric = false,
            21 => modal.metric = true,
            90 => modal.absolute = true,
            91 => modal.absolute = false,
            54..=59 | 40 | 49 | 80 | 94 => {}
            _ => warnings.push(format!("Line {line_number}: unsupported G{code} kept as text.")),
        }
    }
}

fn motion_from_g(word: &Word) -> Option<String> {
    if word.letter != 'G' {
        return None;
    }
    match word.value.round() as i32 {
        0 => Some("G0".into()),
        1 => Some("G1".into()),
        2 => Some("G2".into()),
        3 => Some("G3".into()),
        _ => None,
    }
}

fn has_axis_word(words: &[Word]) -> bool {
    words.iter().any(|word| matches!(word.letter, 'X' | 'Y' | 'Z'))
}

fn word_value(words: &[Word], letter: char) -> Option<f64> {
    words.iter().rev().find(|word| word.letter == letter).map(|word| word.value)
}

fn to_mm(value: f64, metric: bool) -> f64 {
    if metric {
        value
    } else {
        value * INCH_TO_MM
    }
}

fn resolve_target(words: &[Word], modal: &ModalState) -> (f64, f64, f64) {
    let axis = |letter: char, current: f64| {
        let Some(raw) = word_value(words, letter) else {
            return current;
        };
        let value = to_mm(raw, modal.metric);
        if modal.absolute {
            value
        } else {
            current + value
        }
    };
    (axis('X', modal.x), axis('Y', modal.y), axis('Z', modal.z))
}

fn build_arc(
    words: &[Word],
    start: (f64, f64, f64),
    end: (f64, f64, f64),
    modal: &ModalState,
    clockwise: bool,
    warnings: &mut Vec<String>,
    line_number: u32,
) -> Option<GcodeArc> {
    if let (Some(i), Some(j), Some(k)) = (
        word_value(words, 'I').map(|v| to_mm(v, modal.metric)),
        word_value(words, 'J').map(|v| to_mm(v, modal.metric)),
        word_value(words, 'K').map(|v| to_mm(v, modal.metric)),
    ) {
        return Some(GcodeArc {
            cx: start.0 + i,
            cy: start.1 + j,
            cz: start.2 + k,
            clockwise,
            plane: modal.plane.clone(),
        });
    }
    let i = word_value(words, 'I').map(|v| to_mm(v, modal.metric)).unwrap_or(0.0);
    let j = word_value(words, 'J').map(|v| to_mm(v, modal.metric)).unwrap_or(0.0);
    let k = word_value(words, 'K').map(|v| to_mm(v, modal.metric)).unwrap_or(0.0);
    if word_value(words, 'I').is_some() || word_value(words, 'J').is_some() || word_value(words, 'K').is_some() {
        return Some(GcodeArc {
            cx: start.0 + i,
            cy: start.1 + j,
            cz: start.2 + k,
            clockwise,
            plane: modal.plane.clone(),
        });
    }
    if let Some(radius) = word_value(words, 'R').map(|v| to_mm(v, modal.metric)) {
        return arc_from_radius(start, end, radius, clockwise, &modal.plane, warnings, line_number);
    }
    warnings.push(format!("Line {line_number}: arc needs IJK or R; drawn as a line."));
    None
}

fn arc_from_radius(
    start: (f64, f64, f64),
    end: (f64, f64, f64),
    radius: f64,
    clockwise: bool,
    plane: &str,
    warnings: &mut Vec<String>,
    line_number: u32,
) -> Option<GcodeArc> {
    let (sx, sy, ex, ey) = match plane {
        "xz" => (start.0, start.2, end.0, end.2),
        "yz" => (start.1, start.2, end.1, end.2),
        _ => (start.0, start.1, end.0, end.1),
    };
    let dx = ex - sx;
    let dy = ey - sy;
    let chord = (dx * dx + dy * dy).sqrt();
    if chord < FULL_CIRCLE_EPS || radius.abs() < FULL_CIRCLE_EPS {
        warnings.push(format!("Line {line_number}: invalid arc radius."));
        return None;
    }
    let half = chord / 2.0;
    let height_sq = radius * radius - half * half;
    if height_sq < -FULL_CIRCLE_EPS {
        warnings.push(format!("Line {line_number}: arc radius is smaller than the chord."));
        return None;
    }
    let height = height_sq.max(0.0).sqrt();
    let mx = (sx + ex) / 2.0;
    let my = (sy + ey) / 2.0;
    let ux = -dy / chord;
    let uy = dx / chord;
    let long_arc = radius < 0.0;
    let sign = if clockwise ^ long_arc { -1.0 } else { 1.0 };
    let cx = mx + ux * height * sign;
    let cy = my + uy * height * sign;
    let (cx3, cy3, cz3) = match plane {
        "xz" => (cx, start.1, cy),
        "yz" => (start.0, cx, cy),
        _ => (cx, cy, start.2),
    };
    Some(GcodeArc {
        cx: cx3,
        cy: cy3,
        cz: cz3,
        clockwise,
        plane: plane.into(),
    })
}

pub fn format_motion_text(motion: &GcodeMotion, start: (f64, f64, f64)) -> String {
    let mut parts = vec![motion.code.clone()];
    parts.push(format!("X{:.3}", motion.x));
    parts.push(format!("Y{:.3}", motion.y));
    parts.push(format!("Z{:.3}", motion.z));
    if motion.code != "G0" {
        parts.push(format!("F{:.1}", motion.feed_mm_per_min));
    }
    if let Some(arc) = &motion.arc {
        parts.push(format!("I{:.3}", arc.cx - start.0));
        parts.push(format!("J{:.3}", arc.cy - start.1));
        parts.push(format!("K{:.3}", arc.cz - start.2));
    }
    parts.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rapid_feed_and_arc() {
        let program = parse_gcode(
            "plate.nc",
            "G21 G90\nG0 X0 Y0 Z5\nG1 Z-1 F200\nG1 X10 Y0\nG2 X10 Y10 I0 J5\nM5\n",
        );
        assert_eq!(program.lines.len(), 6);
        let rapid = program.lines[1].motion.as_ref().unwrap();
        assert_eq!(rapid.code, "G0");
        assert_eq!(rapid.z, 5.0);
        let cut = program.lines[3].motion.as_ref().unwrap();
        assert_eq!(cut.x, 10.0);
        assert_eq!(cut.feed_mm_per_min, 200.0);
        let arc = program.lines[4].motion.as_ref().unwrap().arc.as_ref().unwrap();
        assert!((arc.cx - 10.0).abs() < 1e-9);
        assert!((arc.cy - 5.0).abs() < 1e-9);
        assert!(arc.clockwise);
    }

    #[test]
    fn incremental_and_inch_units() {
        let program = parse_gcode("inch.nc", "G20 G91\nG1 X1 Y0 F10\n");
        let motion = program.lines[1].motion.as_ref().unwrap();
        assert!((motion.x - 25.4).abs() < 1e-9);
        assert!((motion.feed_mm_per_min - 254.0).abs() < 1e-9);
    }
}
