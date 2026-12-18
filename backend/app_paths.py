"""Standard OS directory layout and legacy data migration for CellCAM."""

from __future__ import annotations

from dataclasses import dataclass
import os
import shutil
import sys

APP_NAME = "CellCAM"
CONFIG_SUBDIR = "config"
LOGS_SUBDIR = "logs"
LEGACY_DATA_SUBDIR = "data"
PROFILES_FILENAME = "tool_profiles.json"

ENV_APPDATA_DIR = "CELLCAM_APPDATA_DIR"
ENV_CONFIG_DIR = "CELLCAM_CONFIG_DIR"
ENV_LOG_DIR = "CELLCAM_LOG_DIR"
ENV_DATA_DIR = "TP_DATA_DIR"


@dataclass(frozen=True)
class AppPaths:
    bundle_dir: str
    exec_dir: str
    config_dir: str
    logs_dir: str
    default_docs_dir: str
    workspace_dir: str


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def resolve_base_dirs() -> tuple[str, str]:
    """Returns (bundle_dir, exec_dir) for source and frozen PyInstaller builds."""
    if is_frozen():
        exec_dir = os.path.dirname(os.path.abspath(sys.executable))
        bundle_dir = str(getattr(sys, "_MEIPASS", exec_dir))
        return bundle_dir, exec_dir

    app_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return app_dir, app_dir


def resolve_user_appdata_root() -> str:
    """Returns per-user OS application data directory (%APPDATA%\\CellCAM on Windows)."""
    override = os.environ.get(ENV_APPDATA_DIR, "").strip()
    if override:
        return os.path.realpath(override)

    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
        return os.path.realpath(os.path.join(base, APP_NAME))

    xdg_cfg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.realpath(os.path.join(xdg_cfg, APP_NAME))


def resolve_user_local_root() -> str:
    """Returns per-user local/cache directory (%LOCALAPPDATA%\\CellCAM on Windows)."""
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
        return os.path.realpath(os.path.join(base, APP_NAME))

    xdg_state = os.environ.get("XDG_STATE_HOME") or os.path.join(os.path.expanduser("~"), ".local", "state")
    return os.path.realpath(os.path.join(xdg_state, APP_NAME))


def resolve_documents_dir() -> str:
    """Returns default user documents folder for CAM projects."""
    docs = os.path.join(os.path.expanduser("~"), "Documents")
    if os.path.isdir(docs):
        return os.path.realpath(os.path.join(docs, APP_NAME))
    return os.path.realpath(os.path.join(os.path.expanduser("~"), APP_NAME))


def resolve_app_paths(workspace_override: str | None = None) -> AppPaths:
    bundle_dir, exec_dir = resolve_base_dirs()
    appdata_root = resolve_user_appdata_root()
    local_root = resolve_user_local_root()

    config_dir = os.path.realpath(os.environ.get(ENV_CONFIG_DIR) or os.path.join(appdata_root, CONFIG_SUBDIR))
    logs_dir = os.path.realpath(os.environ.get(ENV_LOG_DIR) or os.path.join(local_root, LOGS_SUBDIR))
    default_docs_dir = resolve_documents_dir()

    raw_workspace = workspace_override or os.environ.get(ENV_DATA_DIR) or os.path.join(exec_dir, LEGACY_DATA_SUBDIR)
    workspace_dir = os.path.realpath(raw_workspace)

    return AppPaths(
        bundle_dir=bundle_dir,
        exec_dir=exec_dir,
        config_dir=config_dir,
        logs_dir=logs_dir,
        default_docs_dir=default_docs_dir,
        workspace_dir=workspace_dir,
    )


def ensure_standard_dirs(paths: AppPaths) -> None:
    """Creates AppData config/log directories and migrates legacy tool profiles."""
    os.makedirs(paths.config_dir, exist_ok=True)
    os.makedirs(paths.logs_dir, exist_ok=True)
    os.makedirs(paths.workspace_dir, exist_ok=True)
    _migrate_legacy_profiles(paths.workspace_dir, paths.config_dir)


def _migrate_legacy_profiles(legacy_dir: str, config_dir: str) -> None:
    target = os.path.join(config_dir, PROFILES_FILENAME)
    legacy = os.path.join(legacy_dir, PROFILES_FILENAME)
    if os.path.isfile(target) or not os.path.isfile(legacy):
        return
    try:
        shutil.copy2(legacy, target)
    except OSError:
        pass
