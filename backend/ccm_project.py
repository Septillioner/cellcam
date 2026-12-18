"""CellCAM (.ccm) portable workspace project persistence and validation."""

from __future__ import annotations

from datetime import datetime
import json
import os
from typing import Any

CCM_FORMAT = "cellcam-project"
CCM_VERSION = 1


class CcmProjectError(ValueError):
    """Raised when a .ccm project payload fails schema validation."""


def _require_dict(container: dict[str, Any], key: str) -> dict[str, Any]:
    val = container.get(key)
    if not isinstance(val, dict):
        raise CcmProjectError(f"Missing or invalid '{key}' object in .ccm project.")
    return val


def _require_list(container: dict[str, Any], key: str) -> list[Any]:
    val = container.get(key)
    if not isinstance(val, list):
        raise CcmProjectError(f"Missing or invalid '{key}' array in .ccm project.")
    return val


def validate_project_payload(data: Any) -> dict[str, Any]:
    """Validates and normalizes a .ccm workspace project object."""
    if not isinstance(data, dict):
        raise CcmProjectError("Project payload must be a JSON object.")

    fmt = data.get("format", CCM_FORMAT)
    ver = data.get("version", CCM_VERSION)
    if fmt != CCM_FORMAT or ver != CCM_VERSION:
        raise CcmProjectError("Unsupported .ccm format or version.")

    source = _require_dict(data, "source")
    filename = str(source.get("filename", "")).strip()
    src_format = source.get("format")
    if not filename or src_format not in ("tp", "ls"):
        raise CcmProjectError("Invalid source metadata in .ccm project.")

    program = _require_dict(data, "program")
    real_prog = program.get("realProgram")
    env_mode = program.get("envMode")
    if not isinstance(real_prog, dict) or env_mode not in ("real", "virtual"):
        raise CcmProjectError("Invalid program state in .ccm project.")

    tool = _require_dict(data, "tool")
    virtual_objects = _require_list(data, "virtualObjects")
    for obj in virtual_objects:
        if not isinstance(obj, dict):
            raise CcmProjectError("Every virtualObjects entry must be an object.")

    workpiece = _require_dict(data, "workpiece")
    viewport = _require_dict(data, "viewport")

    return {
        "format": CCM_FORMAT,
        "version": CCM_VERSION,
        "savedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "source": {
            "filename": filename,
            "format": src_format,
            "tpBase64": source.get("tpBase64"),
            "lsText": source.get("lsText"),
        },
        "program": {
            "realProgram": real_prog,
            "envMode": env_mode,
        },
        "tool": tool,
        "virtualObjects": virtual_objects,
        "workpiece": workpiece,
        "viewport": viewport,
    }


def load_project_file(path: str) -> dict[str, Any]:
    """Reads and validates a .ccm JSON project file from disk."""
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CcmProjectError("Malformed .ccm project file.") from exc
    return validate_project_payload(raw)


def save_project_file(path: str, payload: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """Validates and atomically writes a .ccm workspace project file."""
    validated = validate_project_payload(payload)
    encoded = json.dumps(validated, ensure_ascii=False, indent=2).encode("utf-8")
    real_path = os.path.realpath(path)
    os.makedirs(os.path.dirname(real_path), exist_ok=True)
    tmp_path = real_path + ".tmp"
    with open(tmp_path, "wb") as fh:
        fh.write(encoded)
    os.replace(tmp_path, real_path)
    return validated, len(encoded)
