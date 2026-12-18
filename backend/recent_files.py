"""Persistent recent-files and last-directory store stored under AppData config."""

from __future__ import annotations

from datetime import datetime
import hashlib
import json
import os
from typing import Any

RECENT_FILENAME = "recent_files.json"
MAX_RECENT_ITEMS = 15
ALLOWED_RECENT_EXTS = {".tp", ".ls", ".ccm"}


def _store_path(config_dir: str) -> str:
    return os.path.join(os.path.realpath(config_dir), RECENT_FILENAME)


def _file_id(real_path: str) -> str:
    return hashlib.sha256(os.path.normcase(real_path).encode("utf-8")).hexdigest()[:16]


def _read_raw(config_dir: str) -> dict[str, Any]:
    path = _store_path(config_dir)
    if not os.path.isfile(path):
        return {"lastDir": "", "items": []}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {"lastDir": "", "items": []}
    if not isinstance(data, dict):
        return {"lastDir": "", "items": []}

    last_dir = data.get("lastDir")
    items = data.get("items")
    return {
        "lastDir": str(last_dir) if isinstance(last_dir, str) else "",
        "items": items if isinstance(items, list) else [],
    }


def _write_raw(config_dir: str, payload: dict[str, Any]) -> None:
    path = _store_path(config_dir)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def get_last_dir(config_dir: str) -> str:
    raw = _read_raw(config_dir)
    candidate = raw.get("lastDir", "")
    if candidate and os.path.isdir(candidate):
        return os.path.realpath(candidate)
    return ""


def set_last_dir(config_dir: str, directory: str) -> None:
    if not directory or not os.path.isdir(directory):
        return
    raw = _read_raw(config_dir)
    raw["lastDir"] = os.path.realpath(directory)
    _write_raw(config_dir, raw)


def record_recent_file(config_dir: str, file_path: str) -> dict[str, Any]:
    """Adds or moves a disk file to the top of the recent list and updates lastDir."""
    real_path = os.path.realpath(file_path)
    _, ext = os.path.splitext(real_path)
    fmt = ext.lower().lstrip(".")
    entry = {
        "id": _file_id(real_path),
        "name": os.path.basename(real_path),
        "format": fmt,
        "path": real_path,
        "folder": os.path.basename(os.path.dirname(real_path)) or os.path.dirname(real_path),
        "lastOpened": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }

    raw = _read_raw(config_dir)
    existing = [
        item
        for item in raw.get("items", [])
        if isinstance(item, dict) and item.get("id") != entry["id"] and isinstance(item.get("path"), str)
    ]
    raw["items"] = [entry, *existing][:MAX_RECENT_ITEMS]
    parent = os.path.dirname(real_path)
    if os.path.isdir(parent):
        raw["lastDir"] = parent
    _write_raw(config_dir, raw)
    return entry


def list_recent_entries(config_dir: str) -> list[dict[str, Any]]:
    """Returns sanitized public recent entries (without exposing full filesystem paths)."""
    raw = _read_raw(config_dir)
    result: list[dict[str, Any]] = []
    for item in raw.get("items", []):
        if not isinstance(item, dict):
            continue
        p = item.get("path")
        if not isinstance(p, str) or not p:
            continue
        _, ext = os.path.splitext(p)
        if ext.lower() not in ALLOWED_RECENT_EXTS:
            continue
        result.append(
            {
                "id": str(item.get("id") or _file_id(p)),
                "name": str(item.get("name") or os.path.basename(p)),
                "format": ext.lower().lstrip("."),
                "folder": str(item.get("folder") or os.path.basename(os.path.dirname(p))),
                "lastOpened": str(item.get("lastOpened") or ""),
                "exists": os.path.isfile(p),
            }
        )
    return result


def resolve_recent_path(config_dir: str, recent_id: str) -> str | None:
    clean_id = str(recent_id or "").strip().lower()
    if not clean_id:
        return None
    raw = _read_raw(config_dir)
    for item in raw.get("items", []):
        if not isinstance(item, dict):
            continue
        p = item.get("path")
        item_id = str(item.get("id") or (isinstance(p, str) and _file_id(p) or "")).lower()
        if item_id == clean_id and isinstance(p, str):
            real_p = os.path.realpath(p)
            _, ext = os.path.splitext(real_p)
            if ext.lower() in ALLOWED_RECENT_EXTS:
                return real_p
    return None


def clear_recent_files(config_dir: str) -> None:
    raw = _read_raw(config_dir)
    raw["items"] = []
    _write_raw(config_dir, raw)
