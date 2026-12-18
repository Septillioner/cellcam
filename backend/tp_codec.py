"""FANUC .TP binary codec (LZSS container, /ATTR, /MN, /POS, /APPL)."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
import math
import struct
from typing import Any

MAGIC = b"\xFE\xEF"
CONTAINER_VERSION = 1
CONTAINER_HEADER_SIZE = 8

LZSS_WINDOW_SIZE = 4096
LZSS_WINDOW_MASK = 0x0FFF
LZSS_INITIAL_POS = 4078
LZSS_MAX_MATCH = 18
LZSS_MIN_MATCH = 3

SECTION_MARKER = b"\xFF\xFF"
SECTION_ATTR = 0x01
SECTION_MN = 0x02
SECTION_POS = 0x03
SECTION_APPL = 0x04

ATTR_NAME_OFFSET = 0x04
ATTR_NAME_LEN = 36
ATTR_OWNER_OFFSET = 0x2F
ATTR_OWNER_LEN = 8
ATTR_COMMENT_OFFSET = 0x39
ATTR_COMMENT_LEN = 18
ATTR_PROG_SIZE_OFFSET = 0x4B
ATTR_CREATE_OFFSET = 0x4F
ATTR_MODIFIED_OFFSET = 0x53
ATTR_LINE_COUNT_OFFSET = 0x5B
ATTR_MEM_SIZE_OFFSET = 0x5F
ATTR_GROUP_MASK_OFFSET = 0x72
ATTR_MN_START = 0x7E

OPCODE_REMARK = 0x1E
OPCODE_COMMENT_WRAPPER = 0x48
OPCODE_IF = 0x78
OPCODE_WAIT_TIME = 0x7B
OPCODE_WAIT_COND = 0x7C
OPCODE_JMP = 0x7E
OPCODE_LBL = 0x80
OPCODE_CALL = 0x81
OPCODE_MACRO = 0x87
OPCODE_PAYLOAD = 0x95
OPCODE_MOTION = 0xFE
OPCODE_BLANK = 0xFF

MOTION_CODE_TO_STR = {0x01: "J", 0x02: "L", 0x03: "C", 0x06: "A"}
MOTION_STR_TO_CODE = {v: k for k, v in MOTION_CODE_TO_STR.items()}
POS_TYPE_CODE_TO_STR = {0x00: "P", 0x01: "PR"}
POS_TYPE_STR_TO_CODE = {v: k for k, v in POS_TYPE_CODE_TO_STR.items()}

SPEED_UNIT_CODE_TO_STR = {
    0x00: "%",
    0x01: "mm/sec",
    0x02: "cm/min",
    0x03: "inch/min",
    0x04: "deg/sec",
    0x05: "sec",
    0x06: "msec",
    0xC2: "WELD_SPEED",
}
SPEED_UNIT_STR_TO_CODE = {v: k for k, v in SPEED_UNIT_CODE_TO_STR.items()}

VAR_TYPES = {
    0x03: "R",
    0x04: "PR",
    0x0A: "DI",
    0x0F: "DO",
    0x17: "GO",
    0x7F: "LBL",
}
OPERATORS = {0x64: "=", 0x65: "+", 0x66: "-", 0x6B: "=", 0x71: "AND", 0x72: "OR"}
ENUMS = {0x00: "OFF", 0x01: "ON", 0x07: "LPOS"}

MOTION_OPTION_WELD = 0x96
WELD_SUB_START = 0x07
WELD_SUB_END = 0x08
TERM_CNT_FLAG = 0x80
DOS_EPOCH_YEAR = 1980
JOINT_RECORD_LEN = 32
CART_RECORD_MIN_LEN = 36


class TpCodecError(ValueError):
    """Raised when a .TP file or edit payload is malformed."""


def _read_cstr(data: bytes, offset: int) -> tuple[str, int]:
    end = data.find(b"\x00", offset)
    if end == -1:
        return data[offset:].decode("ascii", errors="replace"), len(data)
    return data[offset:end].decode("ascii", errors="replace"), end + 1


def _read_fixed_ascii(data: bytes, offset: int, length: int) -> str:
    chunk = data[offset : offset + length]
    nul = chunk.find(b"\x00")
    if nul != -1:
        chunk = chunk[:nul]
    return chunk.decode("ascii", errors="replace")


def _format_dos_dt(packed: int) -> str:
    year = ((packed >> 25) & 0x7F) + DOS_EPOCH_YEAR
    month = (packed >> 21) & 0x0F
    day = (packed >> 16) & 0x1F
    hour = (packed >> 11) & 0x1F
    minute = (packed >> 5) & 0x3F
    second = (packed & 0x1F) * 2
    return f"{year:04d}-{month:02d}-{day:02d} {hour:02d}:{minute:02d}:{second:02d}"


def _pack_dos_now() -> bytes:
    now = datetime.now()
    year = max(0, min(127, now.year - DOS_EPOCH_YEAR))
    dos_date = (year << 9) | (now.month << 5) | now.day
    dos_time = (now.hour << 11) | (now.minute << 5) | (now.second // 2)
    return struct.pack(">I", (dos_date << 16) | dos_time)


def decompress_tp(data: bytes) -> bytes:
    """Decompresses a FANUC FE EF LZSS .TP payload into raw binary sections."""
    if len(data) < CONTAINER_HEADER_SIZE or data[:2] != MAGIC:
        raise TpCodecError("Invalid .TP header signature.")

    expected_len = struct.unpack(">I", data[4:8])[0]
    window = bytearray(LZSS_WINDOW_SIZE)
    out = bytearray()
    write_pos = LZSS_INITIAL_POS
    idx = CONTAINER_HEADER_SIZE
    flags = 0

    while idx < len(data) and len(out) < expected_len:
        flags >>= 1
        if (flags & 0x100) == 0:
            flags = data[idx] | 0xFF00
            idx += 1
        if flags & 1:
            if idx >= len(data):
                break
            ch = data[idx]
            idx += 1
            out.append(ch)
            window[write_pos] = ch
            write_pos = (write_pos + 1) & LZSS_WINDOW_MASK
            continue
        if idx + 1 >= len(data):
            break
        b1 = data[idx]
        b2 = data[idx + 1]
        idx += 2
        match_pos = b1 | ((b2 & 0xF0) << 4)
        match_len = (b2 & 0x0F) + LZSS_MIN_MATCH
        for k in range(match_len):
            if len(out) >= expected_len:
                break
            ch = window[(match_pos + k) & LZSS_WINDOW_MASK]
            out.append(ch)
            window[write_pos] = ch
            write_pos = (write_pos + 1) & LZSS_WINDOW_MASK

    if len(out) != expected_len:
        raise TpCodecError(f"LZSS size mismatch: expected {expected_len}, got {len(out)}.")
    return bytes(out)


def compress_tp(raw: bytes) -> bytes:
    """Compresses raw .TP section bytes into a FANUC FE EF LZSS container."""
    window = bytearray(LZSS_WINDOW_SIZE)
    write_pos = LZSS_INITIAL_POS
    trigrams: dict[bytes, list[int]] = defaultdict(list)
    # Seed initial zero-run entry so leading null runs match the 0x00-prefilled ring.
    trigrams[b"\x00\x00\x00"].append(0)

    encoded = bytearray()
    in_idx = 0
    total = len(raw)

    while in_idx < total:
        flag_byte = 0
        chunk = bytearray()
        for bit in range(8):
            if in_idx >= total:
                break

            best_len = 0
            best_pos = 0
            remaining = min(LZSS_MAX_MATCH, total - in_idx)
            if remaining >= LZSS_MIN_MATCH:
                key = raw[in_idx : in_idx + 3]
                candidates = trigrams.get(key, ())
                for pos in reversed(candidates):
                    dist = (write_pos - pos) & LZSS_WINDOW_MASK
                    if dist == 0 or dist < remaining:
                        # Avoid self-overlapping ring matches so decode is strictly unambiguous.
                        if dist == 0:
                            continue
                    max_check = min(remaining, dist)
                    if max_check < LZSS_MIN_MATCH:
                        continue
                    mlen = 0
                    while mlen < max_check and window[(pos + mlen) & LZSS_WINDOW_MASK] == raw[in_idx + mlen]:
                        mlen += 1
                    if mlen > best_len:
                        best_len = mlen
                        best_pos = pos
                        if best_len == remaining:
                            break

            if best_len >= LZSS_MIN_MATCH:
                chunk.append(best_pos & 0xFF)
                chunk.append(((best_pos >> 4) & 0xF0) | (best_len - LZSS_MIN_MATCH))
                for k in range(best_len):
                    _push_window_byte(window, trigrams, write_pos, raw[in_idx + k])
                    write_pos = (write_pos + 1) & LZSS_WINDOW_MASK
                in_idx += best_len
            else:
                flag_byte |= 1 << bit
                lit = raw[in_idx]
                chunk.append(lit)
                _push_window_byte(window, trigrams, write_pos, lit)
                write_pos = (write_pos + 1) & LZSS_WINDOW_MASK
                in_idx += 1

        encoded.append(flag_byte)
        encoded.extend(chunk)

    header = MAGIC + struct.pack(">HI", CONTAINER_VERSION, len(raw))
    return header + bytes(encoded)


def _push_window_byte(window: bytearray, trigrams: dict[bytes, list[int]], pos: int, value: int) -> None:
    window[pos] = value
    p2 = (pos - 2) & LZSS_WINDOW_MASK
    p1 = (pos - 1) & LZSS_WINDOW_MASK
    key = bytes((window[p2], window[p1], value))
    bucket = trigrams[key]
    bucket.append(p2)
    if len(bucket) > 32:
        del bucket[0]


def _decode_operand(body: bytes, cursor: list[int]) -> str:
    tag = body[cursor[0]]
    cursor[0] += 1
    if tag == 0x01:
        fmt = body[cursor[0]]
        cursor[0] += 1
        if fmt == 0x01:
            val = struct.unpack("b", body[cursor[0] : cursor[0] + 1])[0]
            cursor[0] += 1
            return str(val)
        if fmt == 0x02:
            val = struct.unpack(">i", body[cursor[0] : cursor[0] + 4])[0]
            cursor[0] += 4
            return str(val)
        if fmt == 0x03:
            val = struct.unpack(">f", body[cursor[0] : cursor[0] + 4])[0]
            cursor[0] += 4
            return f"{val:.3f}".rstrip("0").rstrip(".")
        return f"CONST({fmt})"

    if tag == 0x32:
        ev = body[cursor[0]]
        cursor[0] += 1
        return ENUMS.get(ev, f"ENUM({ev})")

    if tag in VAR_TYPES:
        name = VAR_TYPES[tag]
        cursor[0] += 1
        idx = struct.unpack(">H", body[cursor[0] : cursor[0] + 2])[0]
        cursor[0] += 2
        if tag == 0x7F and (idx & 0x8000):
            return f"{name}[*{idx & 0x7FFF}]"
        if tag == 0x04 and cursor[0] < len(body) and body[cursor[0]] == 0x02:
            cursor[0] += 1
            elem = struct.unpack(">H", body[cursor[0] : cursor[0] + 2])[0]
            cursor[0] += 2
            return f"{name}[{idx},{elem}]"
        return f"{name}[{idx}]"

    return f"OP(0x{tag:02X})"


def _decode_condition(body: bytes, cursor: list[int]) -> str:
    parts: list[str] = []
    while cursor[0] < len(body):
        lhs = _decode_operand(body, cursor)
        op_code = body[cursor[0]]
        cursor[0] += 1
        rhs = _decode_operand(body, cursor)
        parts.append(f"{lhs}{OPERATORS.get(op_code, '=')}{rhs}")
        if cursor[0] >= len(body) or body[cursor[0]] not in (0x71, 0x72):
            break
        logic = OPERATORS[body[cursor[0]]]
        cursor[0] += 1
        parts.append(logic)
    return " ".join(parts)


def _decode_weld_suffix(body: bytes, offset: int) -> tuple[str, str | None, list[int] | None] | None:
    if offset >= len(body) or body[offset] != MOTION_OPTION_WELD:
        return None
    if offset + 11 > len(body):
        return "Weld Option", None, None
    sub = body[offset + 4]
    p1 = struct.unpack(">H", body[offset + 5 : offset + 7])[0] if body[offset + 5] != 0x02 else struct.unpack(">H", body[offset + 6 : offset + 8])[0]
    p2 = struct.unpack(">H", body[offset + 9 : offset + 11])[0]
    if sub == WELD_SUB_START:
        return f"Weld Start[{p1},{p2}]", "start", [p1, p2]
    if sub == WELD_SUB_END:
        return f"Weld End[{p1},{p2}]", "end", [p1, p2]
    return f"Weld Op[{sub}]", None, None


def _decode_instruction(body: bytes, line_number: int, commented: bool = False) -> dict[str, Any]:
    if not body or (len(body) == 1 and body[0] == OPCODE_BLANK):
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "blank",
            "commented": commented,
            "text": "",
        }

    op = body[0]
    if op == OPCODE_COMMENT_WRAPPER and len(body) > 1:
        return _decode_instruction(body[1:], line_number, True)

    if op == OPCODE_MOTION and len(body) >= 10:
        mtype = MOTION_CODE_TO_STR.get(body[1], f"M{body[1]}")
        ptype = POS_TYPE_CODE_TO_STR.get(body[2], "P")
        pos_idx = struct.unpack(">H", body[3:5])[0]
        speed = struct.unpack(">H", body[5:7])[0]
        spd_unit = SPEED_UNIT_CODE_TO_STR.get(body[7], "")
        term_byte = body[8]
        term_val = body[9]
        is_cnt = (term_byte & TERM_CNT_FLAG) != 0
        pos_label = "..." if pos_idx == 0 else str(pos_idx)
        spd_text = "WELD_SPEED" if spd_unit == "WELD_SPEED" else f"{speed}{spd_unit}"
        term_text = f"CNT{term_val}" if is_cnt else "FINE"
        suffix = _decode_weld_suffix(body, 10)
        suffix_text = f" {suffix[0]}" if suffix else ""
        prefix = "//" if commented else ""
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "motion",
            "commented": commented,
            "motionType": mtype,
            "posType": ptype,
            "posIndex": pos_idx,
            "speed": speed,
            "speedUnit": spd_unit,
            "termType": "CNT" if is_cnt else "FINE",
            "termValue": term_val,
            "termNote": f"term=0x00, tval={term_val}" if (not is_cnt and term_val > 0) else None,
            "weldAction": suffix[1] if suffix else None,
            "weldParams": suffix[2] if suffix else None,
            "text": f"{prefix}{mtype} {ptype}[{pos_label}] {spd_text} {term_text}{suffix_text}",
        }

    prefix = "//" if commented else ""
    if op == OPCODE_REMARK:
        txt, _ = _read_cstr(body, 1)
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "remark",
            "commented": commented,
            "remarkText": txt,
            "text": f"{prefix}!{txt}",
        }
    if op == OPCODE_CALL and len(body) >= 3:
        target, _ = _read_cstr(body, 2)
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "call",
            "commented": commented,
            "callTarget": target,
            "text": f"{prefix}CALL {target}",
        }
    if op == OPCODE_LBL and len(body) >= 4:
        num = struct.unpack(">H", body[2:4])[0]
        lbl_name, _ = _read_cstr(body, 4)
        star = "*" if (num & 0x8000) else ""
        suffix = f":{lbl_name}" if lbl_name else ""
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "lbl",
            "commented": commented,
            "text": f"{prefix}LBL[{star}{num & 0x7FFF}{suffix}]",
        }
    if op == OPCODE_JMP:
        cur = [1]
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "jmp",
            "commented": commented,
            "text": f"{prefix}JMP {_decode_operand(body, cur)}",
        }
    if op == OPCODE_WAIT_TIME and len(body) >= 4:
        sec = struct.unpack(">H", body[2:4])[0] / 100.0
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "wait",
            "commented": commented,
            "waitSec": sec,
            "text": f"{prefix}WAIT   {sec:.2f}(sec)",
        }
    if op == OPCODE_WAIT_COND:
        cur = [1]
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "wait",
            "commented": commented,
            "text": f"{prefix}WAIT {_decode_condition(body, cur)}",
        }
    if op == OPCODE_IF:
        cur = [1]
        cond = _decode_condition(body, cur)
        act = _decode_instruction(body[cur[0] :], line_number, False)
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "if",
            "commented": commented,
            "text": f"{prefix}IF {cond},{act['text']}",
        }
    if op == OPCODE_MACRO and len(body) >= 3:
        mname, _ = _read_cstr(body, 2)
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "macro",
            "commented": commented,
            "text": f"{prefix}{mname}",
        }
    if op == OPCODE_PAYLOAD and len(body) >= 6:
        val = struct.unpack(">H", body[4:6])[0]
        return {
            "lineNumber": line_number,
            "origLineNumber": line_number,
            "kind": "payload",
            "commented": commented,
            "text": f"{prefix}PAYLOAD[{val}]",
        }
    if op in VAR_TYPES:
        cur = [0]
        lhs = _decode_operand(body, cur)
        if cur[0] < len(body) and body[cur[0]] == 0x64:
            cur[0] += 1
            rhs = _decode_operand(body, cur)
            while cur[0] < len(body) and body[cur[0]] in OPERATORS:
                arith = OPERATORS[body[cur[0]]]
                cur[0] += 1
                rhs += arith + _decode_operand(body, cur)
            return {
                "lineNumber": line_number,
                "origLineNumber": line_number,
                "kind": "assign",
                "commented": commented,
                "text": f"{prefix}{lhs}={rhs}",
            }

    return {
        "lineNumber": line_number,
        "origLineNumber": line_number,
        "kind": "unknown",
        "commented": commented,
        "text": f"{prefix}OP_0x{op:02X}",
    }


def _decode_pos_record(rec: bytes) -> dict[str, Any] | None:
    if len(rec) < JOINT_RECORD_LEN:
        return None
    pid = struct.unpack(">H", rec[0:2])[0]
    group = rec[2]
    uf = (rec[7] >> 4) & 0x0F
    ut = rec[7] & 0x0F
    if len(rec) == JOINT_RECORD_LEN:
        joints = [math.degrees(struct.unpack(">f", rec[8 + i * 4 : 12 + i * 4])[0]) for i in range(6)]
        return {"id": pid, "kind": "joint", "group": group, "uf": uf, "ut": ut, "joints": joints}
    if len(rec) < CART_RECORD_MIN_LEN:
        return None
    x, y, z, w, p, r = struct.unpack(">6f", rec[8:32])
    turns = list(struct.unpack("3b", rec[32:35]))
    cfg_byte = rec[35]
    ext_deg = math.degrees(struct.unpack(">f", rec[40:44])[0]) if len(rec) >= 44 else None
    return {
        "id": pid,
        "kind": "cartesian",
        "group": group,
        "uf": uf,
        "ut": ut,
        "x": x,
        "y": y,
        "z": z,
        "w": w,
        "p": p,
        "r": r,
        "turns": turns,
        "configByte": cfg_byte,
        "extAxisDeg": ext_deg,
    }


def _split_sections(raw: bytes) -> dict[str, Any]:
    mn_records: list[bytearray] = []
    offset = ATTR_MN_START
    while offset + 1 < len(raw) and raw[offset : offset + 2] != SECTION_MARKER:
        rlen = struct.unpack(">H", raw[offset : offset + 2])[0]
        offset += 2
        if offset + rlen > len(raw):
            raise TpCodecError("Truncated /MN record.")
        mn_records.append(bytearray(raw[offset : offset + rlen]))
        offset += rlen

    if offset + 2 >= len(raw) or raw[offset : offset + 3] != SECTION_MARKER + bytes((SECTION_POS,)):
        raise TpCodecError("Missing /POS section marker.")

    pos_records: list[bytearray] = []
    offset += 3
    while offset + 1 < len(raw) and raw[offset : offset + 2] != SECTION_MARKER:
        plen = struct.unpack(">H", raw[offset : offset + 2])[0]
        offset += 2
        if offset + plen > len(raw):
            raise TpCodecError("Truncated /POS record.")
        pos_records.append(bytearray(raw[offset : offset + plen]))
        offset += plen

    trailer = raw[offset:]
    return {
        "attr": bytearray(raw[:ATTR_MN_START]),
        "mn_records": mn_records,
        "pos_records": pos_records,
        "trailer": trailer,
    }


def parse_tp(data: bytes) -> dict[str, Any]:
    """Parses compressed or raw FANUC .TP bytes into a normalized dictionary."""
    raw = decompress_tp(data) if data[:2] == MAGIC else data
    sections = _split_sections(raw)

    header = {
        "name": _read_fixed_ascii(raw, ATTR_NAME_OFFSET, ATTR_NAME_LEN),
        "owner": _read_fixed_ascii(raw, ATTR_OWNER_OFFSET, ATTR_OWNER_LEN),
        "comment": _read_fixed_ascii(raw, ATTR_COMMENT_OFFSET, ATTR_COMMENT_LEN),
        "progSize": struct.unpack(">I", raw[ATTR_PROG_SIZE_OFFSET : ATTR_PROG_SIZE_OFFSET + 4])[0],
        "created": _format_dos_dt(struct.unpack(">I", raw[ATTR_CREATE_OFFSET : ATTR_CREATE_OFFSET + 4])[0]),
        "modified": _format_dos_dt(struct.unpack(">I", raw[ATTR_MODIFIED_OFFSET : ATTR_MODIFIED_OFFSET + 4])[0]),
        "lineCount": struct.unpack(">I", raw[ATTR_LINE_COUNT_OFFSET : ATTR_LINE_COUNT_OFFSET + 4])[0],
        "memorySize": struct.unpack(">I", raw[ATTR_MEM_SIZE_OFFSET : ATTR_MEM_SIZE_OFFSET + 4])[0],
        "groupMask": raw[ATTR_GROUP_MASK_OFFSET],
    }

    warnings: list[str] = []
    lines: list[dict[str, Any]] = []
    for idx, rec in enumerate(sections["mn_records"], start=1):
        decoded = _decode_instruction(bytes(rec), idx)
        if decoded["kind"] == "unknown":
            warnings.append(f"Line {idx}: unsupported opcode {decoded['text']}")
        lines.append(decoded)

    positions: dict[str, Any] = {}
    for rec in sections["pos_records"]:
        pos = _decode_pos_record(bytes(rec))
        if pos is not None:
            positions[str(pos["id"])] = pos

    return {
        "header": header,
        "lines": lines,
        "positions": positions,
        "warnings": warnings,
    }


def _apply_motion_edit(rec: bytearray, edit: dict[str, Any]) -> None:
    base = 1 if (rec and rec[0] == OPCODE_COMMENT_WRAPPER and len(rec) > 10) else 0
    if len(rec) - base < 10 or rec[base] != OPCODE_MOTION:
        raise TpCodecError(f"Line {edit.get('lineNumber')} is not a motion instruction.")

    if "motionType" in edit:
        mtype = str(edit["motionType"])
        if mtype not in MOTION_STR_TO_CODE:
            raise TpCodecError(f"Unsupported motion type: {mtype}")
        rec[base + 1] = MOTION_STR_TO_CODE[mtype]

    if "posType" in edit:
        ptype = str(edit["posType"])
        if ptype not in POS_TYPE_STR_TO_CODE:
            raise TpCodecError(f"Unsupported position type: {ptype}")
        rec[base + 2] = POS_TYPE_STR_TO_CODE[ptype]

    if "posIndex" in edit:
        pos_idx = int(edit["posIndex"])
        if pos_idx < 0 or pos_idx > 65535:
            raise TpCodecError("Position index out of range.")
        rec[base + 3 : base + 5] = struct.pack(">H", pos_idx)

    if "speedUnit" in edit:
        unit = str(edit["speedUnit"])
        if unit not in SPEED_UNIT_STR_TO_CODE:
            raise TpCodecError(f"Unsupported speed unit: {unit}")
        rec[base + 7] = SPEED_UNIT_STR_TO_CODE[unit]

    if "speed" in edit:
        spd = 0 if rec[base + 7] == 0xC2 else int(edit["speed"])
        if spd < 0 or spd > 65535:
            raise TpCodecError("Speed value out of range.")
        rec[base + 5 : base + 7] = struct.pack(">H", spd)

    if "termType" in edit or "termValue" in edit:
        term_type = str(edit.get("termType", "CNT" if (rec[base + 8] & TERM_CNT_FLAG) else "FINE")).upper()
        if term_type == "FINE":
            rec[base + 8] = 0x00
            rec[base + 9] = 0x00
        elif term_type == "CNT":
            tval = int(edit.get("termValue", rec[base + 9]))
            if tval < 0 or tval > 100:
                raise TpCodecError("CNT value must be between 0 and 100.")
            rec[base + 8] = TERM_CNT_FLAG
            rec[base + 9] = tval
        else:
            raise TpCodecError(f"Unsupported termination type: {term_type}")


def _apply_position_edit(rec: bytearray, edit: dict[str, Any]) -> None:
    if len(rec) < CART_RECORD_MIN_LEN:
        raise TpCodecError("Only cartesian positions can be edited.")

    coords = []
    for axis, offset in (("x", 8), ("y", 12), ("z", 16), ("w", 20), ("p", 24), ("r", 28)):
        if axis in edit:
            val = float(edit[axis])
            if not math.isfinite(val):
                raise TpCodecError(f"Invalid coordinate for {axis}.")
            coords.append((offset, val))
        else:
            coords.append((offset, struct.unpack(">f", rec[offset : offset + 4])[0]))

    for offset, val in coords:
        rec[offset : offset + 4] = struct.pack(">f", val)

    if "turns" in edit:
        turns = edit["turns"]
        if not isinstance(turns, list) or len(turns) != 3:
            raise TpCodecError("Turns must be a 3-element integer list.")
        rec[32:35] = struct.pack("3b", int(turns[0]), int(turns[1]), int(turns[2]))


DEFAULT_CART_POS_TEMPLATE = (
    b"\x00\x00\x01\x00\x20\x12\x00\x11" + b"\x00" * 24 + b"\x00\x00\x00\x31"
)


def _wrap_comment(rec: bytearray, commented: bool) -> bytearray:
    has_wrapper = bool(rec and rec[0] == OPCODE_COMMENT_WRAPPER and len(rec) > 1)
    if commented and not has_wrapper:
        return bytearray([OPCODE_COMMENT_WRAPPER]) + rec
    if not commented and has_wrapper:
        return bytearray(rec[1:])
    return rec


def _build_weld_suffix(action: str, params: list[int] | None) -> bytes:
    sub = WELD_SUB_START if action == "start" else WELD_SUB_END
    p1 = int(params[0]) if params and len(params) >= 1 else 1
    p2 = int(params[1]) if params and len(params) >= 2 else 1
    p1 = max(0, min(65535, p1))
    p2 = max(0, min(65535, p2))
    return (
        bytes((MOTION_OPTION_WELD, 0x00, 0x20, 0x01, sub))
        + b"\x02" + struct.pack(">H", p1)
        + b"\x02" + struct.pack(">H", p2)
        + b"\x02\x00\x00" * 8
        + b"\x00"
    )


def _build_motion_record(line: dict[str, Any], orig_rec: bytearray | None) -> bytearray:
    if orig_rec is not None:
        base_rec = orig_rec[1:] if (orig_rec and orig_rec[0] == OPCODE_COMMENT_WRAPPER and len(orig_rec) > 10) else orig_rec
        rec = bytearray(base_rec) if (len(base_rec) >= 10 and base_rec[0] == OPCODE_MOTION) else bytearray([OPCODE_MOTION] + [0] * 9)
    else:
        rec = bytearray([OPCODE_MOTION] + [0] * 9)

    _apply_motion_edit(rec, line)

    orig_suffix = _decode_weld_suffix(bytes(rec), 10)
    orig_action = orig_suffix[1] if orig_suffix else None
    orig_params = orig_suffix[2] if orig_suffix else None
    want_action = line.get("weldAction")
    want_params = line.get("weldParams")

    if want_action in ("start", "end"):
        if want_action != orig_action or (want_params is not None and list(want_params) != orig_params):
            rec = bytearray(rec[:10]) + bytearray(_build_weld_suffix(want_action, want_params))
    elif orig_action in ("start", "end"):
        rec = bytearray(rec[:10])

    return _wrap_comment(rec, bool(line.get("commented")))


def _build_non_motion_record(line: dict[str, Any], orig_rec: bytearray | None) -> bytearray:
    kind = line.get("kind")
    commented = bool(line.get("commented"))

    if kind == "blank":
        return _wrap_comment(bytearray((OPCODE_BLANK,)), commented)
    if kind == "remark":
        raw_txt = line.get("remarkText")
        if raw_txt is None:
            txt = str(line.get("text", "")).lstrip("/")
            raw_txt = txt[1:] if txt.startswith("!") else txt
        rec = bytearray((OPCODE_REMARK,)) + str(raw_txt).encode("ascii", errors="replace") + b"\x00"
        return _wrap_comment(rec, commented)
    if kind == "call":
        target = line.get("callTarget")
        if target is None:
            txt = str(line.get("text", "")).lstrip("/")
            target = txt[5:].strip() if txt.upper().startswith("CALL ") else txt
        rec = bytearray((OPCODE_CALL, 0x82)) + str(target).encode("ascii", errors="replace") + b"\x00"
        return _wrap_comment(rec, commented)
    if kind == "wait" and line.get("waitSec") is not None:
        ticks = max(0, min(65535, round(float(line["waitSec"]) * 100)))
        rec = bytearray((OPCODE_WAIT_TIME, 0x02)) + struct.pack(">H", ticks)
        return _wrap_comment(rec, commented)

    if orig_rec is not None:
        return _wrap_comment(bytearray(orig_rec), commented)
    fallback_txt = str(line.get("text", "")).strip()
    if fallback_txt:
        rec = bytearray((OPCODE_REMARK,)) + fallback_txt.encode("ascii", errors="replace") + b"\x00"
        return _wrap_comment(rec, commented)
    raise TpCodecError(f"Cannot build new instruction of kind '{kind}'.")


def _build_new_cartesian_pos_record(pid: int, pos_edit: dict[str, Any], template_rec: bytearray | None) -> bytearray:
    base = bytearray(template_rec) if (template_rec and len(template_rec) >= CART_RECORD_MIN_LEN) else bytearray(DEFAULT_CART_POS_TEMPLATE)
    base[0:2] = struct.pack(">H", pid)
    _apply_position_edit(base, pos_edit)
    return base


DEFAULT_TRAILER = b"\xff\xff\x04\xff\xff"
DEFAULT_OWNER = b"CELLCAM"


def _build_default_attr_header(group_mask: int = 0x01) -> bytearray:
    attr = bytearray(ATTR_MN_START)
    attr[0:4] = b"\x00\x00\x03\x00"
    attr[0x2C:0x2E] = SECTION_MARKER
    attr[0x2E] = SECTION_ATTR
    attr[ATTR_OWNER_OFFSET : ATTR_OWNER_OFFSET + len(DEFAULT_OWNER)] = DEFAULT_OWNER
    now_dos = _pack_dos_now()
    attr[ATTR_CREATE_OFFSET : ATTR_CREATE_OFFSET + 4] = now_dos
    attr[ATTR_MODIFIED_OFFSET : ATTR_MODIFIED_OFFSET + 4] = now_dos
    attr[ATTR_GROUP_MASK_OFFSET] = group_mask & 0xFF
    attr[ATTR_MN_START - 3 : ATTR_MN_START - 1] = SECTION_MARKER
    attr[ATTR_MN_START - 1] = SECTION_MN
    return attr


def _build_position_records(
    edits: dict[str, Any],
    existing_records: list[bytearray],
) -> list[bytearray]:
    template_cart: bytearray | None = None
    pos_map: dict[int, bytearray] = {}
    for rec in existing_records:
        pid = struct.unpack(">H", rec[0:2])[0]
        pos_map[pid] = rec
        if template_cart is None and len(rec) >= CART_RECORD_MIN_LEN:
            template_cart = rec

    for pid_key in edits.get("deletedPositions") or []:
        pos_map.pop(int(pid_key), None)

    pos_edits = edits.get("positions") or {}
    for pid_key, edit in pos_edits.items():
        pid = int(pid_key)
        if pid < 1 or pid > 65535:
            raise TpCodecError(f"Invalid position id: {pid}")
        if pid in pos_map:
            _apply_position_edit(pos_map[pid], edit)
        else:
            pos_map[pid] = _build_new_cartesian_pos_record(pid, edit, template_cart)

    return [pos_map[k] for k in sorted(pos_map.keys())]


def _assemble_and_compress_tp(
    attr: bytearray,
    mn_records: list[bytearray],
    pos_records: list[bytearray],
    trailer: bytes,
    new_prog_name: str | None,
) -> bytes:
    if new_prog_name:
        clean_name = new_prog_name.upper().encode("ascii", errors="ignore")[:ATTR_NAME_LEN]
        attr[ATTR_NAME_OFFSET : ATTR_NAME_OFFSET + ATTR_NAME_LEN] = clean_name.ljust(ATTR_NAME_LEN, b"\x00")
    attr[ATTR_MODIFIED_OFFSET : ATTR_MODIFIED_OFFSET + 4] = _pack_dos_now()
    attr[ATTR_LINE_COUNT_OFFSET : ATTR_LINE_COUNT_OFFSET + 4] = struct.pack(">I", len(mn_records))

    rebuilt = bytearray(attr)
    for rec in mn_records:
        rebuilt.extend(struct.pack(">H", len(rec)))
        rebuilt.extend(rec)

    rebuilt.extend(SECTION_MARKER + bytes((SECTION_POS,)))
    for rec in pos_records:
        rebuilt.extend(struct.pack(">H", len(rec)))
        rebuilt.extend(rec)

    rebuilt.extend(trailer)
    return compress_tp(bytes(rebuilt))


def encode_new_tp(edits: dict[str, Any], new_prog_name: str | None = None) -> bytes:
    """Encodes edits from scratch into a valid compressed .TP binary (e.g., from .LS)."""
    program_lines = edits.get("programLines")
    if not isinstance(program_lines, list):
        raise TpCodecError("programLines array is required to export a new .TP file.")

    mn_records: list[bytearray] = []
    for item in program_lines:
        if item.get("kind") == "motion":
            mn_records.append(_build_motion_record(item, None))
        else:
            mn_records.append(_build_non_motion_record(item, None))

    pos_records = _build_position_records(edits, [])
    return _assemble_and_compress_tp(
        _build_default_attr_header(),
        mn_records,
        pos_records,
        DEFAULT_TRAILER,
        new_prog_name,
    )


def apply_edits_and_encode(original_tp_bytes: bytes, edits: dict[str, Any], new_prog_name: str | None = None) -> bytes:
    """Applies line and position edits to an existing .TP file and re-encodes it."""
    raw = decompress_tp(original_tp_bytes) if original_tp_bytes[:2] == MAGIC else original_tp_bytes
    sections = _split_sections(raw)

    orig_mn = sections["mn_records"]
    program_lines = edits.get("programLines")
    if isinstance(program_lines, list):
        rebuilt_mn: list[bytearray] = []
        for item in program_lines:
            orig_ln = item.get("origLineNumber")
            orig_rec = None
            if orig_ln is not None:
                idx = int(orig_ln)
                if idx < 1 or idx > len(orig_mn):
                    raise TpCodecError(f"Original line number out of range: {idx}")
                orig_rec = orig_mn[idx - 1]
            if item.get("kind") == "motion":
                rebuilt_mn.append(_build_motion_record(item, orig_rec))
            else:
                rebuilt_mn.append(_build_non_motion_record(item, orig_rec))
        sections["mn_records"] = rebuilt_mn
    else:
        for edit in edits.get("lines") or []:
            ln = int(edit.get("lineNumber", 0))
            if ln < 1 or ln > len(orig_mn):
                raise TpCodecError(f"Line number out of range: {ln}")
            _apply_motion_edit(orig_mn[ln - 1], edit)

    pos_records = _build_position_records(edits, sections["pos_records"])
    return _assemble_and_compress_tp(
        sections["attr"],
        sections["mn_records"],
        pos_records,
        sections["trailer"],
        new_prog_name,
    )
