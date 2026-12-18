"""Persistent JSON store for virtual welding torch error profiles."""

from __future__ import annotations

from datetime import datetime
import json
import math
import os
import re
from typing import Any

PROFILES_FILENAME = "tool_profiles.json"
MAX_PROFILES = 100
ALLOWED_FRAMES = {"tool", "user"}
ALLOWED_SCOPES = {"weld", "all", "custom"}
VALID_ID_RE = re.compile(r"^[a-z0-9_-]{1,64}$")
OFFSET_KEYS = ("dx", "dy", "dz", "dw", "dp", "dr")


class ProfileStoreError(ValueError):
    """Raised when a tool profile payload is invalid."""


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9_-]+", "-", name.strip().lower()).strip("-")
    return slug[:48] or "profile"


def _store_path(data_dir: str) -> str:
    return os.path.join(os.path.realpath(data_dir), PROFILES_FILENAME)


def load_profiles(data_dir: str) -> list[dict[str, Any]]:
    """Loads saved tool profiles from disk; returns empty list if none exist."""
    path = _store_path(data_dir)
    if not os.path.isfile(path):
        return []
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list):
        return []
    return data


def _write_profiles(data_dir: str, profiles: list[dict[str, Any]]) -> None:
    path = _store_path(data_dir)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(profiles, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _validate_profile_input(payload: dict[str, Any]) -> dict[str, Any]:
    name = str(payload.get("name", "")).strip()
    if not name or len(name) > 64:
        raise ProfileStoreError("Profile name must be 1-64 characters.")

    frame = str(payload.get("frame", "tool")).lower()
    if frame not in ALLOWED_FRAMES:
        raise ProfileStoreError("Frame must be 'tool' or 'user'.")

    scope = str(payload.get("scope", "weld")).lower()
    if scope not in ALLOWED_SCOPES:
        raise ProfileStoreError("Scope must be 'weld', 'all', or 'custom'.")

    raw_id = payload.get("id")
    if raw_id is not None and str(raw_id).strip():
        profile_id = str(raw_id).strip().lower()
        if not VALID_ID_RE.match(profile_id):
            raise ProfileStoreError("Invalid profile id.")
    else:
        profile_id = _slugify(name)

    entry: dict[str, Any] = {
        "id": profile_id,
        "name": name,
        "frame": frame,
        "scope": scope,
        "updatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    for key in OFFSET_KEYS:
        try:
            val = float(payload.get(key, 0.0))
        except (TypeError, ValueError) as exc:
            raise ProfileStoreError(f"Invalid numeric value for {key}.") from exc
        if not math.isfinite(val):
            raise ProfileStoreError(f"Non-finite value for {key}.")
        entry[key] = round(val, 4)

    return entry


def upsert_profile(data_dir: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Creates or updates a tool profile and returns the full updated list."""
    entry = _validate_profile_input(payload)
    profiles = load_profiles(data_dir)

    updated = False
    for idx, existing in enumerate(profiles):
        if existing.get("id") == entry["id"]:
            profiles[idx] = entry
            updated = True
            break

    if not updated:
        if len(profiles) >= MAX_PROFILES:
            raise ProfileStoreError("Maximum profile limit reached.")
        profiles.append(entry)

    _write_profiles(data_dir, profiles)
    return profiles


def delete_profile(data_dir: str, profile_id: str) -> list[dict[str, Any]]:
    """Deletes a tool profile by id and returns the remaining list."""
    clean_id = str(profile_id or "").strip().lower()
    if not VALID_ID_RE.match(clean_id):
        raise ProfileStoreError("Invalid profile id.")

    profiles = load_profiles(data_dir)
    filtered = [p for p in profiles if p.get("id") != clean_id]
    if len(filtered) == len(profiles):
        raise ProfileStoreError("Profile not found.")

    _write_profiles(data_dir, filtered)
    return filtered
