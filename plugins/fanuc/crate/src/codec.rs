use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use thiserror::Error;

const MAGIC: &[u8] = b"\xFE\xEF";
const CONTAINER_VERSION: u16 = 1;
const CONTAINER_HEADER_SIZE: usize = 8;
const LZSS_WINDOW_SIZE: usize = 4096;
const LZSS_WINDOW_MASK: usize = 0x0FFF;
const LZSS_INITIAL_POS: usize = 4078;
const LZSS_MAX_MATCH: usize = 18;
const LZSS_MIN_MATCH: usize = 3;
const SECTION_MARKER: &[u8] = b"\xFF\xFF";
const SECTION_ATTR: u8 = 0x01;
const SECTION_MN: u8 = 0x02;
const SECTION_POS: u8 = 0x03;
const ATTR_NAME_OFFSET: usize = 0x04;
const ATTR_NAME_LEN: usize = 36;
const ATTR_OWNER_OFFSET: usize = 0x2F;
const ATTR_OWNER_LEN: usize = 8;
const ATTR_COMMENT_OFFSET: usize = 0x39;
const ATTR_COMMENT_LEN: usize = 18;
const ATTR_PROG_SIZE_OFFSET: usize = 0x4B;
const ATTR_CREATE_OFFSET: usize = 0x4F;
const ATTR_MODIFIED_OFFSET: usize = 0x53;
const ATTR_LINE_COUNT_OFFSET: usize = 0x5B;
const ATTR_MEM_SIZE_OFFSET: usize = 0x5F;
const ATTR_GROUP_MASK_OFFSET: usize = 0x72;
const ATTR_MN_START: usize = 0x7E;
const OPCODE_REMARK: u8 = 0x1E;
const OPCODE_COMMENT_WRAPPER: u8 = 0x48;
const OPCODE_IF: u8 = 0x78;
const OPCODE_WAIT_TIME: u8 = 0x7B;
const OPCODE_WAIT_COND: u8 = 0x7C;
const OPCODE_JMP: u8 = 0x7E;
const OPCODE_LBL: u8 = 0x80;
const OPCODE_CALL: u8 = 0x81;
const OPCODE_MACRO: u8 = 0x87;
const OPCODE_PAYLOAD: u8 = 0x95;
const OPCODE_MOTION: u8 = 0xFE;
const OPCODE_BLANK: u8 = 0xFF;
const MOTION_OPTION_WELD: u8 = 0x96;
const WELD_SUB_START: u8 = 0x07;
const WELD_SUB_END: u8 = 0x08;
const TERM_CNT_FLAG: u8 = 0x80;
const DOS_EPOCH_YEAR: i32 = 1980;
const JOINT_RECORD_LEN: usize = 32;
const CART_RECORD_MIN_LEN: usize = 36;
const DEFAULT_CART_POS_TEMPLATE: [u8; 36] = [
    0x00, 0x00, 0x01, 0x00, 0x20, 0x12, 0x00, 0x11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0x00, 0x00, 0x00, 0x31,
];
const DEFAULT_TRAILER: &[u8] = b"\xff\xff\x04\xff\xff";
const DEFAULT_OWNER: &[u8] = b"CELLCAM";

#[derive(Debug, Error)]
#[error("{0}")]
pub struct TpCodecError(pub String);

type CodecResult<T> = Result<T, TpCodecError>;

fn err(msg: impl Into<String>) -> TpCodecError {
    TpCodecError(msg.into())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TpHeader {
    pub name: String,
    pub owner: String,
    pub comment: String,
    pub prog_size: u32,
    pub created: String,
    pub modified: String,
    pub line_count: u32,
    pub memory_size: u32,
    pub group_mask: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TpLine {
    pub line_number: u32,
    #[serde(default)]
    pub orig_line_number: Option<u32>,
    pub kind: String,
    pub commented: bool,
    pub text: String,
    #[serde(default)]
    pub motion_type: Option<String>,
    #[serde(default)]
    pub pos_type: Option<String>,
    #[serde(default)]
    pub pos_index: Option<u32>,
    #[serde(default)]
    pub speed: Option<u32>,
    #[serde(default)]
    pub speed_unit: Option<String>,
    #[serde(default)]
    pub term_type: Option<String>,
    #[serde(default)]
    pub term_value: Option<u32>,
    #[serde(default)]
    pub term_note: Option<String>,
    #[serde(default)]
    pub weld_action: Option<String>,
    #[serde(default)]
    pub weld_params: Option<[u32; 2]>,
    #[serde(default)]
    pub remark_text: Option<String>,
    #[serde(default)]
    pub call_target: Option<String>,
    #[serde(default)]
    pub wait_sec: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TpProgram {
    pub header: TpHeader,
    pub lines: Vec<TpLine>,
    pub positions: BTreeMap<String, Value>,
    pub warnings: Vec<String>,
}

fn read_u16(data: &[u8], offset: usize) -> CodecResult<u16> {
    data.get(offset..offset + 2)
        .and_then(|s| s.try_into().ok())
        .map(u16::from_be_bytes)
        .ok_or_else(|| err("truncated u16"))
}

fn read_u32(data: &[u8], offset: usize) -> CodecResult<u32> {
    data.get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(u32::from_be_bytes)
        .ok_or_else(|| err("truncated u32"))
}

fn read_f32(data: &[u8], offset: usize) -> CodecResult<f32> {
    data.get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(f32::from_be_bytes)
        .ok_or_else(|| err("truncated f32"))
}

fn read_cstr(data: &[u8], offset: usize) -> (String, usize) {
    if offset >= data.len() {
        return (String::new(), data.len());
    }
    if let Some(end) = data[offset..].iter().position(|b| *b == 0) {
        (
            String::from_utf8_lossy(&data[offset..offset + end]).into_owned(),
            offset + end + 1,
        )
    } else {
        (String::from_utf8_lossy(&data[offset..]).into_owned(), data.len())
    }
}

fn read_fixed_ascii(data: &[u8], offset: usize, length: usize) -> String {
    let end = (offset + length).min(data.len());
    if offset >= data.len() {
        return String::new();
    }
    let chunk = &data[offset..end];
    let nul = chunk.iter().position(|b| *b == 0).unwrap_or(chunk.len());
    String::from_utf8_lossy(&chunk[..nul]).into_owned()
}

fn format_dos_dt(packed: u32) -> String {
    let year = ((packed >> 25) & 0x7F) as i32 + DOS_EPOCH_YEAR;
    let month = (packed >> 21) & 0x0F;
    let day = (packed >> 16) & 0x1F;
    let hour = (packed >> 11) & 0x1F;
    let minute = (packed >> 5) & 0x3F;
    let second = (packed & 0x1F) * 2;
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}")
}

fn pack_dos_now() -> [u8; 4] {
    let now = chrono_like_now();
    let year = (now.0 - DOS_EPOCH_YEAR).clamp(0, 127) as u32;
    let dos_date = (year << 9) | ((now.1 as u32) << 5) | now.2 as u32;
    let dos_time = ((now.3 as u32) << 11) | ((now.4 as u32) << 5) | (now.5 as u32 / 2);
    ((dos_date << 16) | dos_time).to_be_bytes()
}

fn chrono_like_now() -> (i32, u32, u32, u32, u32, u32) {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Local-enough UTC stamp; codec only needs a monotonic DOS timestamp.
    let days = secs.div_euclid(86400);
    let tod = secs.rem_euclid(86400) as u32;
    let hour = tod / 3600;
    let minute = (tod % 3600) / 60;
    let second = tod % 60;
    let (year, month, day) = civil_from_days(days);
    (year, month, day, hour, minute, second)
}

fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year as i32, m as u32, d as u32)
}

pub fn decompress_tp(data: &[u8]) -> CodecResult<Vec<u8>> {
    if data.len() < CONTAINER_HEADER_SIZE || &data[..2] != MAGIC {
        return Err(err("Invalid .TP header signature."));
    }
    let expected_len = read_u32(data, 4)? as usize;
    let mut window = vec![0u8; LZSS_WINDOW_SIZE];
    let mut out = Vec::with_capacity(expected_len);
    let mut write_pos = LZSS_INITIAL_POS;
    let mut idx = CONTAINER_HEADER_SIZE;
    let mut flags = 0u32;

    while idx < data.len() && out.len() < expected_len {
        flags >>= 1;
        if flags & 0x100 == 0 {
            flags = data[idx] as u32 | 0xFF00;
            idx += 1;
        }
        if flags & 1 == 1 {
            if idx >= data.len() {
                break;
            }
            let ch = data[idx];
            idx += 1;
            out.push(ch);
            window[write_pos] = ch;
            write_pos = (write_pos + 1) & LZSS_WINDOW_MASK;
            continue;
        }
        if idx + 1 >= data.len() {
            break;
        }
        let b1 = data[idx];
        let b2 = data[idx + 1];
        idx += 2;
        let match_pos = (b1 as usize) | (((b2 as usize) & 0xF0) << 4);
        let match_len = ((b2 as usize) & 0x0F) + LZSS_MIN_MATCH;
        for k in 0..match_len {
            if out.len() >= expected_len {
                break;
            }
            let ch = window[(match_pos + k) & LZSS_WINDOW_MASK];
            out.push(ch);
            window[write_pos] = ch;
            write_pos = (write_pos + 1) & LZSS_WINDOW_MASK;
        }
    }
    if out.len() != expected_len {
        return Err(err(format!(
            "LZSS size mismatch: expected {expected_len}, got {}.",
            out.len()
        )));
    }
    Ok(out)
}

fn push_window_byte(
    window: &mut [u8],
    trigrams: &mut HashMap<[u8; 3], Vec<usize>>,
    pos: usize,
    value: u8,
) {
    window[pos] = value;
    let p2 = (pos + LZSS_WINDOW_SIZE - 2) & LZSS_WINDOW_MASK;
    let p1 = (pos + LZSS_WINDOW_SIZE - 1) & LZSS_WINDOW_MASK;
    let key = [window[p2], window[p1], value];
    let bucket = trigrams.entry(key).or_default();
    bucket.push(p2);
    if bucket.len() > 32 {
        bucket.remove(0);
    }
}

pub fn compress_tp(raw: &[u8]) -> Vec<u8> {
    let mut window = vec![0u8; LZSS_WINDOW_SIZE];
    let mut write_pos = LZSS_INITIAL_POS;
    let mut trigrams: HashMap<[u8; 3], Vec<usize>> = HashMap::new();
    trigrams.insert([0, 0, 0], vec![0]);
    let mut encoded = Vec::new();
    let mut in_idx = 0;
    let total = raw.len();

    while in_idx < total {
        let mut flag_byte = 0u8;
        let mut chunk = Vec::new();
        for bit in 0..8 {
            if in_idx >= total {
                break;
            }
            let mut best_len = 0usize;
            let mut best_pos = 0usize;
            let remaining = LZSS_MAX_MATCH.min(total - in_idx);
            if remaining >= LZSS_MIN_MATCH {
                let key = [raw[in_idx], raw[in_idx + 1], raw[in_idx + 2]];
                if let Some(candidates) = trigrams.get(&key) {
                    for pos in candidates.iter().rev() {
                        let dist = (write_pos + LZSS_WINDOW_SIZE - pos) & LZSS_WINDOW_MASK;
                        if dist == 0 {
                            continue;
                        }
                        let max_check = remaining.min(dist);
                        if max_check < LZSS_MIN_MATCH {
                            continue;
                        }
                        let mut mlen = 0;
                        while mlen < max_check
                            && window[(pos + mlen) & LZSS_WINDOW_MASK] == raw[in_idx + mlen]
                        {
                            mlen += 1;
                        }
                        if mlen > best_len {
                            best_len = mlen;
                            best_pos = *pos;
                            if best_len == remaining {
                                break;
                            }
                        }
                    }
                }
            }
            if best_len >= LZSS_MIN_MATCH {
                chunk.push((best_pos & 0xFF) as u8);
                chunk.push((((best_pos >> 4) & 0xF0) | (best_len - LZSS_MIN_MATCH)) as u8);
                for k in 0..best_len {
                    push_window_byte(&mut window, &mut trigrams, write_pos, raw[in_idx + k]);
                    write_pos = (write_pos + 1) & LZSS_WINDOW_MASK;
                }
                in_idx += best_len;
            } else {
                flag_byte |= 1 << bit;
                let lit = raw[in_idx];
                chunk.push(lit);
                push_window_byte(&mut window, &mut trigrams, write_pos, lit);
                write_pos = (write_pos + 1) & LZSS_WINDOW_MASK;
                in_idx += 1;
            }
        }
        encoded.push(flag_byte);
        encoded.extend(chunk);
    }

    let mut out = Vec::with_capacity(8 + encoded.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&CONTAINER_VERSION.to_be_bytes());
    out.extend_from_slice(&(raw.len() as u32).to_be_bytes());
    out.extend(encoded);
    out
}

fn motion_code_to_str(code: u8) -> String {
    match code {
        0x01 => "J".into(),
        0x02 => "L".into(),
        0x03 => "C".into(),
        0x06 => "A".into(),
        other => format!("M{other}"),
    }
}

fn motion_str_to_code(text: &str) -> Option<u8> {
    match text {
        "J" => Some(0x01),
        "L" => Some(0x02),
        "C" => Some(0x03),
        "A" => Some(0x06),
        _ => None,
    }
}

fn speed_unit_to_str(code: u8) -> String {
    match code {
        0x00 => "%".into(),
        0x01 => "mm/sec".into(),
        0x02 => "cm/min".into(),
        0x03 => "inch/min".into(),
        0x04 => "deg/sec".into(),
        0x05 => "sec".into(),
        0x06 => "msec".into(),
        0xC2 => "WELD_SPEED".into(),
        _ => String::new(),
    }
}

fn speed_unit_to_code(text: &str) -> Option<u8> {
    match text {
        "%" => Some(0x00),
        "mm/sec" => Some(0x01),
        "cm/min" => Some(0x02),
        "inch/min" => Some(0x03),
        "deg/sec" => Some(0x04),
        "sec" => Some(0x05),
        "msec" => Some(0x06),
        "WELD_SPEED" => Some(0xC2),
        _ => None,
    }
}

fn decode_operand(body: &[u8], cursor: &mut usize) -> CodecResult<String> {
    if *cursor >= body.len() {
        return Ok(String::new());
    }
    let tag = body[*cursor];
    *cursor += 1;
    if tag == 0x01 {
        let fmt = *body.get(*cursor).ok_or_else(|| err("truncated const"))?;
        *cursor += 1;
        if fmt == 0x01 {
            let val = *body.get(*cursor).ok_or_else(|| err("truncated i8"))? as i8;
            *cursor += 1;
            return Ok(val.to_string());
        }
        if fmt == 0x02 {
            let val = i32::from_be_bytes(
                body.get(*cursor..*cursor + 4)
                    .ok_or_else(|| err("truncated i32"))?
                    .try_into()
                    .unwrap(),
            );
            *cursor += 4;
            return Ok(val.to_string());
        }
        if fmt == 0x03 {
            let val = read_f32(body, *cursor)?;
            *cursor += 4;
            let text = format!("{val:.3}");
            return Ok(text.trim_end_matches('0').trim_end_matches('.').to_string());
        }
        return Ok(format!("CONST({fmt})"));
    }
    if tag == 0x32 {
        let ev = *body.get(*cursor).ok_or_else(|| err("truncated enum"))?;
        *cursor += 1;
        return Ok(match ev {
            0x00 => "OFF".into(),
            0x01 => "ON".into(),
            0x07 => "LPOS".into(),
            other => format!("ENUM({other})"),
        });
    }
    let name = match tag {
        0x03 => "R",
        0x04 => "PR",
        0x0A => "DI",
        0x0F => "DO",
        0x17 => "GO",
        0x7F => "LBL",
        _ => return Ok(format!("OP(0x{tag:02X})")),
    };
    *cursor += 1;
    let idx = read_u16(body, *cursor)?;
    *cursor += 2;
    if tag == 0x7F && idx & 0x8000 != 0 {
        return Ok(format!("{name}[*{}]", idx & 0x7FFF));
    }
    if tag == 0x04 && *cursor < body.len() && body[*cursor] == 0x02 {
        *cursor += 1;
        let elem = read_u16(body, *cursor)?;
        *cursor += 2;
        return Ok(format!("{name}[{idx},{elem}]"));
    }
    Ok(format!("{name}[{idx}]"))
}

fn operator_text(code: u8) -> &'static str {
    match code {
        0x64 | 0x6B => "=",
        0x65 => "+",
        0x66 => "-",
        0x71 => "AND",
        0x72 => "OR",
        _ => "=",
    }
}

fn decode_condition(body: &[u8], cursor: &mut usize) -> CodecResult<String> {
    let mut parts = Vec::new();
    while *cursor < body.len() {
        let lhs = decode_operand(body, cursor)?;
        let op = *body.get(*cursor).ok_or_else(|| err("truncated operator"))?;
        *cursor += 1;
        let rhs = decode_operand(body, cursor)?;
        parts.push(format!("{lhs}{}{rhs}", operator_text(op)));
        if *cursor >= body.len() || (body[*cursor] != 0x71 && body[*cursor] != 0x72) {
            break;
        }
        parts.push(operator_text(body[*cursor]).to_string());
        *cursor += 1;
    }
    Ok(parts.join(" "))
}

fn decode_weld_suffix(body: &[u8], offset: usize) -> Option<(String, Option<String>, Option<[u32; 2]>)> {
    if offset >= body.len() || body[offset] != MOTION_OPTION_WELD {
        return None;
    }
    if offset + 11 > body.len() {
        return Some(("Weld Option".into(), None, None));
    }
    let sub = body[offset + 4];
    let p1 = if body[offset + 5] != 0x02 {
        u16::from_be_bytes([body[offset + 5], body[offset + 6]])
    } else {
        u16::from_be_bytes([body[offset + 6], body[offset + 7]])
    } as u32;
    let p2 = u16::from_be_bytes([body[offset + 9], body[offset + 10]]) as u32;
    if sub == WELD_SUB_START {
        return Some((format!("Weld Start[{p1},{p2}]"), Some("start".into()), Some([p1, p2])));
    }
    if sub == WELD_SUB_END {
        return Some((format!("Weld End[{p1},{p2}]"), Some("end".into()), Some([p1, p2])));
    }
    Some((format!("Weld Op[{sub}]"), None, None))
}

fn blank_line(line_number: u32, commented: bool) -> TpLine {
    TpLine {
        line_number,
        orig_line_number: Some(line_number),
        kind: "blank".into(),
        commented,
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
    }
}

fn decode_instruction(body: &[u8], line_number: u32, commented: bool) -> CodecResult<TpLine> {
    if body.is_empty() || (body.len() == 1 && body[0] == OPCODE_BLANK) {
        return Ok(blank_line(line_number, commented));
    }
    let op = body[0];
    if op == OPCODE_COMMENT_WRAPPER && body.len() > 1 {
        return decode_instruction(&body[1..], line_number, true);
    }
    if op == OPCODE_MOTION && body.len() >= 10 {
        let mtype = motion_code_to_str(body[1]);
        let ptype = if body[2] == 0x01 { "PR" } else { "P" };
        let pos_idx = read_u16(body, 3)? as u32;
        let speed = read_u16(body, 5)? as u32;
        let spd_unit = speed_unit_to_str(body[7]);
        let term_byte = body[8];
        let term_val = body[9] as u32;
        let is_cnt = term_byte & TERM_CNT_FLAG != 0;
        let pos_label = if pos_idx == 0 { "...".into() } else { pos_idx.to_string() };
        let spd_text = if spd_unit == "WELD_SPEED" {
            "WELD_SPEED".into()
        } else {
            format!("{speed}{spd_unit}")
        };
        let term_text = if is_cnt {
            format!("CNT{term_val}")
        } else {
            "FINE".into()
        };
        let suffix = decode_weld_suffix(body, 10);
        let suffix_text = suffix
            .as_ref()
            .map(|s| format!(" {}", s.0))
            .unwrap_or_default();
        let prefix = if commented { "//" } else { "" };
        return Ok(TpLine {
            line_number,
            orig_line_number: Some(line_number),
            kind: "motion".into(),
            commented,
            text: format!("{prefix}{mtype} {ptype}[{pos_label}] {spd_text} {term_text}{suffix_text}"),
            motion_type: Some(mtype),
            pos_type: Some(ptype.into()),
            pos_index: Some(pos_idx),
            speed: Some(speed),
            speed_unit: Some(spd_unit),
            term_type: Some(if is_cnt { "CNT".into() } else { "FINE".into() }),
            term_value: Some(term_val),
            term_note: if !is_cnt && term_val > 0 {
                Some(format!("term=0x00, tval={term_val}"))
            } else {
                None
            },
            weld_action: suffix.as_ref().and_then(|s| s.1.clone()),
            weld_params: suffix.as_ref().and_then(|s| s.2),
            remark_text: None,
            call_target: None,
            wait_sec: None,
        });
    }

    let prefix = if commented { "//" } else { "" };
    let mut line = blank_line(line_number, commented);
    if op == OPCODE_REMARK {
        let (txt, _) = read_cstr(body, 1);
        line.kind = "remark".into();
        line.remark_text = Some(txt.clone());
        line.text = format!("{prefix}!{txt}");
        return Ok(line);
    }
    if op == OPCODE_CALL && body.len() >= 3 {
        let (target, _) = read_cstr(body, 2);
        line.kind = "call".into();
        line.call_target = Some(target.clone());
        line.text = format!("{prefix}CALL {target}");
        return Ok(line);
    }
    if op == OPCODE_LBL && body.len() >= 4 {
        let num = read_u16(body, 2)?;
        let (lbl_name, _) = read_cstr(body, 4);
        let star = if num & 0x8000 != 0 { "*" } else { "" };
        let suffix = if lbl_name.is_empty() {
            String::new()
        } else {
            format!(":{lbl_name}")
        };
        line.kind = "lbl".into();
        line.text = format!("{prefix}LBL[{star}{}{suffix}]", num & 0x7FFF);
        return Ok(line);
    }
    if op == OPCODE_JMP {
        let mut cur = 1;
        line.kind = "jmp".into();
        line.text = format!("{prefix}JMP {}", decode_operand(body, &mut cur)?);
        return Ok(line);
    }
    if op == OPCODE_WAIT_TIME && body.len() >= 4 {
        let sec = read_u16(body, 2)? as f64 / 100.0;
        line.kind = "wait".into();
        line.wait_sec = Some(sec);
        line.text = format!("{prefix}WAIT   {sec:.2}(sec)");
        return Ok(line);
    }
    if op == OPCODE_WAIT_COND {
        let mut cur = 1;
        line.kind = "wait".into();
        line.text = format!("{prefix}WAIT {}", decode_condition(body, &mut cur)?);
        return Ok(line);
    }
    if op == OPCODE_IF {
        let mut cur = 1;
        let cond = decode_condition(body, &mut cur)?;
        let act = decode_instruction(&body[cur..], line_number, false)?;
        line.kind = "if".into();
        line.text = format!("{prefix}IF {cond},{}", act.text);
        return Ok(line);
    }
    if op == OPCODE_MACRO && body.len() >= 3 {
        let (mname, _) = read_cstr(body, 2);
        line.kind = "macro".into();
        line.text = format!("{prefix}{mname}");
        return Ok(line);
    }
    if op == OPCODE_PAYLOAD && body.len() >= 6 {
        let val = read_u16(body, 4)?;
        line.kind = "payload".into();
        line.text = format!("{prefix}PAYLOAD[{val}]");
        return Ok(line);
    }
    if matches!(op, 0x03 | 0x04 | 0x0A | 0x0F | 0x17 | 0x7F) {
        let mut cur = 0;
        let lhs = decode_operand(body, &mut cur)?;
        if cur < body.len() && body[cur] == 0x64 {
            cur += 1;
            let mut rhs = decode_operand(body, &mut cur)?;
            while cur < body.len() && matches!(body[cur], 0x64 | 0x65 | 0x66 | 0x6B | 0x71 | 0x72) {
                let arith = operator_text(body[cur]);
                cur += 1;
                rhs.push_str(arith);
                rhs.push_str(&decode_operand(body, &mut cur)?);
            }
            line.kind = "assign".into();
            line.text = format!("{prefix}{lhs}={rhs}");
            return Ok(line);
        }
    }
    line.kind = "unknown".into();
    line.text = format!("{prefix}OP_0x{op:02X}");
    Ok(line)
}

fn decode_pos_record(rec: &[u8]) -> Option<Value> {
    if rec.len() < JOINT_RECORD_LEN {
        return None;
    }
    let pid = u16::from_be_bytes([rec[0], rec[1]]) as u32;
    let group = rec[2];
    let uf = (rec[7] >> 4) & 0x0F;
    let ut = rec[7] & 0x0F;
    if rec.len() == JOINT_RECORD_LEN {
        let joints: Vec<f64> = (0..6)
            .map(|i| f32::from_be_bytes(rec[8 + i * 4..12 + i * 4].try_into().unwrap()).to_degrees() as f64)
            .collect();
        return Some(json!({
            "id": pid, "kind": "joint", "group": group, "uf": uf, "ut": ut, "joints": joints
        }));
    }
    if rec.len() < CART_RECORD_MIN_LEN {
        return None;
    }
    let x = f32::from_be_bytes(rec[8..12].try_into().unwrap()) as f64;
    let y = f32::from_be_bytes(rec[12..16].try_into().unwrap()) as f64;
    let z = f32::from_be_bytes(rec[16..20].try_into().unwrap()) as f64;
    let w = f32::from_be_bytes(rec[20..24].try_into().unwrap()) as f64;
    let p = f32::from_be_bytes(rec[24..28].try_into().unwrap()) as f64;
    let r = f32::from_be_bytes(rec[28..32].try_into().unwrap()) as f64;
    let turns = [rec[32] as i8, rec[33] as i8, rec[34] as i8];
    let ext = if rec.len() >= 44 {
        Some(f32::from_be_bytes(rec[40..44].try_into().unwrap()).to_degrees() as f64)
    } else {
        None
    };
    Some(json!({
        "id": pid, "kind": "cartesian", "group": group, "uf": uf, "ut": ut,
        "x": x, "y": y, "z": z, "w": w, "p": p, "r": r,
        "turns": turns, "configByte": rec[35], "extAxisDeg": ext
    }))
}

struct Sections {
    attr: Vec<u8>,
    mn_records: Vec<Vec<u8>>,
    pos_records: Vec<Vec<u8>>,
    trailer: Vec<u8>,
}

fn split_sections(raw: &[u8]) -> CodecResult<Sections> {
    let mut mn_records = Vec::new();
    let mut offset = ATTR_MN_START;
    while offset + 1 < raw.len() && raw[offset..offset + 2] != *SECTION_MARKER {
        let rlen = read_u16(raw, offset)? as usize;
        offset += 2;
        if offset + rlen > raw.len() {
            return Err(err("Truncated /MN record."));
        }
        mn_records.push(raw[offset..offset + rlen].to_vec());
        offset += rlen;
    }
    if offset + 2 >= raw.len() || raw[offset..offset + 2] != *SECTION_MARKER || raw[offset + 2] != SECTION_POS {
        return Err(err("Missing /POS section marker."));
    }
    let mut pos_records = Vec::new();
    offset += 3;
    while offset + 1 < raw.len() && raw[offset..offset + 2] != *SECTION_MARKER {
        let plen = read_u16(raw, offset)? as usize;
        offset += 2;
        if offset + plen > raw.len() {
            return Err(err("Truncated /POS record."));
        }
        pos_records.push(raw[offset..offset + plen].to_vec());
        offset += plen;
    }
    Ok(Sections {
        attr: raw[..ATTR_MN_START.min(raw.len())].to_vec(),
        mn_records,
        pos_records,
        trailer: raw[offset..].to_vec(),
    })
}

pub fn parse_tp(data: &[u8]) -> CodecResult<TpProgram> {
    let raw = if data.starts_with(MAGIC) {
        decompress_tp(data)?
    } else {
        data.to_vec()
    };
    let sections = split_sections(&raw)?;
    let header = TpHeader {
        name: read_fixed_ascii(&raw, ATTR_NAME_OFFSET, ATTR_NAME_LEN),
        owner: read_fixed_ascii(&raw, ATTR_OWNER_OFFSET, ATTR_OWNER_LEN),
        comment: read_fixed_ascii(&raw, ATTR_COMMENT_OFFSET, ATTR_COMMENT_LEN),
        prog_size: read_u32(&raw, ATTR_PROG_SIZE_OFFSET).unwrap_or(0),
        created: format_dos_dt(read_u32(&raw, ATTR_CREATE_OFFSET).unwrap_or(0)),
        modified: format_dos_dt(read_u32(&raw, ATTR_MODIFIED_OFFSET).unwrap_or(0)),
        line_count: read_u32(&raw, ATTR_LINE_COUNT_OFFSET).unwrap_or(0),
        memory_size: read_u32(&raw, ATTR_MEM_SIZE_OFFSET).unwrap_or(0),
        group_mask: *raw.get(ATTR_GROUP_MASK_OFFSET).unwrap_or(&1),
    };
    let mut warnings = Vec::new();
    let mut lines = Vec::new();
    for (idx, rec) in sections.mn_records.iter().enumerate() {
        let decoded = decode_instruction(rec, (idx + 1) as u32, false)?;
        if decoded.kind == "unknown" {
            warnings.push(format!("Line {}: unsupported opcode {}", idx + 1, decoded.text));
        }
        lines.push(decoded);
    }
    let mut positions = BTreeMap::new();
    for rec in &sections.pos_records {
        if let Some(pos) = decode_pos_record(rec) {
            if let Some(id) = pos.get("id").and_then(Value::as_u64) {
                positions.insert(id.to_string(), pos);
            }
        }
    }
    Ok(TpProgram {
        header,
        lines,
        positions,
        warnings,
    })
}

fn apply_motion_edit(rec: &mut Vec<u8>, edit: &Value) -> CodecResult<()> {
    let base = if rec.first() == Some(&OPCODE_COMMENT_WRAPPER) && rec.len() > 10 {
        1
    } else {
        0
    };
    if rec.len() - base < 10 || rec[base] != OPCODE_MOTION {
        return Err(err("line is not a motion instruction"));
    }
    if let Some(mtype) = edit.get("motionType").and_then(Value::as_str) {
        rec[base + 1] = motion_str_to_code(mtype).ok_or_else(|| err(format!("Unsupported motion type: {mtype}")))?;
    }
    if let Some(ptype) = edit.get("posType").and_then(Value::as_str) {
        rec[base + 2] = if ptype == "PR" { 0x01 } else { 0x00 };
    }
    if let Some(pos_idx) = edit.get("posIndex").and_then(Value::as_u64) {
        rec[base + 3..base + 5].copy_from_slice(&(pos_idx as u16).to_be_bytes());
    }
    if let Some(unit) = edit.get("speedUnit").and_then(Value::as_str) {
        rec[base + 7] = speed_unit_to_code(unit).ok_or_else(|| err(format!("Unsupported speed unit: {unit}")))?;
    }
    if let Some(speed) = edit.get("speed").and_then(Value::as_u64) {
        let spd = if rec[base + 7] == 0xC2 { 0 } else { speed as u16 };
        rec[base + 5..base + 7].copy_from_slice(&spd.to_be_bytes());
    }
    if edit.get("termType").is_some() || edit.get("termValue").is_some() {
        let term_type = edit
            .get("termType")
            .and_then(Value::as_str)
            .unwrap_or(if rec[base + 8] & TERM_CNT_FLAG != 0 { "CNT" } else { "FINE" })
            .to_ascii_uppercase();
        if term_type == "FINE" {
            rec[base + 8] = 0;
            rec[base + 9] = 0;
        } else if term_type == "CNT" {
            let tval = edit
                .get("termValue")
                .and_then(Value::as_u64)
                .unwrap_or(rec[base + 9] as u64) as u8;
            rec[base + 8] = TERM_CNT_FLAG;
            rec[base + 9] = tval;
        } else {
            return Err(err(format!("Unsupported termination type: {term_type}")));
        }
    }
    Ok(())
}

fn apply_position_edit(rec: &mut [u8], edit: &Value) -> CodecResult<()> {
    if rec.len() < CART_RECORD_MIN_LEN {
        return Err(err("Only cartesian positions can be edited."));
    }
    for (axis, offset) in [("x", 8), ("y", 12), ("z", 16), ("w", 20), ("p", 24), ("r", 28)] {
        let val = if let Some(v) = edit.get(axis).and_then(Value::as_f64) {
            v as f32
        } else {
            f32::from_be_bytes(rec[offset..offset + 4].try_into().unwrap())
        };
        rec[offset..offset + 4].copy_from_slice(&val.to_be_bytes());
    }
    if let Some(turns) = edit.get("turns").and_then(Value::as_array) {
        if turns.len() != 3 {
            return Err(err("Turns must be a 3-element integer list."));
        }
        rec[32] = turns[0].as_i64().unwrap_or(0) as u8;
        rec[33] = turns[1].as_i64().unwrap_or(0) as u8;
        rec[34] = turns[2].as_i64().unwrap_or(0) as u8;
    }
    Ok(())
}

fn wrap_comment(mut rec: Vec<u8>, commented: bool) -> Vec<u8> {
    let has_wrapper = rec.first() == Some(&OPCODE_COMMENT_WRAPPER) && rec.len() > 1;
    if commented && !has_wrapper {
        let mut wrapped = vec![OPCODE_COMMENT_WRAPPER];
        wrapped.extend(rec);
        return wrapped;
    }
    if !commented && has_wrapper {
        rec.remove(0);
    }
    rec
}

fn build_weld_suffix(action: &str, params: Option<[u32; 2]>) -> Vec<u8> {
    let sub = if action == "start" { WELD_SUB_START } else { WELD_SUB_END };
    let p1 = params.map(|p| p[0]).unwrap_or(1).min(65535) as u16;
    let p2 = params.map(|p| p[1]).unwrap_or(1).min(65535) as u16;
    let mut out = vec![MOTION_OPTION_WELD, 0x00, 0x20, 0x01, sub, 0x02];
    out.extend_from_slice(&p1.to_be_bytes());
    out.push(0x02);
    out.extend_from_slice(&p2.to_be_bytes());
    for _ in 0..8 {
        out.extend_from_slice(&[0x02, 0x00, 0x00]);
    }
    out.push(0x00);
    out
}

fn line_weld_params(line: &Value) -> Option<[u32; 2]> {
    let arr = line.get("weldParams")?.as_array()?;
    Some([
        arr.first().and_then(Value::as_u64).unwrap_or(1) as u32,
        arr.get(1).and_then(Value::as_u64).unwrap_or(1) as u32,
    ])
}

fn build_motion_record(line: &Value, orig_rec: Option<&[u8]>) -> CodecResult<Vec<u8>> {
    let mut rec = if let Some(orig) = orig_rec {
        let base = if orig.first() == Some(&OPCODE_COMMENT_WRAPPER) && orig.len() > 10 {
            &orig[1..]
        } else {
            orig
        };
        if base.len() >= 10 && base[0] == OPCODE_MOTION {
            base.to_vec()
        } else {
            let mut fresh = vec![OPCODE_MOTION];
            fresh.extend(std::iter::repeat(0).take(9));
            fresh
        }
    } else {
        let mut fresh = vec![OPCODE_MOTION];
        fresh.extend(std::iter::repeat(0).take(9));
        fresh
    };
    apply_motion_edit(&mut rec, line)?;
    let orig_suffix = decode_weld_suffix(&rec, 10);
    let orig_action = orig_suffix.as_ref().and_then(|s| s.1.clone());
    let orig_params = orig_suffix.as_ref().and_then(|s| s.2);
    let want_action = line.get("weldAction").and_then(Value::as_str);
    let want_params = line_weld_params(line);
    if matches!(want_action, Some("start") | Some("end")) {
        if want_action.map(|s| s.to_string()) != orig_action || (want_params.is_some() && want_params != orig_params) {
            rec.truncate(10);
            rec.extend(build_weld_suffix(want_action.unwrap(), want_params));
        }
    } else if matches!(orig_action.as_deref(), Some("start") | Some("end")) {
        rec.truncate(10);
    }
    Ok(wrap_comment(rec, line.get("commented").and_then(Value::as_bool).unwrap_or(false)))
}

fn build_non_motion_record(line: &Value, orig_rec: Option<&[u8]>) -> CodecResult<Vec<u8>> {
    let kind = line.get("kind").and_then(Value::as_str).unwrap_or("");
    let commented = line.get("commented").and_then(Value::as_bool).unwrap_or(false);
    if kind == "blank" {
        return Ok(wrap_comment(vec![OPCODE_BLANK], commented));
    }
    if kind == "remark" {
        let raw_txt = line
            .get("remarkText")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let txt = line.get("text").and_then(Value::as_str).unwrap_or("").trim_start_matches('/');
                txt.strip_prefix('!').unwrap_or(txt).to_string()
            });
        let mut rec = vec![OPCODE_REMARK];
        rec.extend(raw_txt.as_bytes());
        rec.push(0);
        return Ok(wrap_comment(rec, commented));
    }
    if kind == "call" {
        let target = line
            .get("callTarget")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let txt = line.get("text").and_then(Value::as_str).unwrap_or("").trim_start_matches('/');
                txt.strip_prefix("CALL ").or_else(|| txt.strip_prefix("call ")).unwrap_or(txt).trim().to_string()
            });
        let mut rec = vec![OPCODE_CALL, 0x82];
        rec.extend(target.as_bytes());
        rec.push(0);
        return Ok(wrap_comment(rec, commented));
    }
    if kind == "wait" {
        if let Some(sec) = line.get("waitSec").and_then(Value::as_f64) {
            let ticks = (sec * 100.0).round().clamp(0.0, 65535.0) as u16;
            let mut rec = vec![OPCODE_WAIT_TIME, 0x02];
            rec.extend_from_slice(&ticks.to_be_bytes());
            return Ok(wrap_comment(rec, commented));
        }
    }
    if let Some(orig) = orig_rec {
        return Ok(wrap_comment(orig.to_vec(), commented));
    }
    let fallback = line.get("text").and_then(Value::as_str).unwrap_or("").trim();
    if !fallback.is_empty() {
        let mut rec = vec![OPCODE_REMARK];
        rec.extend(fallback.as_bytes());
        rec.push(0);
        return Ok(wrap_comment(rec, commented));
    }
    Err(err(format!("Cannot build new instruction of kind '{kind}'.")))
}

fn build_default_attr_header() -> Vec<u8> {
    let mut attr = vec![0u8; ATTR_MN_START];
    attr[0..4].copy_from_slice(&[0x00, 0x00, 0x03, 0x00]);
    attr[0x2C..0x2E].copy_from_slice(SECTION_MARKER);
    attr[0x2E] = SECTION_ATTR;
    attr[ATTR_OWNER_OFFSET..ATTR_OWNER_OFFSET + DEFAULT_OWNER.len()].copy_from_slice(DEFAULT_OWNER);
    let now = pack_dos_now();
    attr[ATTR_CREATE_OFFSET..ATTR_CREATE_OFFSET + 4].copy_from_slice(&now);
    attr[ATTR_MODIFIED_OFFSET..ATTR_MODIFIED_OFFSET + 4].copy_from_slice(&now);
    attr[ATTR_GROUP_MASK_OFFSET] = 0x01;
    attr[ATTR_MN_START - 3..ATTR_MN_START - 1].copy_from_slice(SECTION_MARKER);
    attr[ATTR_MN_START - 1] = SECTION_MN;
    attr
}

fn build_position_records(edits: &Value, existing: &[Vec<u8>]) -> CodecResult<Vec<Vec<u8>>> {
    let mut template: Option<Vec<u8>> = None;
    let mut pos_map: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
    for rec in existing {
        if rec.len() < 2 {
            continue;
        }
        let pid = u16::from_be_bytes([rec[0], rec[1]]) as u32;
        if template.is_none() && rec.len() >= CART_RECORD_MIN_LEN {
            template = Some(rec.clone());
        }
        pos_map.insert(pid, rec.clone());
    }
    if let Some(deleted) = edits.get("deletedPositions").and_then(Value::as_array) {
        for pid in deleted {
            if let Some(id) = pid.as_u64() {
                pos_map.remove(&(id as u32));
            }
        }
    }
    if let Some(pos_edits) = edits.get("positions").and_then(Value::as_object) {
        for (pid_key, edit) in pos_edits {
            let pid: u32 = pid_key.parse().map_err(|_| err(format!("Invalid position id: {pid_key}")))?;
            if let Some(rec) = pos_map.get_mut(&pid) {
                apply_position_edit(rec, edit)?;
            } else {
                let mut base = template
                    .clone()
                    .unwrap_or_else(|| DEFAULT_CART_POS_TEMPLATE.to_vec());
                base[0..2].copy_from_slice(&(pid as u16).to_be_bytes());
                apply_position_edit(&mut base, edit)?;
                pos_map.insert(pid, base);
            }
        }
    }
    Ok(pos_map.into_values().collect())
}

fn assemble_and_compress(
    mut attr: Vec<u8>,
    mn_records: &[Vec<u8>],
    pos_records: &[Vec<u8>],
    trailer: &[u8],
    new_prog_name: Option<&str>,
) -> Vec<u8> {
    if let Some(name) = new_prog_name {
        let mut clean = name.to_ascii_uppercase().into_bytes();
        clean.truncate(ATTR_NAME_LEN);
        clean.resize(ATTR_NAME_LEN, 0);
        attr[ATTR_NAME_OFFSET..ATTR_NAME_OFFSET + ATTR_NAME_LEN].copy_from_slice(&clean);
    }
    attr[ATTR_MODIFIED_OFFSET..ATTR_MODIFIED_OFFSET + 4].copy_from_slice(&pack_dos_now());
    attr[ATTR_LINE_COUNT_OFFSET..ATTR_LINE_COUNT_OFFSET + 4]
        .copy_from_slice(&(mn_records.len() as u32).to_be_bytes());
    let mut rebuilt = attr;
    for rec in mn_records {
        rebuilt.extend_from_slice(&(rec.len() as u16).to_be_bytes());
        rebuilt.extend(rec);
    }
    rebuilt.extend_from_slice(SECTION_MARKER);
    rebuilt.push(SECTION_POS);
    for rec in pos_records {
        rebuilt.extend_from_slice(&(rec.len() as u16).to_be_bytes());
        rebuilt.extend(rec);
    }
    rebuilt.extend_from_slice(trailer);
    compress_tp(&rebuilt)
}

pub fn encode_new_tp(edits: &Value, new_prog_name: Option<&str>) -> CodecResult<Vec<u8>> {
    let program_lines = edits
        .get("programLines")
        .and_then(Value::as_array)
        .ok_or_else(|| err("programLines array is required to export a new .TP file."))?;
    let mut mn_records = Vec::new();
    for item in program_lines {
        if item.get("kind").and_then(Value::as_str) == Some("motion") {
            mn_records.push(build_motion_record(item, None)?);
        } else {
            mn_records.push(build_non_motion_record(item, None)?);
        }
    }
    let pos_records = build_position_records(edits, &[])?;
    Ok(assemble_and_compress(
        build_default_attr_header(),
        &mn_records,
        &pos_records,
        DEFAULT_TRAILER,
        new_prog_name,
    ))
}

pub fn apply_edits_and_encode(
    original_tp_bytes: &[u8],
    edits: &Value,
    new_prog_name: Option<&str>,
) -> CodecResult<Vec<u8>> {
    let raw = if original_tp_bytes.starts_with(MAGIC) {
        decompress_tp(original_tp_bytes)?
    } else {
        original_tp_bytes.to_vec()
    };
    let mut sections = split_sections(&raw)?;
    if let Some(program_lines) = edits.get("programLines").and_then(Value::as_array) {
        let mut rebuilt = Vec::new();
        for item in program_lines {
            let orig_rec = item.get("origLineNumber").and_then(Value::as_u64).and_then(|ln| {
                sections.mn_records.get((ln as usize).saturating_sub(1)).map(|r| r.as_slice())
            });
            if item.get("kind").and_then(Value::as_str) == Some("motion") {
                rebuilt.push(build_motion_record(item, orig_rec)?);
            } else {
                rebuilt.push(build_non_motion_record(item, orig_rec)?);
            }
        }
        sections.mn_records = rebuilt;
    }
    let pos_records = build_position_records(edits, &sections.pos_records)?;
    Ok(assemble_and_compress(
        sections.attr,
        &sections.mn_records,
        &pos_records,
        &sections.trailer,
        new_prog_name,
    ))
}

pub fn program_to_edits(program: &TpProgram) -> Value {
    json!({
        "programLines": program.lines,
        "positions": program.positions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_parse_roundtrip() {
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
                "1": { "x": 10.0, "y": 20.0, "z": 30.0, "w": 0.0, "p": 0.0, "r": 0.0, "turns": [0,0,0] },
                "2": { "x": 40.0, "y": 20.0, "z": 30.0, "w": 0.0, "p": 0.0, "r": 0.0, "turns": [0,0,0] }
            }
        });
        let encoded = encode_new_tp(&edits, Some("TESTPROG")).unwrap();
        assert_eq!(&encoded[..2], MAGIC);
        let parsed = parse_tp(&encoded).unwrap();
        assert_eq!(parsed.header.name, "TESTPROG");
        assert_eq!(parsed.lines.len(), 2);
        assert_eq!(parsed.lines[0].weld_action.as_deref(), Some("start"));
        let p1 = parsed.positions.get("1").unwrap();
        assert!((p1["x"].as_f64().unwrap() - 10.0).abs() < 1e-4);
        let raw = decompress_tp(&encoded).unwrap();
        let recompressed = compress_tp(&raw);
        let raw2 = decompress_tp(&recompressed).unwrap();
        assert_eq!(raw, raw2);
    }
}
